#!/usr/bin/env node
/**
 * Detached standalone worker executor.
 * Spawned by runner.mjs with `{ detached: true }` + `unref()` and stdout/stderr
 * redirected to `state/logs/<sessionId>.log`, so active tasks survive MCP restarts
 * or host disconnects.
 *
 * Usage: node worker-exec.mjs <jobSpecJsonPath>
 */

import { spawn } from "node:child_process";
import { openSync, readFileSync, unlinkSync } from "node:fs";
import { createInterface } from "node:readline";
import { getAdapter, normalizeProvider } from "../adapters/index.mjs";
import {
  appendEvent,
  batchPath,
  classifyFinalMessageQuestion,
  ensureDirs,
  getSessionMeta,
  logPath,
  readJsonSafe,
  truncateText,
  upsertSessionMeta,
  withDirLock,
  writeLiveState,
  atomicWriteJson,
} from "./store.mjs";
import { launchNextBatchTasks } from "./runner.mjs";
import { prepareWorkerCommand } from "./launch-context.mjs";
import { resolvePermissionMode } from "./permissions.mjs";
import { addUsage, normalizeUsage } from "./usage.mjs";

const jobFile = process.argv[2];
if (!jobFile) {
  console.error("worker-exec: missing job file path");
  process.exit(2);
}

let job;
try {
  job = JSON.parse(readFileSync(jobFile, "utf8"));
  try { unlinkSync(jobFile); } catch {}
} catch (e) {
  console.error(`worker-exec: failed to read job file: ${e.message}`);
  process.exit(2);
}

ensureDirs();

const provider = normalizeProvider(job.provider);
const adapter = getAdapter(provider);
if (!adapter) {
  console.error(`worker-exec: unknown provider ${job.provider}`);
  process.exit(2);
}

const {
  sessionId,
  turnId,
  mode = "new",
  role = "worker",
  nativeSessionId: initialNativeId = "",
  prompt,
  effectivePrompt,
  cwd,
  title,
  readOnly = false,
  permissionMode,
  taskMode = "build",
  customProviderId = "",
  sandbox = "",
  model = "",
  effort = "",
  allowMcp = [],
  masterCaller = "cli",
  masterSessionId = "",
  masterTitle = "",
  batchId = "",
  taskIndex = -1,
} = job;

const startedAtMs = Date.now();
const ctx = {
  nativeSessionId: initialNativeId || "",
  lastMessage: "",
  finalMessage: "",
  deniedActions: [],
  turnCompleted: false,
  seenResultEvent: false,
  isError: false,
  errorMessage: "",
  usage: null,
  model: model || null,
};

let lastStep = { kind: "thinking", label: "思考中", startedAtMs, lastActionLabel: "" };
let lastRealActionLabel = "";
let lastRealActivityMs = startedAtMs;
let thinkingStartedAtMs = startedAtMs;
let turnCommands = 0;
let turnFilesChanged = 0;
const countedActionIds = new Set();

const STREAM_FLUSH_MS = 250;
const STREAM_TEXT_CAP = 20000;
const STREAM_THINKING_CAP = 3000;
const streamState = { text: "", thinking: "", thinkingTokens: 0, activeTool: "", updatedAtMs: 0 };
let streamTimer = null;
let lastStreamWriteMs = 0;
let finalized = false;

function clearStreamTimer() {
  if (streamTimer !== null) {
    if (typeof clearTimeout === "function") clearTimeout(streamTimer);
    streamTimer = null;
  }
}

function resetStreamState() {
  streamState.text = "";
  streamState.thinking = "";
  streamState.thinkingTokens = 0;
  streamState.activeTool = "";
  streamState.updatedAtMs = 0;
}

function buildLiveStreamSnapshot(redactFn) {
  const text = streamState.text ? redactFn(streamState.text) : "";
  const thinking = streamState.thinking ? redactFn(streamState.thinking) : "";
  const activeTool = streamState.activeTool ? redactFn(streamState.activeTool) : "";
  const thinkingTokens = Number(streamState.thinkingTokens || 0);
  if (!text && !thinking && !activeTool && thinkingTokens <= 0) return null;
  return {
    text,
    thinking,
    thinkingTokens,
    activeTool,
    updatedAtMs: streamState.updatedAtMs || Date.now(),
  };
}

