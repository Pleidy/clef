#!/usr/bin/env node
/**
 * Optional in-chat incremental session viewer (`agent_view` / CLI).
 * Works across Codex (reads native rollout losslessly), Claude, and Antigravity.
 *
 * CLI: node view.mjs <SESSION_ID> [cursor] [--wait SEC] [--full]
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getDescriptor } from "../adapters/index.mjs";
import { isReturnedResult } from "./runs.mjs";
import {
  eventsPath,
  findSessionByNativeId,
  getSessionMeta,
  isWorkerAlive,
  isWorkerSession,
  parseBridgeEventsIncremental,
  readLiveState,
  truncateText,
  userDecisionNotice,
} from "./store.mjs";

function formatStep(st, full) {
  if (!st) return "";
  if (st.kind === "reasoning" && !st.detail) return "";
  if (st.kind === "agentMessage") {
    const body = full ? st.detail : truncateText(st.detail || "", 1200);
    return body ? `**回复：**\n${body}` : "";
  }
  if (st.kind === "commandExecution") {
    const cmd = full ? st.detail : truncateText((st.detail || "").replace(/\s+/g, " "), 200);
    const head = `\`$ ${cmd}\`${st.exitCode && st.exitCode !== 0 ? ` → 退出码 ${st.exitCode}` : ""}`;
    if (!st.outputPreview) return head;
    const out = full ? st.outputPreview : truncateText(st.outputPreview, 500);
    return `${head}\n\`\`\`\n${out}\n\`\`\``;
  }
  if (st.kind === "fileChange") {
    return `**✎ 文件：** ${st.label || st.detail || "(修改文件)"}`;
  }
  if (st.kind === "deniedAction" || st.denied) {
    return `**⛔ 被拒绝的操作：** ${st.detail || st.label}`;
  }
  if (st.kind === "error") {
    return `**⚠ 错误：** ${st.detail || st.label}`;
  }
  return `**🔧 ${st.label || st.kind}**`;
}

function loadSessionSteps(inputId) {
  const meta = getSessionMeta(inputId) || findSessionByNativeId(inputId);
  const sid = meta?.sessionId || inputId;
  const live = readLiveState(sid);
  const provider = meta?.provider || live?.provider || "codex";

  let turns = [];
  if (getDescriptor(provider)?.liveTimeline) {
    const nativeId = meta?.nativeSessionId || inputId;
    turns = getDescriptor(provider).liveTimeline(nativeId).turns;
  }
  if (!turns.length && existsSync(eventsPath(sid))) {
    turns = parseBridgeEventsIncremental(eventsPath(sid)).turns;
  }

  const flat = [];
  for (const t of turns) {
    if (t.userMessage) {
      flat.push({ item: { kind: "user", detail: t.userMessage }, turnId: t.turnId });
    }
    for (const item of t.steps || []) flat.push({ item, turnId: t.turnId });
  }

  let status = live?.status || meta?.status || (turns[turns.length - 1]?.status === "running" ? "running" : "completed");
  if (["running", "starting", "interrupting"].includes(status) && live?.runMode !== "direct" && live?.pid && !isWorkerAlive(live.pid, sid)) {
    status = "failed";
  }
  if (!meta && !live && !turns.length) status = "not_found";

  return { sid, provider, status, flat, live, meta };
}

export async function viewSession(inputId, cursor = 0, { waitSec = 0, full = false, includeResult = false } = {}) {
  const maxWait = Math.min(Math.max(Number(waitSec) || 0, 0), 110);
  const deadline = Date.now() + maxWait * 1000;

  for (;;) {
    const { sid, status, flat, live, meta } = loadSessionSteps(inputId);
    const start = Math.max(0, Math.min(Number(cursor) || 0, flat.length));
    const slice = flat.slice(start);
    const captureResults = includeResult && isWorkerSession(meta);
    const lines = [], replies = new Map(), results = [];
    const notice = userDecisionNotice(meta);
    if (notice) lines.push(`⚠ ${notice}`);
    for (const { item, turnId } of slice) {
      if (item.kind === "user") {
        lines.push(`**▶ 输入：**\n${full ? item.detail : truncateText(item.detail, 400)}`);
      } else {
        const line = formatStep(item, full);
        if (line) lines.push(line);
        if (captureResults && line && item.kind === "agentMessage") {
          if (!replies.has(turnId)) replies.set(turnId, new Set());
          replies.get(turnId).add(line);
        }
      }
    }

    if (captureResults) {
      const turnId = live?.turnId || meta?.activeTurnId;
      const journal = parseBridgeEventsIncremental(eventsPath(sid), "", { allTurns: true });
      for (const turn of journal.turns) {
        if (!turn.completedAtMs || !turn.finalMessage || !isReturnedResult(turn) || journal.resultDeliveries?.has(turn.turnId)) continue;
        const line = formatStep({ kind: "agentMessage", detail: turn.finalMessage }, full);
        if ([turn.turnId, turn.nativeTurnId, ...(turn.nativeTurnIds || [])].some((id) => replies.get(id)?.has(line))) {
          results.push({ sessionId: sid, turnId: turn.turnId, status: turn.status, questionInfo: turn.questionInfo });
        }
      }
      const questionInfo = live?.questionInfo || meta.questionInfo;
      if (turnId && isReturnedResult({ status, questionInfo }) && !results.some((result) => result.turnId === turnId) &&
          (!start || !journal.resultDeliveries?.has(turnId))) {
        const turn = journal.turns.find((item) => item.turnId === turnId);
        const finalMessage = live?.finalMessage || turn?.finalMessage || live?.error || meta?.error ||
          (status === "completed" ? meta.lastFinalMessage : "") || "";
        const line = formatStep({ kind: "agentMessage", detail: finalMessage }, full);
        if (line && !lines.includes(line)) lines.push(line);
        results.push({ sessionId: sid, turnId, status, questionInfo });
      }
    }
    if (lines.length || status !== "running" || Date.now() >= deadline) {
      return {
        sessionId: sid,
        text: lines.join("\n\n"),
        cursor: flat.length,
        status,
        results,
      };
    }

    await new Promise((r) => setTimeout(r, 1500));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const id = args[0];
  if (!id) {
    console.error("usage: view.mjs <SESSION_ID> [cursor] [--wait SEC] [--full]");
    process.exit(2);
  }
  const cursor = /^\d+$/.test(args[1] || "") ? Number(args[1]) : 0;
  const wi = args.indexOf("--wait");
  const waitSec = wi >= 0 ? Number(args[wi + 1]) || 0 : 0;
  const full = args.includes("--full");
  const r = await viewSession(id, cursor, { waitSec, full });
  console.log(r.text || "(无新步骤)");
  console.log(`\n=== AGENT_VIEW session=${r.sessionId} cursor=${r.cursor} status=${r.status}`);
}
