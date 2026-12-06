#!/usr/bin/env node
/**
 * 0-token background waiter for Claude Code (`Bash` with `run_in_background: true`),
 * Antigravity background commands, or terminal CLI.
 *
 * Exits when all target session(s) or batch tasks finish (completed / waiting_input / failed / interrupted)
 * and prints one compact structured summary.
 *
 * CLI:
 *   node wait.mjs [--since MS] [--timeout SEC] <SESSION_ID>...
 *   node wait.mjs --batch <BATCH_ID> [--timeout SEC]
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseCodexRolloutIncremental } from "../adapters/codex.mjs";
import {
  APP_ROOT,
  batchPath,
  eventsPath,
  findSessionByNativeId,
  getSessionMeta,
  isPidAlive,
  logPath,
  parseBridgeEventsIncremental,
  readJsonSafe,
  readLiveState,
} from "./store.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};

const sinceMs = Number(opt("--since", Date.now() - 120_000));
const timeoutMs = Number(opt("--timeout", 6 * 3600)) * 1000;
const batchId = opt("--batch", "");
const ids = args.filter((a, i) => {
  if (a.startsWith("-")) return false;
  const prev = args[i - 1];
  if (prev === "--since" || prev === "--timeout" || prev === "--batch") return false;
  return /^[0-9a-f-]{8,}$/i.test(a);
});

if (!ids.length && !batchId) {
  console.error("usage: wait.mjs [--since MS] [--timeout SEC] <SESSION_ID>... | --batch <BATCH_ID>");
  process.exit(2);
}

const started = Date.now();
const GRACE_MS = 90_000;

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

function inspectSession(inputId, minStartMs) {
  const meta = getSessionMeta(inputId) || findSessionByNativeId(inputId);
  const sid = meta?.sessionId || inputId;
  const live = readLiveState(sid);

  if (!meta && !live) {
    return {
      id: sid,
      state: Date.now() - started < GRACE_MS ? "waiting" : "missing",
      meta: null,
      live: null,
    };
  }

  const st = live?.status || meta?.status || "running";
  if (st === "running" || st === "starting") {
    // Detect unexpectedly dead worker process
    if (live?.pid && !isPidAlive(live.pid) && Date.now() - (live.updatedAtMs || started) > 4000) {
      return {
        id: sid,
        state: "failed",
        meta,
        live: { ...live, error: live.error || `Worker 进程已异常退出（pid=${live.pid}），见日志 ${logPath(sid)}` },
      };
    }
    return { id: sid, state: "running", meta, live };
  }

  // If resuming, ensure this completion belongs to a turn started at/after minStartMs
  const turnStart = live?.turnStartedAtMs || meta?.turnStartedAtMs || 0;
  if (minStartMs && turnStart && turnStart < minStartMs - 10_000 && Date.now() - started < GRACE_MS) {
    return { id: sid, state: "waiting", meta, live };
  }

  const mapped = st === "completed" ? "done" : st; // done | waiting_input | failed | interrupted
  return { id: sid, state: mapped, meta, live };
}

function summarizeEntry(entry) {
  const { id, label, state, meta, live, task } = entry;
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
      waiting: "排队/启动中",
      missing: "找不到会话",
    }[state] || state;

  const elapsed = live?.durationMs || meta?.lastDurationMs || (live?.turnStartedAtMs ? Date.now() - live.turnStartedAtMs : 0);
  lines.push(`## ${label ? `[${label}] ` : ""}${title}`);
  lines.push(
    `session_id: ${id}${meta?.nativeSessionId ? ` (native: ${meta.nativeSessionId})` : ""} · provider: ${provider} · ${stateText}${elapsed ? ` · 用时 ${dur(elapsed)}` : ""}`
  );

  // Pull step stats from native rollout (Codex) or bridge events
  let turns = [];
  if (provider === "codex" && meta?.nativeSessionId) {
    turns = parseCodexRolloutIncremental(meta.nativeSessionId).turns;
  }
  if (!turns.length && existsSync(eventsPath(id))) {
    turns = parseBridgeEventsIncremental(eventsPath(id)).turns;
  }
  const lastTurn = turns[turns.length - 1];
  if (lastTurn) {
    const steps = lastTurn.steps || [];
    const cmds = steps.filter((s) => s.kind === "commandExecution");
    const bad = cmds.filter((s) => s.exitCode && s.exitCode !== 0).length;
    const edits = steps.filter((s) => s.kind === "fileChange").map((s) => s.detail || s.label).filter(Boolean);
    if (cmds.length) lines.push(`命令：${cmds.length} 条${bad ? `（失败 ${bad} 条）` : ""}`);
    if (edits.length) lines.push(`文件改动：${clip(edits.join("、"), 500)}`);
  }

  const denied = live?.deniedActions || [];
  if (denied.length) {
    const desc = denied.map((d) => d.tool_input?.command || d.command || d.display_name || d.action || JSON.stringify(d)).join("；");
    lines.push(`⚠ 被权限模式拒绝的操作：${clip(desc, 400)}`);
  }

  if (state === "waiting_input" && live?.questionInfo) {
    const q = live.questionInfo;
    lines.push(`❓ 等待确认 | riskLevel=${q.riskLevel} | recommendedAction=${q.recommendedAction}`);
    if (q.impact) lines.push(`影响：${q.impact}`);
    if (q.question) lines.push(`询问：${clip(q.question, 800)}`);
    if (q.options?.length) lines.push(`选项：${q.options.map((o, i) => `${i + 1}. ${o}`).join(" / ")}`);
  }

  const errMsg = task?.error || live?.error || meta?.error;
  if (state === "failed" && errMsg) {
    lines.push(`错误：${clip(String(errMsg), 800)}`);
  }

  const reply = (live?.finalMessage || lastTurn?.finalMessage || meta?.lastFinalMessage || "").trim();
  if (reply) {
    lines.push(`回复：\n${clip(reply, 1800, id)}`);
  }

  if (task?.worktree && existsSync(task.worktree)) {
    let stat = "";
    try {
      execFileSync("git", ["-C", task.worktree, "add", "-A", "-N"], { stdio: "ignore" });
      stat = execFileSync("git", ["-C", task.worktree, "diff", "--shortstat", task.base || "HEAD"], { encoding: "utf8" }).trim();
    } catch {}
    lines.push(
      `worktree：${task.worktree}（分支 ${task.branch}，基于 ${task.base?.slice(0, 8) || "HEAD"}）${stat ? ` — ${stat}` : " — 无改动"}`
    );
  }

  return lines.join("\n");
}

for (;;) {
  const entries = [];
  if (batchId) {
    const batch = readJsonSafe(batchPath(batchId), null);
    if (!batch) {
      if (Date.now() - started > GRACE_MS) {
        console.log(`找不到批次 ${batchId}`);
        break;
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
        const info = inspectSession(task.sessionId, task.startedAtMs || batch.createdAtMs);
        entries.push({ ...info, label: task.label, task });
      }
    }
  } else {
    for (const id of ids) {
      entries.push(inspectSession(id, sinceMs));
    }
  }

  const pending = entries.filter((e) => e.state === "running" || e.state === "waiting");
  const timedOut = Date.now() - started > timeoutMs;

  if ((entries.length && !pending.length) || timedOut) {
    const count = (st) => entries.filter((e) => e.state === st).length;
    if (timedOut) console.log(`等待超时（${dur(timeoutMs)}），以下为当前状态：\n`);
    console.log(entries.map(summarizeEntry).join("\n\n"));
    console.log(
      `\n=== AGENT_WAIT_DONE sessions=${entries.length} done=${count("done")} waiting_input=${count("waiting_input")} failed=${count("failed") + count("interrupted")} running=${pending.length}`
    );
    break;
  }

  await new Promise((r) => setTimeout(r, 2000));
}