function applyStreamDelta(ev) {
  let changed = false;
  if (Array.isArray(ev.reset)) {
    for (const key of ev.reset) {
      if (key === "text" && streamState.text) { streamState.text = ""; changed = true; }
      else if (key === "thinking" && streamState.thinking) { streamState.thinking = ""; changed = true; }
      else if (key === "thinkingTokens" && streamState.thinkingTokens) { streamState.thinkingTokens = 0; changed = true; }
      else if (key === "activeTool" && streamState.activeTool) { streamState.activeTool = ""; changed = true; }
    }
  }
  if (typeof ev.textDelta === "string" && ev.textDelta) {
    const next = streamState.text + ev.textDelta;
    streamState.text = next.length > STREAM_TEXT_CAP ? next.slice(-STREAM_TEXT_CAP) : next;
    changed = true;
  }
  if (typeof ev.thinkingDelta === "string" && ev.thinkingDelta) {
    const next = streamState.thinking + ev.thinkingDelta;
    streamState.thinking = next.length > STREAM_THINKING_CAP ? next.slice(-STREAM_THINKING_CAP) : next;
    changed = true;
  }
  if (typeof ev.thinkingTokens === "number" && Number.isFinite(ev.thinkingTokens) && ev.thinkingTokens > 0) {
    if (ev.thinkingTokens < streamState.thinkingTokens || streamState.thinkingTokens === 0) {
      thinkingStartedAtMs = Date.now();
    }
    if (streamState.thinkingTokens !== ev.thinkingTokens) {
      streamState.thinkingTokens = ev.thinkingTokens;
      changed = true;
    }
  }
  if (typeof ev.activeTool === "string" && ev.activeTool && streamState.activeTool !== ev.activeTool) {
    streamState.activeTool = ev.activeTool;
    changed = true;
  }
  if (changed) streamState.updatedAtMs = Date.now();
  return changed;
}

const effectivePermission = resolvePermissionMode({ permissionMode, readOnly });
const effectiveRole = role === "master" && effectivePermission !== "read-only" ? "master" : "worker";

let redact = (text) => String(text);

function syncLive(status, extra = {}) {
  const isActive = status === "running" || status === "starting";
  writeLiveState(sessionId, {
    sessionId,
    provider,
    sessionRole: effectiveRole,
    permissionMode: effectivePermission,
    taskMode,
    customProviderId,
    nativeSessionId: ctx.nativeSessionId || null,
    title,
    cwd,
    masterCaller,
    masterSessionId,
    masterTitle,
    turnId,
    status,
    pid: process.pid,
    pgid: process.pid, // detached leader => PGID === PID
    turnStartedAtMs: startedAtMs,
    model: ctx.model || model || null,
    effort: effort || null,
    sandbox: extra.sandbox || sandbox || (readOnly ? "read-only" : "writable"),
    currentStep: lastStep,
    stream: isActive ? buildLiveStreamSnapshot(redact) : null,
    deniedActions: ctx.deniedActions,
    error: ctx.errorMessage || null,
    batchId: batchId || null,
    ...extra,
  });
}

function updateBatchTask(patch) {
  if (!batchId || taskIndex < 0) return;
  const bp = batchPath(batchId);
  withDirLock(bp, () => {
    const b = readJsonSafe(bp, null);
    if (!b || !Array.isArray(b.tasks) || !b.tasks[taskIndex]) return;
    Object.assign(b.tasks[taskIndex], patch);
    atomicWriteJson(bp, b);
  });
}

// Resolve secrets exclusively in this process; jobs/session metadata contain only the stable ID.
syncLive("starting");
let cmdSpec, childEnv, secrets = [];
try {
  ({ cmdSpec, childEnv, secrets } = await prepareWorkerCommand(adapter, {
    ...job, permissionMode: effectivePermission, role: effectiveRole,
  }, { parentEnv: {
    ...process.env,
    AGENT_BRIDGE_ROLE: effectiveRole,
    AGENT_BRIDGE_MASTER: masterCaller,
    AGENT_BRIDGE_MASTER_SESSION: effectiveRole === "master" ? sessionId : masterSessionId || "",
    AGENT_BRIDGE_SESSION: sessionId,
  } }));
} catch (error) {
  ctx.isError = true;
  ctx.errorMessage = error.message;
  appendEvent(sessionId, { type: "error", turnId, message: ctx.errorMessage });
  appendEvent(sessionId, { type: "turn_complete", turnId, status: "failed", finalMessage: "", durationMs: Date.now() - startedAtMs });
  syncLive("failed", { completedAtMs: Date.now() });
  upsertSessionMeta(sessionId, { status: "failed", error: ctx.errorMessage });
  updateBatchTask({ state: "failed", error: ctx.errorMessage, finishedAtMs: Date.now() });
  if (batchId) launchNextBatchTasks(batchId);
  process.exit(1);
}
redact = (text) => secrets.reduce((out, secret) => {
  if (!secret) return out;
  for (const value of new Set([secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)])) out = out.replaceAll(value, "[REDACTED]");
  return out;
}, String(text));

