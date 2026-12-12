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
import { findExecTurn } from "./codex-turns.mjs";
import { createInterface } from "node:readline";
import { getAdapter, normalizeProvider } from "../adapters/index.mjs";
import {
  appendEvent,
  appendLog,
  sanitizeTerminalValue,
  stripTerminalOsc,
  readLiveState,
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
import { launchNextBatchTasks, drainSessionQueue, drainWorkspaceQueue, drainDispatchTree } from "./runner.mjs";
import { snapshotDescendants, signalSnapshot, reapSnapshot } from "./process-tree.mjs";
import { classifyStopCause } from "./stop-cause.mjs";
import { cliAuth } from "./cli-auth.mjs";
import { prepareWorkerCommand } from "./launch-context.mjs";
import { trackTurnOutput } from "./turn-output.mjs";
import { resolvePermissionMode } from "./permissions.mjs";
import { beginCheckpoint, finishCheckpoint } from "./checkpoints.mjs";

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
  modelProfileId = "default", modelProfileAlias = "默认", fast = false,
  modelTier = job.taskMode === "plan" ? "deep" : "standard",
  taskIntent = "write", taskTitle = title, worktreeRoot = "", roleLabel = "", runId = "", runTitle = "", workflowStage = "", isolation = null,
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
let child;
let interrupted = false;
let cleanupPromise = null;
let stderrTail = "";
let cmdSpec = {}, childEnv, secrets = [];

// Reopen the path on each write so rotation also works for a detached worker.
for (const stream of [process.stdout, process.stderr]) stream.write = (chunk, encoding, callback) => {
  appendLog(sessionId, typeof chunk === "string" ? chunk : chunk.toString(typeof encoding === "string" ? encoding : "utf8"));
  const done = typeof encoding === "function" ? encoding : callback;
  if (done) done();
  return true;
};
const writeMeta = (patch) => upsertSessionMeta(sessionId, patch, { expectedTurnId: turnId });
function stopCauseForFailure(finalMessage = "", stderr = "") {
  const stopCause = classifyStopCause({ errorMessage: ctx.errorMessage, stderrTail: stderr, finalMessage, provider });
  if (stopCause?.cause === "signed_out") cliAuth.clearCache(provider);
  return stopCause;
}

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

const rootSessionId = job.rootSessionId || sessionId;
const dispatchRootSessionId = job.dispatchRootSessionId || rootSessionId;
const parentSessionId = job.parentSessionId ?? (role === "master" ? null : job.masterSessionId || null);
const depth = job.depth ?? (role === "master" ? 0 : 1);
const launchState = readLiveState(sessionId);
if (launchState?.turnId === turnId && launchState.status === "interrupted") process.exit(0);

const effectivePermission = resolvePermissionMode({ permissionMode, readOnly });
const effectiveRole = role === "master" ? "master" : "worker";

let redact = (text) => String(text);

function syncLive(status, extra = {}) {
  const isActive = ["running", "starting", "interrupting"].includes(status);
  writeLiveState(sessionId, {
    sessionId, clientMessageId: job.clientMessageId,
    provider,
    sessionRole: effectiveRole, rootSessionId, dispatchRootSessionId: job.dispatchRootSessionId, parentSessionId, depth, promptHash: job.promptHash, dispatchAllowed: status === "running" && job.allowMasterOrchestration !== false && !interrupted,
    permissionMode: effectivePermission, sessionPermissionMode: job.sessionPermissionMode,
    modelTier, modelProfileId, modelProfileAlias, fast, requestedModel: model, requestedEffort: effort,
    taskIntent, worktreeRoot, roleLabel, runId, runTitle, workflowStage, isolation,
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
    sandbox: extra.sandbox || sandbox || (readOnly === true ? "read-only" : "writable"),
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

const onSignal = (sig) => {
  if (finalized) return;
  if (interrupted) return;
  interrupted = true;
  // Capture once, before the CLI exits and its descendants are reparented.
  const snapshot = child?.pid ? snapshotDescendants(child.pid).map((p) => provider === "opencode" && p.pid === child.pid ? { ...p, pgid: child.pid } : p) : [];
  if (child?.pid) {
    signalSnapshot(snapshot, child.pid, adapter.descriptor.interruptSignal);
    cleanupPromise = reapSnapshot(snapshot, provider === "opencode" ? { delayMs: 350, termAfterMs: 150, retryMs: 20, rootPid: child.pid, groupPid: child.pid } : {});
  }
  syncLive("interrupting");
  console.log(`[worker-exec] received ${sig}, terminating child pid=${child?.pid || "preflight"}`);
};
process.on("SIGTERM", () => onSignal("SIGTERM"));
process.on("SIGINT", () => onSignal("SIGINT"));

function onCrash(error) {
  if (finalized) return;
  ctx.isError = true;
  ctx.errorMessage = redact(error instanceof Error ? error.stack || error.message : String(error));
  try { console.error(`[worker-exec] fatal: ${ctx.errorMessage}`); } catch {}
  if (child?.pid) {
    const snapshot = snapshotDescendants(child.pid);
    signalSnapshot(snapshot, child.pid, "SIGTERM");
    cleanupPromise = reapSnapshot(snapshot);
  }
  try {
    Promise.resolve(finishTurn(1, null)).catch(() => process.exit(1));
  } catch {
    process.exit(1);
  }
}
process.on("uncaughtException", onCrash);
process.on("unhandledRejection", onCrash);

let commandDelivery = "";
let checkpoint;
let checkpointPromise;
function commandReceipt(status, error = "") {
  if (!job.clientMessageId || ["delivered", "rejected"].includes(commandDelivery)) return;
  commandDelivery = status;
  appendEvent(sessionId, { type: `command.${status}`, clientMessageId: job.clientMessageId, turnId, error });
  if (status === "delivered") upsertSessionMeta(sessionId, { pendingHistoryReplay: "", resetNative: false, forkPending: false });
}

// Resolve secrets exclusively in this process; jobs/session metadata contain only the stable ID.
appendEvent(sessionId, {
  type: "turn_start", turnId, provider, prompt, attachments: job.attachments || [], masterCaller, clientMessageId: job.clientMessageId,
  modelProfileId, modelProfileAlias, model, effort, requestedModel: model, requestedEffort: effort, permissionMode: effectivePermission, permissionOverrideOnce: job.permissionOverrideOnce === true, fast,
  runId, runTitle, workflowStage, label: roleLabel, roleLabel, taskTitle: roleLabel || taskTitle,
  taskIntent, masterSessionId, parentSessionId, rootSessionId,
});
syncLive("starting");
try {
  const parentEnv = { ...process.env };
  for (const name of ["CLEF_WORKTREE_PATH", "CLEF_REPO_PATH", "CLEF_READ_ONLY"]) delete parentEnv[name];
  if (isolation?.worktree) parentEnv.CLEF_WORKTREE_PATH = isolation.worktree;
  if (isolation?.repoCwd) parentEnv.CLEF_REPO_PATH = isolation.repoCwd;
  if (readOnly === true) parentEnv.CLEF_READ_ONLY = "1";

  ({ cmdSpec, childEnv, secrets } = await prepareWorkerCommand(adapter, {
    ...job, permissionMode: effectivePermission, role: effectiveRole, headless: true, selfContainedMcp: true,
  }, { parentEnv: {
    ...parentEnv,
    AGENT_BRIDGE_ROLE: effectiveRole,
    AGENT_BRIDGE_MASTER: masterCaller,
    AGENT_BRIDGE_MASTER_SESSION: effectiveRole === "master" ? sessionId : masterSessionId || "",
    AGENT_BRIDGE_SESSION: sessionId,
    CLEF_SESSION_ID: sessionId, CLEF_ROOT_ID: rootSessionId, CLEF_TURN_ID: turnId,
  } }));
} catch (error) {
  if (interrupted) {
    cmdSpec = { sandbox: sandbox || (readOnly === true ? "read-only" : "workspace-write") };
    await finishTurn(0, "SIGTERM"); process.exit(0);
  }
  ctx.isError = true;
  ctx.errorMessage = error.message;
  commandReceipt("rejected", ctx.errorMessage);
  appendEvent(sessionId, { type: "error", turnId, message: ctx.errorMessage });
  const stopCause = stopCauseForFailure();
  appendEvent(sessionId, { type: "turn_complete", turnId, status: "failed", stopCause, finalMessage: "", durationMs: Date.now() - startedAtMs });
  syncLive("failed", { stopCause, completedAtMs: Date.now() });
  writeMeta({ status: "failed", dispatchAllowed: false, stopCause, error: ctx.errorMessage });
  updateBatchTask({ state: "failed", error: ctx.errorMessage, finishedAtMs: Date.now() });
  if (job.rootSessionId) await drainDispatchTree(dispatchRootSessionId);
  if (batchId) await launchNextBatchTasks(batchId);
  if (worktreeRoot && taskIntent !== "analysis") await drainWorkspaceQueue(worktreeRoot);
  process.exit(1);
}
// Resolve CLI/environment setup first; its startup cannot spend the bounded
// file-scan budget. Capture the before-image before spawning the executor.
checkpointPromise = Promise.resolve(beginCheckpoint(sessionId, turnId, cwd, { isCancelled: () => interrupted && !child?.pid })).catch(() => null);
checkpoint = await checkpointPromise;
if (interrupted) { await finishTurn(0, "SIGTERM"); process.exit(0); }
if (readLiveState(sessionId)?.turnId && readLiveState(sessionId).turnId !== turnId) process.exit(0);
redact = (text) => secrets.reduce((out, secret) => {
  if (!secret) return out;
  for (const value of new Set([secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)])) out = out.replaceAll(value, "[REDACTED]");
  return out;
}, String(text));

for (const warning of [job.workspaceWarning, job.workspaceNotice, ...(cmdSpec.warnings || [])].filter(Boolean)) appendEvent(sessionId, { type: "message", phase: "commentary", turnId, text: warning });

syncLive("starting", { sandbox: cmdSpec.sandbox });
writeMeta({
  provider,
  sessionRole: effectiveRole, rootSessionId, parentSessionId, depth, promptHash: job.promptHash, dispatchAllowed: job.allowMasterOrchestration !== false,
  title,
  cwd,
  masterCaller,
  masterSessionId,
  masterTitle,
  model: cmdSpec.model || model || null,
  effort: cmdSpec.effort || effort || null,
  sandbox: cmdSpec.sandbox,
  sessionPermissionMode: job.sessionPermissionMode,
  status: "starting",
  activeTurnId: turnId,
  turnStartedAtMs: startedAtMs,
  batchId: batchId || null,
});
updateBatchTask({ state: "running", sessionId, startedAtMs });

console.log(`[worker-exec ${new Date().toISOString()}] spawn ${provider}: ${cmdSpec.bin}${customProviderId ? ` customProviderId=${customProviderId}` : ""}`);

const cliStartedAtMs = Date.now();
try {
  child = spawn(cmdSpec.bin, cmdSpec.args, {
    cwd: cmdSpec.cwd,
    env: childEnv,
    detached: provider === "opencode",
    stdio: [cmdSpec.stdinText === null ? "ignore" : "pipe", "pipe", "pipe"],
  });
} catch (e) {
  ctx.isError = true;
  ctx.errorMessage = redact(`Failed to spawn ${cmdSpec.bin}: ${e.message}`);
  commandReceipt("rejected", ctx.errorMessage);
  console.error(ctx.errorMessage);
  appendEvent(sessionId, { type: "error", turnId, message: ctx.errorMessage });
  const stopCause = stopCauseForFailure();
  appendEvent(sessionId, { type: "turn_complete", turnId, status: "failed", stopCause, finalMessage: "", durationMs: Date.now() - startedAtMs });
  syncLive("failed", { stopCause, completedAtMs: Date.now() });
  writeMeta({ status: "failed", dispatchAllowed: false, stopCause, error: ctx.errorMessage });
  updateBatchTask({ state: "failed", error: ctx.errorMessage, finishedAtMs: Date.now() });
  if (job.rootSessionId) await drainDispatchTree(dispatchRootSessionId);
  if (batchId) await launchNextBatchTasks(batchId);
  if (worktreeRoot && taskIntent !== "analysis") await drainWorkspaceQueue(worktreeRoot);
  process.exit(1);
}

child.once("spawn", () => {
  appendEvent(sessionId, { type: "process.started", ts: cliStartedAtMs, turnId, clientMessageId: job.clientMessageId });
  writeMeta({ status: "running" });
  syncLive("running", { sandbox: cmdSpec.sandbox });
  if (cmdSpec.stdinText === null) commandReceipt("delivered");
});
if (child.stdin) child.stdin.on("error", () => commandReceipt("unknown", "CLI 输入投递未确认，不会自动重发"));
createInterface({ input: child.stderr }).on("line", (line) => {
  const safe = stripTerminalOsc(redact(line)) + "\n";
  process.stderr.write(safe);
  stderrTail = (stderrTail + safe).slice(-4000);
  trackTurnOutput(outputTiming, { type: "stderr", message: safe }, (data) => appendEvent(sessionId, { ...data, turnId }));
});
child.on("error", () => {
  ctx.isError = true;
  ctx.errorMessage = `无法启动 ${provider} CLI，请检查本机安装与执行路径`;
  commandReceipt("rejected", ctx.errorMessage);
});

const rl = createInterface({ input: child.stdout });
const outputTiming = { startedAtMs };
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
  if (finalized) return;
  const safeLine = stripTerminalOsc(redact(line));
  const trimmed = safeLine.trim();
  if (!trimmed) return;

  let raw;
  try {
    raw = sanitizeTerminalValue(JSON.parse(trimmed));
  } catch {
    process.stdout.write(safeLine + "\n");
    return;
  }

  // Skip high-volume stream_event chunks from raw.log to prevent input_json_delta bloat & split-secret leaks.
  const incremental = raw.type === "stream_event" ||
    (provider === "pi" && raw.type === "message_update") ||
    (provider === "antigravity" && raw.event === "step_update" && raw.step_update?.state !== "DONE");
  if (!incremental) {
    process.stdout.write(JSON.stringify(raw) + "\n");
  }

  const events = adapter.parseStreamLine(raw, ctx);
  let nativeChanged = false;

  if (ctx.nativeSessionId && ctx.nativeSessionId !== lastNativeSynced) {
    lastNativeSynced = ctx.nativeSessionId;
    nativeChanged = true;
    writeMeta({
      nativeSessionId: ctx.nativeSessionId,
      model: ctx.model || cmdSpec.model || model || null,
    });
    updateBatchTask({ nativeSessionId: ctx.nativeSessionId });
  }

  let hasDurableEvent = false;
  let hasStreamDelta = false;

  for (const ev of events) {
    if (trackTurnOutput(outputTiming, ev, (data) => appendEvent(sessionId, { ...data, turnId }))) { hasDurableEvent = true; continue; }
    if (ev.type === "stream_delta") {
      if ((ev.textDelta || ev.activeTool) && streamState.thinkingActive) { appendEvent(sessionId, { type: "thinking.end", turnId }); streamState.thinkingActive = false; }
      if (ev.thinkingDelta) { streamState.thinkingActive = true; appendEvent(sessionId, { type: "thinking", turnId, id: ev.thinkingId, delta: ev.thinkingDelta, sequence: ev.sequence, status: "running" }); }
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
  child.stdin.end(cmdSpec.stdinText, (error) => commandReceipt(error ? "unknown" : "delivered", error ? "CLI 输入投递未确认，不会自动重发" : ""));
}

child.on("close", (code, signal) => {
  // Keep the worker alive through escalation even when the direct child exits early.
  if (cleanupPromise) void cleanupPromise.then(() => finishTurn(code, signal));
  else {
    const snapshot = child?.pid ? snapshotDescendants(child.pid) : [];
    if (snapshot.length) {
      signalSnapshot(snapshot, child.pid, "SIGTERM");
      void reapSnapshot(snapshot).then(() => finishTurn(code, signal));
    } else finishTurn(code, signal);
  }
});

async function finishTurn(code, signal) {
  if (!commandDelivery) commandReceipt("unknown", "轮次已结束，但投递未确认；不会自动重发");
  if (finalized) return;
  if (readLiveState(sessionId)?.turnId && readLiveState(sessionId).turnId !== turnId) { process.exit(0); return; }
  finalized = true;
  clearStreamTimer();
  resetStreamState();
  const completedAtMs = Date.now();
  const durationMs = Math.max(0, completedAtMs - startedAtMs);
  const finalMsg = (ctx.finalMessage || ctx.lastMessage || "").trim();
  if (provider === "codex" && ctx.nativeSessionId && !ctx.nativeTurnId) {
    try {
      const rollout = adapter.descriptor.liveTimeline(ctx.nativeSessionId);
      const turn = findExecTurn({ processStartedAtMs: cliStartedAtMs, completedAtMs, userMessage: prompt, finalMessage: finalMsg }, rollout.turns);
      if (turn) appendEvent(sessionId, { type: "turn.native", turnId, nativeTurnId: turn.turnId });
    } catch { /* The rollout can arrive after exit. The timeline reconciles it on read. */ }
  }

  let status = "completed";
  if (interrupted || ctx.interrupted || signal === "SIGTERM" || signal === "SIGINT") {
    status = "interrupted";
  } else if (adapter.descriptor.successRule === "resultEvent") {
    // Stage 0 verified: agy success is determined by `result` event, NOT exit code 0.
    if (!ctx.seenResultEvent || ctx.isError) {
      status = "failed";
      if (!ctx.errorMessage) {
        ctx.errorMessage = provider === "antigravity" ? `agy exited (code=${code}) without SUCCESS result event.${stderrTail ? `\n${stderrTail.slice(-1000)}` : ""}` : `${adapter.descriptor.label} exited (code=${code}) before its completion event.${stderrTail ? `\n${stderrTail.slice(-1000)}` : ""}`;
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
  const changes = await finishCheckpoint(checkpoint || await checkpointPromise);
  if (changes) appendEvent(sessionId, { type: "turn.changes", turnId, changes: { ...changes, files: changes.files.map(({ diff, ...f }) => f) } });

  const stopCause = status === "failed" ? stopCauseForFailure(finalMsg, stderrTail) : null;
  appendEvent(sessionId, {
    stopCause,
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

  const prevMeta = getSessionMeta(sessionId);
  const resolvedSandbox = cmdSpec.sandbox || sandbox || prevMeta?.sandbox || null;
  const resolvedReadOnly = readOnly === true;
  writeMeta({
    nativeSessionId: ctx.nativeSessionId || initialNativeId || null,
    model: ctx.model || model || null,
    effort,
    permissionMode: effectivePermission, sessionPermissionMode: job.sessionPermissionMode,
    modelTier, modelProfileId, modelProfileAlias, fast, requestedModel: model, requestedEffort: effort,
    taskIntent, worktreeRoot, roleLabel, runId, runTitle, workflowStage, isolation,
    customProviderId,
    sandbox: resolvedSandbox,
    readOnly: resolvedReadOnly,
    status, dispatchAllowed: false,
    stopCause,
    totalTurns: (Number(prevMeta?.totalTurns) || 0) + 1,
    totalCommands: (Number(prevMeta?.totalCommands) || 0) + turnCommands,
    totalFilesChanged: (Number(prevMeta?.totalFilesChanged) || 0) + turnFilesChanged,
    lastDurationMs: durationMs,
    lastFinalMessage: truncateText(finalMsg, 1000),
    questionInfo,
    deniedActionsCount: ctx.deniedActions.length,
    ...adapter.descriptor.mergeUsage(prevMeta, ctx.usage),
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

  syncLive(status, {
    stopCause,
    sandbox: cmdSpec.sandbox,
    completedAtMs,
    durationMs,
    finalMessage: truncateText(finalMsg, 20000),
    questionInfo,
    usage: ctx.usage,
    exitCode: code,
  });

  const exitCode = status === "failed" ? 1 : 0;
  return Promise.resolve(cleanupPromise)
    .then(() => drainSessionQueue(sessionId, turnId))
    .then(() => { if (job.rootSessionId) return drainDispatchTree(dispatchRootSessionId); })
    .then(() => { if (batchId) return launchNextBatchTasks(batchId); })
    .then(() => { if (worktreeRoot && !resolvedReadOnly && taskIntent !== "analysis") return drainWorkspaceQueue(worktreeRoot); })
    .catch((e) => console.error(`[worker-exec] next task failed: ${e.message}`))
    .finally(() => process.exit(exitCode));
}
