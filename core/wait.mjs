#!/usr/bin/env node
import { collectTurnImages } from "./session-content.mjs";
/**
 * 0-token waiter shared by:
 *  - Claude Code (`Bash` with `run_in_background: true`, `timeout: 7200000`, `--timeout 7000`)
 *  - Antigravity background `run_command`
 *  - Codex / MCP `agent_wait` (imports `waitForTargets` directly for single-call long blocking wait)
 *
 * Exits when all target session(s) or batch tasks finish (completed / waiting_input / failed / interrupted),
 * OR immediately when any batch task hits a high-risk `waiting_input` needing user approval.
 *
 * CLI:
 *   node wait.mjs [--since MS] [--timeout SEC] <SESSION_ID>...
 *   node wait.mjs --batch <BATCH_ID> [--timeout SEC]
 */

import { execGit } from "./git.mjs";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectWorkspaceBlockers } from "./runner.mjs";
import { recordTurnDeliveries } from "./runs.mjs";
import { getDescriptor } from "../adapters/index.mjs";
import {
  APP_ROOT,
  batchPath,
  eventsPath,
  findSessionByNativeId,
  getSessionMeta,
  isWorkerAlive,
  logPath,
  markQuestionDelivered,
  parseBridgeEventsIncremental,
  readJsonSafe,
  readLiveState,
  userDecisionNotice,
  workerSilenceNotice,
} from "./store.mjs";

export const DEFAULT_WAIT_TIMEOUT_SEC = 24 * 3600;
export const MAX_WAIT_TIMEOUT_SEC = 24 * 3600;
const GRACE_MS = 90_000;
const FAST_POLL_MS = 2000;
const SLOW_POLL_MS = 10_000;
const BACKOFF_AFTER_MS = 5 * 60_000;

export function normalizeTimeoutSec(raw, defaultSec = DEFAULT_WAIT_TIMEOUT_SEC) {
  if (raw === undefined || raw === null || raw === "") return defaultSec;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return MAX_WAIT_TIMEOUT_SEC;
  return Math.min(Math.max(1, Math.floor(num)), MAX_WAIT_TIMEOUT_SEC);
}