appendEvent(sessionId, {
  type: "turn_start",
  turnId,
  prompt,
  masterCaller,
  provider,
});

syncLive("running", { sandbox: cmdSpec.sandbox });
upsertSessionMeta(sessionId, {
  provider,
  sessionRole: effectiveRole,
  title,
  cwd,
  masterCaller,
  masterSessionId,
  masterTitle,
  model: cmdSpec.model || model || null,
  effort: cmdSpec.effort || effort || null,
  sandbox: cmdSpec.sandbox,
  status: "running",
  activeTurnId: turnId,
  turnStartedAtMs: startedAtMs,
  batchId: batchId || null,
});
updateBatchTask({ state: "running", sessionId, startedAtMs });

console.log(`[worker-exec ${new Date().toISOString()}] spawn ${provider}: ${cmdSpec.bin}${customProviderId ? ` customProviderId=${customProviderId}` : ""}`);

let child;
try {
  child = spawn(cmdSpec.bin, cmdSpec.args, {
    cwd: cmdSpec.cwd,
    env: childEnv,
    stdio: [cmdSpec.stdinText === null ? "ignore" : "pipe", "pipe", "pipe"],
  });
} catch (e) {
  ctx.isError = true;
  ctx.errorMessage = redact(`Failed to spawn ${cmdSpec.bin}: ${e.message}`);
  console.error(ctx.errorMessage);
  appendEvent(sessionId, { type: "error", turnId, message: ctx.errorMessage });
  appendEvent(sessionId, { type: "turn_complete", turnId, status: "failed", finalMessage: "", durationMs: Date.now() - startedAtMs });
  syncLive("failed", { completedAtMs: Date.now() });
  upsertSessionMeta(sessionId, { status: "failed", error: ctx.errorMessage });
  updateBatchTask({ state: "failed", error: ctx.errorMessage, finishedAtMs: Date.now() });
  if (batchId) launchNextBatchTasks(batchId);
  process.exit(1);
}

let interrupted = false;
const onSignal = (sig) => {
  interrupted = true;
  console.log(`[worker-exec] received ${sig}, terminating child pid=${child.pid}`);
  try { child.kill("SIGTERM"); } catch {}
  setTimeout(() => {
    try { child.kill("SIGKILL"); } catch {}
  }, 2500).unref();
};
process.on("SIGTERM", () => onSignal("SIGTERM"));
process.on("SIGINT", () => onSignal("SIGINT"));

let stderrTail = "";
createInterface({ input: child.stderr }).on("line", (line) => {
  const safe = redact(line) + "\n";
  process.stderr.write(safe);
  stderrTail = (stderrTail + safe).slice(-4000);
});
child.on("error", () => {
  ctx.isError = true;
  ctx.errorMessage = `无法启动 ${provider} CLI，请检查本机安装与执行路径`;
});

const rl = createInterface({ input: child.stdout });
let lastNativeSynced = initialNativeId || "";

function flushStreamLiveNow() {
  clearStreamTimer();
  if (finalized) return;
  lastStreamWriteMs = Date.now();
  syncLive("running", { sandbox: cmdSpec.sandbox });
}

function scheduleStreamFlush() {
  if (finalized) return;
  const elapsed = Date.now() - lastStreamWriteMs;
  if (elapsed >= STREAM_FLUSH_MS) {
    flushStreamLiveNow();
    return;
  }
  if (streamTimer !== null) return;
  streamTimer = setTimeout(() => {
    streamTimer = null;
    if (finalized) return;
    lastStreamWriteMs = Date.now();
    syncLive("running", { sandbox: cmdSpec.sandbox });
  }, Math.max(10, STREAM_FLUSH_MS - elapsed));
  if (streamTimer && typeof streamTimer.unref === "function") streamTimer.unref();
}

rl.on("line", (line) => {
  const safeLine = redact(line);
  const trimmed = safeLine.trim();
  if (!trimmed) return;

  let raw;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    process.stdout.write(safeLine + "\n");
    return;
  }

  // Skip high-volume stream_event chunks from raw.log to prevent input_json_delta bloat & split-secret leaks.
  if (raw.type !== "stream_event") {
    process.stdout.write(safeLine + "\n");
  }

  const events = adapter.parseStreamLine(raw, ctx);
  let nativeChanged = false;

  if (ctx.nativeSessionId && ctx.nativeSessionId !== lastNativeSynced) {
    lastNativeSynced = ctx.nativeSessionId;
    nativeChanged = true;
    upsertSessionMeta(sessionId, {
      nativeSessionId: ctx.nativeSessionId,
      model: ctx.model || cmdSpec.model || model || null,
    });
    updateBatchTask({ nativeSessionId: ctx.nativeSessionId });
  }

  let hasDurableEvent = false;
  let hasStreamDelta = false;

  for (const ev of events) {
    if (ev.type === "stream_delta") {
      if (applyStreamDelta(ev)) hasStreamDelta = true;
      continue;
    }
    hasDurableEvent = true;
    appendEvent(sessionId, { ...ev, turnId });
    if (ev.type === "action") {
      if (ev.id && !countedActionIds.has(ev.id)) {
        countedActionIds.add(ev.id);
        if (ev.kind === "commandExecution") turnCommands += 1;
        if (ev.kind === "fileChange") turnFilesChanged += 1;
      }
      if (ev.status === "running") {
        lastStep = { kind: ev.kind, label: ev.label, startedAtMs: Date.now(), lastActionLabel: lastRealActionLabel };
      } else {
        lastRealActionLabel = ev.label;
        lastRealActivityMs = Date.now();
        thinkingStartedAtMs = lastRealActivityMs;
        lastStep = {
          kind: ev.kind,
          label: ev.label,
          durationMs: ev.durationMs ?? null,
          startedAtMs: lastRealActivityMs,
          lastActionLabel: lastRealActionLabel,
        };
      }
    } else if (ev.type === "thinking") {
      lastStep = {
        kind: "thinking",
        label: "思考中",
        startedAtMs: thinkingStartedAtMs,
        lastActionLabel: lastRealActionLabel,
      };
    } else if (ev.type === "message") {
      lastRealActivityMs = Date.now();
      thinkingStartedAtMs = lastRealActivityMs;
    }
  }

  if (hasDurableEvent || nativeChanged) {
    flushStreamLiveNow();
  } else if (hasStreamDelta) {
    if (streamState.activeTool) {
      lastStep = { kind: "toolCall", label: `正在准备 ${streamState.activeTool}…`, startedAtMs: lastRealActivityMs, lastActionLabel: lastRealActionLabel };
    } else if (streamState.thinkingTokens > 0 && !streamState.text) {
      lastStep = { kind: "thinking", label: `思考中 · 约 ${streamState.thinkingTokens} tokens`, startedAtMs: thinkingStartedAtMs, lastActionLabel: lastRealActionLabel };
    }
    scheduleStreamFlush();
  }
});

if (cmdSpec.stdinText !== null && child.stdin) {
  child.stdin.end(cmdSpec.stdinText);
}