const dur = (ms) => {
  if (!ms || ms < 0) return "";
  const s = Math.round(ms / 1000);
  return s < 60
    ? `${s}s`
    : s < 3600
      ? `${Math.floor(s / 60)}m ${s % 60}s`
      : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

const clip = (s, n, id = "") =>
  s.length > n
    ? `${s.slice(0, n)}…（共 ${s.length} 字，完整内容：node ${join(APP_ROOT, "core", "view.mjs")} ${id} --full）`
    : s;

export function parseTargetToken(raw) {
  if (typeof raw !== "string") return null;
  const [sessionId, turnId, extra] = raw.split(":");
  if (!/^[0-9a-f-]{8,}$/i.test(sessionId) || extra !== undefined || (turnId !== undefined && !/^[a-z0-9_-]+$/i.test(turnId))) return null;
  return { sessionId, expectedTurnId: turnId || "" };
}

async function inspectSession(token, minStartMs, started) {
  const { sessionId: inputId, expectedTurnId: requestedTurnId } = parseTargetToken(token);
  const meta = getSessionMeta(inputId) || findSessionByNativeId(inputId);
  const sid = meta?.sessionId || inputId;
  // A waiter pinned to the question follows the user's reply instead of returning the old question.
  const expectedTurnId = requestedTurnId && requestedTurnId === meta?.userDecision?.questionTurnId
    ? meta.userDecisionResumeTurnId || requestedTurnId : requestedTurnId;
  let live = readLiveState(sid);

  if (!meta && !live) {
    return {
      id: sid,
      state: Date.now() - started < GRACE_MS ? "waiting" : "missing",
      meta: null,
      live: null,
    };
  }

  if (expectedTurnId && live?.turnId !== expectedTurnId) {
    const parsed = parseBridgeEventsIncremental(eventsPath(sid), "", { allTurns: true });
    let turn = parsed.turns.find((item) => item.turnId === expectedTurnId && item.completedAtMs);
    if (!turn && existsSync(`${eventsPath(sid)}.old`)) turn = parseBridgeEventsIncremental(`${eventsPath(sid)}.old`, "", { allTurns: true }).turns.find((item) => item.turnId === expectedTurnId && item.completedAtMs);
    if (!turn) return { id: sid, expectedTurnId, state: "waiting", meta, live: null };
    return { id: sid, expectedTurnId, state: turn.status === "completed" ? "done" : turn.status, meta,
      live: { ...turn, finalMessage: turn.finalMessage, turnId: expectedTurnId }, completedTurn: turn };
  }
  if ((live?.status || meta?.status) === "queued") {
    const blockedByInfo = await inspectWorkspaceBlockers(meta?.worktreeRoot);
    live = readLiveState(sid);
    if (live?.status === "queued") return { id: sid, expectedTurnId, state: blockedByInfo.length && blockedByInfo.every((item) => item.status === "waiting_input") ? "blocked_waiting_input" : "queued", meta, live, blockedByInfo };
  }
  const st = live?.status || meta?.status || "running";
  if (["running", "starting", "interrupting"].includes(st)) {
    if (live?.runMode !== "direct" && live?.pid && !isWorkerAlive(live.pid, sid) && Date.now() - (live.updatedAtMs || started) > 4000) {
      return {
        id: sid,
        state: "failed",
        meta,
        live: { ...live, error: live.error || `Worker 进程已异常退出（pid=${live.pid}），见日志 ${logPath(sid)}` },
      };
    }
    return { id: sid, state: "running", meta, live };
  }

  const turnStart = live?.turnStartedAtMs || meta?.turnStartedAtMs || 0;
  if (minStartMs && turnStart && turnStart < minStartMs - 10_000 && Date.now() - started < GRACE_MS) {
    return { id: sid, state: "waiting", meta, live };
  }

  const mapped = st === "completed" ? "done" : st; // done | waiting_input | failed | interrupted
  return { id: sid, state: mapped, meta, live };
}

function summarizeEntry(entry) {
  const { id, label, state, meta, live, task, expectedTurnId } = entry;
  const provider = meta?.provider || live?.provider || task?.provider || "unknown";
  const title = meta?.title || live?.title || id;
  const lines = [];

  const stateText =
    {
      done: "已完成",
      waiting_input:
        live?.questionInfo?.riskLevel === "high"
          ? "待用户确认（高风险）"
          : "待主会话确认（normal）",
      failed: "失败",
      interrupted: "已中断",
      running: "仍在运行",
      waiting: "等待启动",
      queued: "排队等待工作区或批次名额",
      blocked_waiting_input: "阻塞者等待确认",
      missing: "未找到",
    }[state] || state;

  lines.push(`## ${label ? `[${label}] ` : ""}${title}`);
  lines.push(
    `session_id: ${id}${meta?.nativeSessionId ? ` (native: ${meta.nativeSessionId})` : ""} · provider: ${provider} · ${stateText}${live?.durationMs ? ` · 用时 ${dur(live.durationMs)}` : ""}`
  );
  const notice = userDecisionNotice(meta);
  if (notice) lines.push(`⚠ ${notice}`);
  const silence = workerSilenceNotice(live);
  if (silence) lines.push(silence);

  let lastTurn = entry.completedTurn || null;
  if (id && !lastTurn && !["waiting", "queued", "blocked_waiting_input"].includes(state)) {
    if (!expectedTurnId && getDescriptor(provider)?.liveTimeline && meta?.nativeSessionId) {
      try {
        const parsed = getDescriptor(provider).liveTimeline(meta.nativeSessionId);
        if (parsed.turns.length) lastTurn = parsed.turns[parsed.turns.length - 1];
      } catch {}
    }
    if (!lastTurn) {
      const ev = parseBridgeEventsIncremental(eventsPath(id));
      if (ev.turns.length) lastTurn = expectedTurnId ? ev.turns.find((turn) => turn.turnId === expectedTurnId) : ev.turns[ev.turns.length - 1];
    }
  }

  if (lastTurn?.commands?.length) lines.push(`命令：${lastTurn.commands.length} 条`);
  if (lastTurn?.filesChanged?.length) {
    const sample = lastTurn.filesChanged.slice(0, 10).join("、");
    lines.push(
      `文件改动：${sample}${lastTurn.filesChanged.length > 10 ? ` 等共 ${lastTurn.filesChanged.length} 处` : ""}`
    );
  }
  if (live?.deniedActions?.length) {
    const desc = live.deniedActions.map((d) => d.command || d.tool_input?.command || d.display_name || d.action || d.tool_name || d.reason).filter(Boolean).join("; ");
    lines.push(`⚠ 被权限模式拒绝的操作：${clip(desc, 400)}`);
  }

  if (state === "blocked_waiting_input") for (const blocker of entry.blockedByInfo || []) {
    lines.push(`阻塞者 ${blocker.sessionId}：${blocker.questionInfo?.question || "等待主会话确认"}`);
  }
  if (state === "waiting_input" && live?.questionInfo) {
    const q = live.questionInfo;
    lines.push(`❓ 等待确认 | riskLevel=${q.riskLevel} | recommendedAction=${q.recommendedAction}`);
    if (q.impact) lines.push(`影响：${q.impact}`);
    if (q.question) lines.push(`询问：${clip(q.question, 800)}`);
    if (q.options?.length) lines.push(`选项：${q.options.map((o, i) => `${i + 1}. ${o}`).join(" / ")}`);
    lines.push("用 agent_reply 续接；若已自行处理请调用 agent_resolve_waiting 结案。高风险问题须先经用户确认。");
    if (live.status === "waiting_input" && !q.deliveredAtMs) {
      const delivered = markQuestionDelivered(id, live.turnId);
      if (delivered) q.deliveredAtMs = delivered.deliveredAtMs;
    }
  }

  const errMsg = task?.error || live?.error || meta?.error;
  const stopCause = live?.stopCause || meta?.stopCause || task?.stopCause;
  if (stopCause) lines.push(`cause: ${stopCause.cause} · ${stopCause.summary}${stopCause.resetsAt ? ` · resetsAt: ${stopCause.resetsAt}` : ""}`);
  if (state === "failed" && errMsg) {
    lines.push(`错误：${clip(String(errMsg), 800)}`);
  }

  const reply = (live?.finalMessage || lastTurn?.finalMessage || (!expectedTurnId && !["queued", "waiting", "blocked_waiting_input"].includes(state) ? meta?.lastFinalMessage : "") || "").trim();
  if (reply) {
    lines.push(`回复：\n${clip(reply, 1800, id)}`);
  }

  const journalTurn = id && parseBridgeEventsIncremental(eventsPath(id)).turns.findLast(turn => expectedTurnId ? turn.turnId === expectedTurnId : true);
  const images = collectTurnImages(journalTurn || lastTurn || {}, meta?.cwd);
  if (images.some(image => image.path)) lines.push(`图片：\n${images.filter(image => image.path).map(image => image.path).join("\n")}`);

  const worktreeInfo = task?.worktree ? task : meta?.isolation;
  if (worktreeInfo?.worktree && existsSync(worktreeInfo.worktree)) {
    let stat = "";
    let files = "";
    try {
      stat = execGit(["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", worktreeInfo.worktree, "diff", "--shortstat", worktreeInfo.base || "HEAD"], { encoding: "utf8" }).trim();
      files = execGit(["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", worktreeInfo.worktree, "status", "--short", "--untracked-files=all"], { encoding: "utf8" }).trim();
    } catch {}
    lines.push(
      `worktree：${worktreeInfo.worktree}（分支 ${worktreeInfo.branch}，基于 ${worktreeInfo.base?.slice(0, 8) || "HEAD"}）${stat ? ` — ${stat}` : files ? ` — ${files.split("\n").length} 项工作区变更` : " — 无改动"}`
    );
  }

  return lines.join("\n");
}

function hasHighRiskWaiting(entries) {
  return entries.some(
    (e) => e.state === "waiting_input" && e.live?.questionInfo?.riskLevel === "high"
  );
}

export function waitProgressMessage(ids, batchId = "") {
  const tasks = batchId ? readJsonSafe(batchPath(batchId), null)?.tasks || [] : [];
  const sessions = new Set([...ids.map((id) => id.split(":")[0]), ...tasks.map((task) => task.sessionId).filter(Boolean)]);
  const notices = [...sessions].flatMap((id) => {
    const sid = getSessionMeta(id)?.sessionId || findSessionByNativeId(id)?.sessionId || id;
    const notice = workerSilenceNotice(readLiveState(sid));
    return notice ? [`${id.slice(0, 8)}：${notice}`] : [];
  });
  return ["正在等待子会话完成", ...notices].join(" · ");
}

/**
 * Wait silently until all target sessions/batch finish, a batch task hits high-risk
 * `waiting_input`, or `timeoutSec` elapses.
 */
export async function waitForTargets({
  ids = [],
  batchId = "",
  sinceMs = Date.now() - 120_000,
  timeoutSec = DEFAULT_WAIT_TIMEOUT_SEC,
  checkParent = false,
  pollMsFast = FAST_POLL_MS,
  pollMsSlow = SLOW_POLL_MS,
} = {}) {
  const cleanIds = (Array.isArray(ids) ? ids : []).filter((id) => parseTargetToken(id));
  const effectiveTimeoutSec = normalizeTimeoutSec(timeoutSec);
  const timeoutMs = effectiveTimeoutSec * 1000;
  const started = Date.now();

  if (!cleanIds.length && !batchId) {
    return { ok: false, text: "缺少 session_id 或 batch_id。", timedOut: false, entries: [] };
  }

  for (;;) {
    if (checkParent && process.ppid === 1) {
      return { ok: true, orphaned: true, timedOut: false, entries: [], text: "" };
    }

    const entries = [];
    if (batchId) {
      const batch = readJsonSafe(batchPath(batchId), null);
      if (!batch) {
        if (Date.now() - started > GRACE_MS) {
          return { ok: false, timedOut: false, entries: [], text: `找不到批次 ${batchId}` };
        }
      } else {
        for (const task of batch.tasks || []) {
          if (!task.sessionId) {
            entries.push({
              id: "",
              label: task.label,
              task,
              state: task.state === "failed" ? "failed" : "waiting",
              meta: null,
              live: null,
            });
            continue;
          }
          const info = await inspectSession(`${task.sessionId}${task.turnId ? `:${task.turnId}` : ""}`, task.startedAtMs || batch.createdAtMs, started);
          entries.push({ ...info, label: task.label, task });
        }
      }
    } else {
      for (const id of cleanIds) {
        entries.push(await inspectSession(id, sinceMs, started));
      }
    }

    const pending = entries.filter((e) => ["running", "waiting", "queued"].includes(e.state));
    const elapsed = Date.now() - started;
    const timedOut = elapsed >= timeoutMs;
    const earlyHighRisk = Boolean((batchId || entries.length > 1) && pending.length > 0 && (hasHighRiskWaiting(entries) || entries.some((e) => e.state === "blocked_waiting_input")));

    if ((entries.length && !pending.length) || earlyHighRisk || timedOut) {
      const count = (st) => entries.filter((e) => e.state === st).length;
      const parts = [];
      if (earlyHighRisk) {
        parts.push("⚠ 子任务触发高风险待确认或工作区阻塞者待确认，已提前唤醒主会话处理：\n");
      } else if (timedOut && pending.length > 0) {
        parts.push(`等待分段窗口到达（${dur(timeoutMs)}），仍有 ${pending.length} 个子会话在后台运行，请重新执行等待继续 0-token 挂起：\n`);
      }
      parts.push(entries.map(summarizeEntry).join("\n\n"));
      parts.push(
        `\n=== AGENT_WAIT_DONE sessions=${entries.length} done=${count("done")} waiting_input=${count("waiting_input")} failed=${count("failed") + count("interrupted")} running=${pending.length}${earlyHighRisk ? " early_high_risk=1" : ""}${timedOut ? " timed_out=1" : ""}`
      );
      return {
        ok: true,
        timedOut,
        earlyHighRisk,
        pendingCount: pending.length,
        entries: entries.map((entry) => ({ ...entry, stopCause: entry.live?.stopCause || entry.meta?.stopCause || entry.task?.stopCause || null,
          cause: (entry.live?.stopCause || entry.meta?.stopCause || entry.task?.stopCause)?.cause || null })),
        text: parts.join("\n"),
      };
    }

    const delay = elapsed >= BACKOFF_AFTER_MS ? pollMsSlow : pollMsFast;
    await new Promise((r) => setTimeout(r, delay));
  }
}

export function recordWaitDeliveries(entries = [], canReceive) {
  recordTurnDeliveries(entries.map(({ id, state, live }) => ({
    sessionId: id, turnId: live?.turnId, status: state === "done" ? "completed" : state, questionInfo: live?.questionInfo,
  })), canReceive);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : dflt;
  };
  const sinceMs = Number(opt("--since", Date.now() - 120_000));
  const timeoutSec = normalizeTimeoutSec(opt("--timeout", DEFAULT_WAIT_TIMEOUT_SEC));
  const batchId = opt("--batch", "");
  const ids = args.filter((a, i) => {
    if (a.startsWith("-")) return false;
    const prev = args[i - 1];
    if (prev === "--since" || prev === "--timeout" || prev === "--batch") return false;
    return Boolean(parseTargetToken(a));
  });

  if (!ids.length && !batchId) {
    console.error("usage: wait.mjs [--since MS] [--timeout SEC] <SESSION_ID>... | --batch <BATCH_ID>");
    process.exit(2);
  }

  const res = await waitForTargets({
    ids,
    batchId,
    sinceMs: Number.isFinite(sinceMs) ? sinceMs : Date.now() - 120_000,
    timeoutSec,
    checkParent: true,
  });
  recordWaitDeliveries(res.entries);
  if (res.text) console.log(res.text);
  process.exitCode = res.ok ? 0 : 1;
}