child.on("close", (code, signal) => {
  finalized = true;
  clearStreamTimer();
  resetStreamState();
  const completedAtMs = Date.now();
  const durationMs = Math.max(0, completedAtMs - startedAtMs);
  const finalMsg = (ctx.finalMessage || ctx.lastMessage || "").trim();

  let status = "completed";
  if (interrupted || signal === "SIGTERM" || signal === "SIGINT") {
    status = "interrupted";
  } else if (provider === "antigravity") {
    // Stage 0 verified: agy success is determined by `result` event, NOT exit code 0.
    if (!ctx.seenResultEvent || ctx.isError) {
      status = "failed";
      if (!ctx.errorMessage) {
        ctx.errorMessage = `agy exited (code=${code}) without SUCCESS result event.${stderrTail ? `\n${stderrTail.slice(-1000)}` : ""}`;
      }
    }
  } else if (ctx.isError || (code !== 0 && !ctx.turnCompleted)) {
    status = "failed";
    if (!ctx.errorMessage) {
      ctx.errorMessage = `${provider} exited with code ${code}.${stderrTail ? `\n${stderrTail.slice(-1000)}` : ""}`;
    }
  }

  // Tightened two-tier question check on FINAL MESSAGE ONLY
  let questionInfo = null;
  if (status === "completed") {
    const q = classifyFinalMessageQuestion(finalMsg, ctx.deniedActions);
    if (q.waitingInput) {
      status = "waiting_input";
      questionInfo = q;
    }
  }

  if (status === "failed" && ctx.errorMessage) {
    appendEvent(sessionId, { type: "error", turnId, message: ctx.errorMessage, exitCode: code });
  }

  appendEvent(sessionId, {
    type: "turn_complete",
    turnId,
    status,
    finalMessage: finalMsg,
    deniedActions: ctx.deniedActions,
    questionInfo,
    durationMs,
    usage: ctx.usage,
    exitCode: code,
  });

  lastStep =
    status === "waiting_input"
      ? {
          kind: "waiting_input",
          label: questionInfo.riskLevel === "high" ? "待用户确认（高风险）" : "待主会话确认",
          detail: truncateText(questionInfo.question, 200),
          riskLevel: questionInfo.riskLevel,
        }
      : status === "failed"
        ? { kind: "error", label: "执行失败", detail: truncateText(ctx.errorMessage, 240) }
        : status === "interrupted"
          ? { kind: "interrupted", label: "已中断" }
          : { kind: "done", label: "已完成", detail: truncateText(finalMsg, 240) };

  syncLive(status, {
    sandbox: cmdSpec.sandbox,
    completedAtMs,
    durationMs,
    finalMessage: truncateText(finalMsg, 20000),
    questionInfo,
    usage: ctx.usage,
    exitCode: code,
  });

  const prevMeta = getSessionMeta(sessionId);
  const resolvedSandbox = cmdSpec.sandbox || sandbox || prevMeta?.sandbox || null;
  const resolvedReadOnly = Boolean(
    readOnly || resolvedSandbox === "read-only" || resolvedSandbox === "plan"
  );
  upsertSessionMeta(sessionId, {
    nativeSessionId: ctx.nativeSessionId || initialNativeId || null,
    model: ctx.model || model || null,
    effort,
    permissionMode: effectivePermission,
    taskMode,
    customProviderId,
    sandbox: resolvedSandbox,
    readOnly: resolvedReadOnly,
    status,
    totalTurns: (Number(prevMeta?.totalTurns) || 0) + 1,
    totalCommands: (Number(prevMeta?.totalCommands) || 0) + turnCommands,
    totalFilesChanged: (Number(prevMeta?.totalFilesChanged) || 0) + turnFilesChanged,
    lastDurationMs: durationMs,
    lastFinalMessage: truncateText(finalMsg, 1000),
    questionInfo,
    deniedActionsCount: ctx.deniedActions.length,
    ...(provider === "antigravity"
      ? { rawUsage: ctx.usage || prevMeta?.rawUsage || null }
      : { usage: provider === "codex"
          ? normalizeUsage("codex", ctx.usage) || prevMeta?.usage || null
          : addUsage(prevMeta?.usage, normalizeUsage("claude", ctx.usage)) }),
    error: status === "failed" ? truncateText(ctx.errorMessage, 1000) : null,
  });

  updateBatchTask({
    state: status === "completed" ? "done" : status,
    nativeSessionId: ctx.nativeSessionId || initialNativeId || null,
    finishedAtMs: completedAtMs,
    durationMs,
    error: status === "failed" ? truncateText(ctx.errorMessage, 500) : null,
    questionInfo,
  });

  const exitCode = status === "failed" ? 1 : 0;
  if (batchId) {
    void Promise.resolve()
      .then(() => launchNextBatchTasks(batchId))
      .catch((e) => console.error(`[worker-exec] launchNextBatchTasks failed: ${e.message}`))
      .finally(() => process.exit(exitCode));
    return;
  }

  process.exit(exitCode);
});
