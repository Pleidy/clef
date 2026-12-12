#!/usr/bin/env node
import { nativeProfile } from "./native-profile.mjs";
import { cliExecutionEnv } from "./shell.mjs";
import { promptWithAttachments } from "./text-attachments.mjs";
/** One detached owner per conversation; the journal remains the source of truth. */
import { getAdapter } from "../adapters/index.mjs";
import { createHash } from "node:crypto";
import { appendEvent, appendLog, atomicWriteJson, batchPath, classifyFinalMessageQuestion, getSessionMeta, isPidAlive, readJsonSafe, readLiveState, readSessionCommands, readSettings,
  sanitizeTerminalValue, upsertSessionMeta, withDirLock, writeLiveState } from "./store.mjs";
import { prepareWorkerCommand } from "./launch-context.mjs";
import { trackTurnOutput } from "./turn-output.mjs";
import { approvalCommandText, evaluateApproval } from "./policy.mjs";
import { acquireLease, hostControl, hostPaths, hosts, HOST_REGISTRY, persistentEnabled, readInbox, releaseLease, updateHost, withLease } from "./session-runtime.mjs";
import { nativeCapabilities, persistentCommand } from "./session-protocols.mjs";
import { createNativeTransport } from "./session-protocols-extra.mjs";
import { beginCheckpoint, finishCheckpoint } from "./checkpoints.mjs";
import { describeInteraction, interactionAnswers, isClefTool, redactSecrets, redactInteractionOutput } from "./session-interactions.mjs";

const sessionId = process.argv[2], paths = hostPaths(sessionId), lease = acquireLease(sessionId);
if (!lease) process.exit(0);
const generation = lease.generation;
let job = readJsonSafe(paths.job, null), transport, current = null, context, closing = false, finishing = false, delivering = false, nativeReady = false, completion, launchKey = "", compacting = false;
let offset = 0, controlOffset = 0, jobs = [], processing = false, lastUsedAtMs = Date.now(), secrets = readSettings().customProviders.map((p) => p.apiKey).filter(Boolean), pendingApprovals = new Map();
const pendingCompacts = [];
const interactionSecrets = new Set();
const sessionAllows = new Set(readSessionCommands(sessionId).turns.flatMap((turn) => turn.approvals || []).filter((a) => a.decision === "session" && a.permissionKey).map((a) => a.permissionKey));
const adapter = getAdapter(job.provider);
const capabilities = () => ({ ...nativeCapabilities(adapter.descriptor, job.residentTransport), ...safe(transport?.capabilities || {}), ...(transport?.replayResume ? { resume: "replay" } : {}) });
Object.assign(process.env, { CLEF_SESSION_HOST: "1", CLEF_HOST_GENERATION: String(generation), CLEF_SESSION_ID: sessionId, CLEF_ROOT_ID: job.rootSessionId || sessionId });
const guarded = (fn) => withLease(sessionId, generation, fn);
const safe = (value) => {
  const redacted = redactInteractionOutput(redactSecrets(value, secrets), interactionSecrets);
  return typeof value === "string" ? redacted : sanitizeTerminalValue(redacted);
};
const event = (data) => guarded(() => appendEvent(sessionId, safe(data)));
const meta = (patch) => guarded(() => upsertSessionMeta(sessionId, safe(patch)));
const host = (status, extra = {}) => guarded(() => {
  const info = { status, pid: process.pid, generation, transport: job.residentTransport, lastUsedAtMs, ...extra };
  updateHost(sessionId, { ...info, cliPid: transport?.child?.pid || null });
  upsertSessionMeta(sessionId, { host: info, ...(extra.capabilities ? { capabilities: extra.capabilities } : {}) });
  const live = readLiveState(sessionId);
  if (live) writeLiveState(sessionId, { ...live, host: info, ...(extra.capabilities ? { capabilities: extra.capabilities } : {}) });
});
function sync(status, extra = {}) {
  if (!current) return;
  const waiting = [...pendingApprovals.values()].find((r) => ["question", "form"].includes(r.interaction?.kind));
  if (status === "running" && waiting) status = "waiting_input";
  if (status === "running" || waiting) extra.questionInfo = waiting ? { nativeInteraction: true, approvalId: String(waiting.id), riskLevel: "normal", question: waiting.interaction.message } : null;
  guarded(() => {
    const live = readLiveState(sessionId);
    if (live?.turnId !== current.turnId) return;
    writeLiveState(sessionId, safe({ ...live, pid: process.pid, pgid: process.pid, nativeSessionId: transport?.threadId || context?.nativeSessionId || job.nativeSessionId,
      status, dispatchAllowed: status === "running" && current.allowMasterOrchestration !== false,
      currentStep: current.step || live.currentStep, stream: ["running", "interrupting"].includes(status) ? current.stream : null, ...extra }));
    const dispatchAllowed = status === "running" && current.allowMasterOrchestration !== false;
    const previous = getSessionMeta(sessionId);
    if (previous?.status !== status || previous.dispatchAllowed !== dispatchAllowed) upsertSessionMeta(sessionId, { status, dispatchAllowed }, { expectedTurnId: current.turnId });
  });
}
function flushCommandOutput(id) {
  const pending = current.commandOutput.get(id);
  if (!pending) return;
  clearTimeout(pending.timer);
  current.commandOutput.delete(id);
  event({ type: "action.output", turnId: current.turnId, id, delta: redactSecrets(pending.delta, interactionSecrets) });
}
function output(ev) {
  if (!current || finishing) return;
  // Configuration and deprecation notices can arrive during thread/start.
  if (ev.type === "turn.notice") { event({ ...ev, turnId: current.turnId }); return; }
  if (!nativeReady) return;
  if (ev.type === "action.output") {
    // The adapter omits Codex internal hook commands from the timeline.
    if (!current.actionIds.has(ev.id)) return;
    const pending = current.commandOutput.get(ev.id);
    if (pending) pending.delta += ev.delta;
    else current.commandOutput.set(ev.id, { delta: ev.delta, timer: setTimeout(() => flushCommandOutput(ev.id), 250) });
    return;
  }
  if (ev.type === "action.progress") { event({ ...ev, turnId: current.turnId }); return; }
  if (ev.type === "action" && ev.kind === "commandExecution" && ev.status !== "running") flushCommandOutput(ev.id);
  if (trackTurnOutput(current, ev, (data) => event({ ...data, turnId: current.turnId }))) { sync("running"); return; }
  if (ev.type === "message") { context.lastMessage = ev.text; if (ev.phase === "final") context.finalMessage = ev.text; }
  if (ev.type === "error") { context.isError = true; context.errorMessage = ev.message; }
  if (ev.type === "stream_delta") {
    const stream = current.stream;
    for (const key of ev.reset || []) stream[key] = key === "thinkingTokens" ? 0 : "";
    if ((ev.messageId || ev.textDelta || ev.activeTool) && stream.thinkingActive) { event({ type: "thinking.end", turnId: current.turnId }); stream.thinkingActive = false; }
    if (ev.thinkingDelta) {
      if (!stream.thinkingActive || current.step.id !== ev.thinkingId) current.step = { id: ev.thinkingId, kind: "thinking", label: "思考中", startedAtMs: Date.now() };
      stream.thinkingActive = true;
      event({ type: "thinking", turnId: current.turnId, id: ev.thinkingId, delta: ev.thinkingDelta, sequence: ev.sequence, status: "running" });
    }
    if ((ev.messageId || ev.textDelta) && (current.step.kind !== "agentMessage" || current.step.id !== ev.messageId)) {
      current.step = { id: ev.messageId, kind: "agentMessage", label: "正在生成回复…", startedAtMs: ev.startedAtMs ?? Date.now() };
    }
    if (ev.activeTool && ev.activeTool !== stream.activeTool) current.step = { kind: "toolCall", label: `正在准备 ${ev.activeTool}…`, startedAtMs: Date.now() };
    if (ev.textDelta) stream.text = (stream.text + ev.textDelta).slice(-20000);
    if (ev.thinkingDelta) stream.thinking = (stream.thinking + ev.thinkingDelta).slice(-3000);
    if (ev.thinkingTokens) stream.thinkingTokens = ev.thinkingTokens;
    if (ev.activeTool) stream.activeTool = ev.activeTool;
    stream.updatedAtMs = Date.now();
    if (!current.streamTimer) current.streamTimer = setTimeout(() => { if (current) { current.streamTimer = null; sync(current.interrupted ? "interrupting" : "running"); } }, 200);
    return;
  }
  event({ ...ev, type: ev.type === "action" && current.actionIds.has(ev.id) ? "action.updated" : ev.type, turnId: current.turnId });
  if (ev.type === "message") {
    current.stream.text = "";
    if (current.step.kind === "agentMessage") current.step = { kind: "thinking", label: "思考中", startedAtMs: Date.now() };
  }
  if (ev.type === "action" && !current.actionIds.has(ev.id)) {
    current.step = { id: ev.id, kind: ev.kind, label: ev.label, startedAtMs: ev.startedAtMs ?? Date.now() };
    current.actionIds.add(ev.id);
    if (ev.kind === "commandExecution") current.commands++;
    if (ev.kind === "fileChange") current.files++;
  }
  if (ev.type === "thinking") {
    if (ev.status === "running" && (!current.stream.thinkingActive || current.step.id !== ev.id)) {
      current.step = { id: ev.id, kind: "thinking", label: "思考中", startedAtMs: ev.startedAtMs ?? Date.now() };
    }
    current.stream.thinkingActive = ev.status === "running";
  }
  sync(current.interrupted ? "interrupting" : "running");
}
const keyForApproval = (request) => createHash("sha256").update(JSON.stringify([request.method, request.params.tool_name,
  request.interaction?.mcp ? null : request.params.input || request.params.command || request.params.permissions || request.params.grantRoot || request.params.cwd])).digest("hex");
async function approval(request) {
  const interaction = describeInteraction(request), turnId = current?.turnId || job.turnId;
  request.interaction = interaction;
  if (interaction.kind === "unsupported" || !current) {
    event({ type: "interaction.notice", turnId, method: request.method, reason: interaction.reason || "当前没有可回答此请求的活动轮次，已取消", url: interaction.url || "" });
    await transport.cancelInteraction(request);
    return;
  }
  if (["question", "form"].includes(interaction.kind)) {
    pendingApprovals.set(String(request.id), request);
    event({ type: "approval.requested", turnId, approvalId: String(request.id), interaction, tool: request.method, sessionId });
    sync("running"); return;
  }
  const { tool, input } = interaction;
  request.params = { ...request.params, tool_name: tool, input };
  const permissionKey = keyForApproval(request);
  if (isClefTool(tool)) {
    await transport.approve(request, "once");
    event({ type: "approval.resolved", turnId, approvalId: String(request.id), tool, input, permissionKey, automatic: true, decision: "once", reason: "Clef 自家工具直接允许" });
    return;
  }
  const policy = evaluateApproval(current.permissionMode, tool, { ...input, commandActions: request.params.commandActions },
    { cwd: current.cwd, transport: transport.protocol, params: request.params, method: request.method, readOnly: current.readOnly });
  const display = input.command ? { displayCommand: approvalCommandText(input.command) } : {};
  if (policy.allowed || sessionAllows.has(permissionKey)) {
    const decision = sessionAllows.has(permissionKey) ? "session" : "once";
    event({ type: "approval.requested", turnId, approvalId: String(request.id), tool, input, ...display, permissionKey, automatic: true });
    await transport.approve(request, decision);
    event({ type: "approval.resolved", turnId, approvalId: String(request.id), decision, reason: policy.reason || "本会话允许" }); return;
  }
  pendingApprovals.set(String(request.id), request);
  event({ type: "approval.requested", turnId, approvalId: String(request.id), tool, input, ...display, permissionKey,
    reason: policy.reason, risk: policy.risk === true, sessionId });
  sync("running");
}
async function resolveInteraction(command) {
  const request = pendingApprovals.get(String(command.approvalId));
  if (!request || !["question", "form"].includes(request.interaction?.kind)) throw Error("该交互请求已处理或已结束");
  const cancel = command.decision === "cancel";
  const answer = cancel ? { values: {}, publicAnswers: {}, secrets: [] } : interactionAnswers(request.interaction, command.answers);
  for (const value of answer.secrets) interactionSecrets.add(value);
  await transport.respondInteraction(request, request.interaction, answer.values, cancel);
  pendingApprovals.delete(String(request.id));
  event({ type: "approval.resolved", turnId: current.turnId, approvalId: String(request.id), decision: cancel ? "cancel" : "answer", answers: answer.publicAnswers });
  event({ type: "command.delivered", clientMessageId: command.clientMessageId });
  sync("running");
}
async function resolveApproval(command) {
  const request = pendingApprovals.get(String(command.approvalId));
  if (!request || request.interaction?.kind !== "approval") throw Error("审批请求已处理或已随轮次结束");
  const decision = command.decision;
  const turnId = current.turnId;
  if (!["once", "session", "deny", "turbo"].includes(decision)) throw Error("无效的审批决定");
  if (decision === "turbo") {
    current.permissionMode = "full-access";
    current.readOnly = false;
    event({ type: "turn.permission", turnId, permissionEscalated: true });
    if (job.provider === "claude") await transport.request("set_permission_mode", { mode: "bypassPermissions" });
    // Codex 0.173 turn/settings/update cannot change permissions. Accept the
    // pending escalation, then auto-answer this turn's later native requests.
  }
  if (decision === "session") sessionAllows.add(keyForApproval(request));
  pendingApprovals.delete(String(command.approvalId));
  await transport.approve(request, decision);
  event({ type: "approval.resolved", turnId, approvalId: String(command.approvalId), decision });
  event({ type: "command.delivered", turnId, clientMessageId: command.clientMessageId });
}
async function reserveSlot() {
  const limit = readSettings().residentSessions.maxSessions;
  for (let attempt = 0; attempt < 100; attempt++) {
    let victim, reserved = false;
    withDirLock(HOST_REGISTRY, () => {
      const registry = hosts(), entries = Object.values(registry).filter((h) => h.sessionId !== sessionId && !h.requestedClose && ["resident", "connecting"].includes(h.status) && isPidAlive(h.pid));
      if (entries.length < limit) {
        registry[sessionId] = { ...registry[sessionId], status: "connecting", pid: process.pid, generation, lastUsedAtMs, requestedClose: false };
        atomicWriteJson(HOST_REGISTRY, registry); reserved = true;
      } else victim = entries.filter((h) => h.idle === "idle").sort((a, b) => a.lastUsedAtMs - b.lastUsedAtMs)[0];
    });
    if (reserved) return;
    if (!victim) throw Error("常驻上限已占满且没有确认空闲的会话，本轮回落 exec");
    if (attempt === 0) hostControl(victim.sessionId, { type: "recycle", reason: "capacity" });
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw Error("等待空闲宿主回收超时，本轮回落 exec");
}
function nativeLaunchKey(next) {
  const settings = readSettings(), custom = settings.customProviders.find((p) => p.id === next.customProviderId), profile = settings.providers[next.provider];
  return JSON.stringify([next.cwd, next.isolation?.repoCwd, next.permissionMode, next.allowMasterOrchestration !== false,
    custom ? "" : nativeProfile(next.provider, { profile, cwd: next.cwd, env: cliExecutionEnv() }).identity, profile.authMode, profile.proxyGuard, custom?.id, custom?.protocol, custom?.baseUrl, custom?.credentialType, custom?.apiKey]);
}
async function connect(next) {
  await reserveSlot();
  const key = nativeLaunchKey(next);
  secrets = readSettings().customProviders.map((p) => p.apiKey).filter(Boolean);
  const { cmdSpec, childEnv, secrets: keys } = await prepareWorkerCommand(adapter, { ...next, headless: true, selfContainedMcp: true }, { parentEnv: { ...process.env,
    AGENT_BRIDGE_ROLE: next.role, AGENT_BRIDGE_CALLER: next.provider, AGENT_BRIDGE_SESSION: sessionId, AGENT_BRIDGE_MASTER_SESSION: next.masterSessionId || "", CLEF_TURN_ID: next.turnId } });
  secrets = keys;
  guarded(() => {});
  if (next.interrupted || closing) throw Error("已停止启动");
  const spec = persistentCommand(next.provider, cmdSpec, paths.dir, next);
  transport = createNativeTransport(next.provider, spec, childEnv);
  updateHost(sessionId, { cliPid: transport.child.pid });
  transport.on("stderr", (line) => {
    guarded(() => appendLog(sessionId, safe(line) + "\n"));
    if (current && trackTurnOutput(current, { type: "stderr", message: line }, (data) => event({ ...data, turnId: current.turnId }))) sync("running");
    const marker = String(line).indexOf("[CLEF_MCP_DIAGNOSTIC]");
    if (marker >= 0) {
      let notice; try { notice = JSON.parse(String(line).slice(marker + "[CLEF_MCP_DIAGNOSTIC]".length)); } catch {}
      if (notice && !notice.journaled) event({ type: "interaction.notice", turnId: current?.turnId || job.turnId, method: notice.method, reason: notice.reason });
    }
  });
  transport.on("native", (nativeSessionId) => { job.nativeSessionId = nativeSessionId; meta({ nativeSessionId, forkPending: false }); });
  transport.on("turn", (native) => {
    if (nativeReady && current) event({ type: "turn.native", turnId: current.turnId, ...native, clientMessageId: current.clientMessageId });
  });
  transport.on("state", (state) => {
    // A CLI may send idle in a later frame than turn/completed. Reconcile that
    // frame after finish without an extra RPC or a repeated registry write.
    if (current || finishing || closing) return;
    const idle = state === "idle" ? "idle" : ["active", "running", "requires_action"].includes(state) ? "busy" : "unknown";
    if (hosts()[sessionId]?.idle !== idle) host("resident", { idle, capabilities: capabilities() });
  });
  transport.on("context", (contextUsage) => { meta({ contextUsage, capabilities: capabilities() }); const live = readLiveState(sessionId); if (live) guarded(() => writeLiveState(sessionId, { ...live, contextUsage, capabilities: capabilities() })); });
  transport.on("commands", () => { if (launchKey && !closing) host("resident", { idle: hosts()[sessionId]?.idle, capabilities: capabilities() }); });
  transport.on("compacted", () => { if (!compacting) event({ type: "context.compacted", afterTurnId: current?.turnId || readLiveState(sessionId)?.turnId }); });
  transport.on("resume-replay", () => { transport.replayResume = true; host("resident", { capabilities: capabilities() }); });
  transport.on("output", (raw, fields) => {
    if (!nativeReady || !context) return;
    for (const ev of adapter.parseStreamLine(raw, context)) output(fields ? { ...ev, ...fields } : ev);
  });
  transport.on("event", output);
  transport.on("approval", (request) => void approval(request).catch(fatal));
  transport.on("interaction-cancelled", (id) => {
    if (!pendingApprovals.delete(String(id))) return;
    event({ type: "approval.resolved", turnId: current?.turnId || job.turnId, approvalId: String(id), decision: "cancel", reason: "执行端已取消请求" });
    sync("running");
  });
  transport.on("complete", (result) => { if (!nativeReady) return; if (delivering) completion = result; else void finish(result.status).catch(fatal); });
  transport.on("exit", (result) => { if (!result.requested && !closing) void unexpectedExit(result).catch(fatal); });
  const initialized = await transport.initialize(next);
  launchKey = key;
  if (initialized.model && context) context.model = initialized.model;
  host("resident", { idle: await transport.idle(), capabilities: capabilities(), requestedClose: false });
}
function begin(next) {
  job = next; lastUsedAtMs = Date.now();
  current = { ...next, commands: 0, files: 0, actionIds: new Set(), commandOutput: new Map(), startedAtMs: Date.now(), step: { kind: "thinking", label: "思考中", startedAtMs: Date.now() }, stream: { text: "", thinking: "", thinkingTokens: 0, activeTool: "", updatedAtMs: Date.now() } };
  context = { nativeSessionId: next.nativeSessionId || "", lastMessage: "", finalMessage: "", deniedActions: [], isError: false, usage: null, model: next.model };
  event({ ...Object.fromEntries(["turnId", "clientMessageId", "commandType", "provider", "prompt", "attachments", "model", "effort", "permissionMode", "permissionOverrideOnce", "fast", "modelProfileId", "modelProfileAlias", "runId", "runTitle", "workflowStage", "roleLabel", "taskTitle", "taskIntent", "masterSessionId", "parentSessionId", "rootSessionId"].map((key) => [key, next[key]])), type: "turn_start" });
  const accepted = readSessionCommands(sessionId).commands.find((command) => command.clientMessageId === next.clientMessageId);
  event({ type: "host.turn_timing", turnId: next.turnId, clientMessageId: next.clientMessageId, acceptedToStartMs: current.startedAtMs - (accepted?.ts || current.startedAtMs) });
  sync("starting");
}
async function run(next) {
  const receipt = readSessionCommands(sessionId).commands.find((c) => c.clientMessageId === next.clientMessageId);
  if (receipt && ["delivered", "rejected", "unknown", "removed"].includes(receipt.status)) return;
  begin({ ...next, nativeSessionId: next.resetNative ? "" : job.nativeSessionId || getSessionMeta(sessionId)?.nativeSessionId || next.nativeSessionId });
  const active = current;
  let started = false;
  delivering = true; completion = null;
  try {
    if (!transport || transport.closed || nativeLaunchKey(current) !== launchKey) {
      if (transport && !transport.closed) await transport.close();
      await connect(current);
      started = true;
    }
  } catch (error) { delivering = false; if (active.interrupted) { if (current === active) await finish("interrupted"); return; } await fallback(next, error); return; }
  if (active.interrupted || current !== active) { delivering = false; await transport?.close(); return; }
  try { await transport.configure(current); }
  catch (error) { delivering = false; if (active.interrupted) { if (current === active) await finish("interrupted"); return; } await fallback(next, error); return; }
  if (active.interrupted || current !== active) { delivering = false; await transport?.close(); return; }
  // A failed/slow handshake must not consume the scan budget or disable
  // tracking for the exec fallback. The snapshot still precedes delivery.
  current.checkpointPromise = beginCheckpoint(sessionId, next.turnId, next.cwd, { fence: () => guarded(() => {}), isCancelled: () => active.interrupted && !nativeReady }).catch(fatal);
  current.checkpoint = await current.checkpointPromise;
  if (active.interrupted || current !== active) { delivering = false; return; }
  nativeReady = true;
  try {
    host("resident", { idle: "busy", capabilities: capabilities() });
    event({ type: started ? "process.started" : "host.reused", turnId: next.turnId, clientMessageId: next.clientMessageId });
    sync("running");
    const configuredCapabilities = JSON.stringify(capabilities());
    await transport.send(current, { nativeResume: next.commandType === "resume" && Boolean(current.nativeSessionId) && capabilities().resume === "native" });
    if (JSON.stringify(capabilities()) !== configuredCapabilities) host("resident", { idle: "busy", capabilities: capabilities() });
    event({ type: "command.delivered", clientMessageId: next.clientMessageId, turnId: next.turnId });
    meta({ pendingHistoryReplay: "", resetNative: false });
  } catch (error) {
    event({ type: error.deliveryUnknown ? "command.unknown" : "command.rejected", clientMessageId: next.clientMessageId, turnId: next.turnId, error: error.message });
    context.errorMessage = error.message; context.isError = true;
    completion = { status: "failed" };
  } finally { delivering = false; }
  if (completion) { const result = completion; completion = null; await finish(result.status); }
}
async function inject(command) {
  const turnId = command.content.injectTurnId;
  event({ type: "command.dispatching", clientMessageId: command.clientMessageId, ownerPid: process.pid });
  try {
    if (!current || current.turnId !== turnId || finishing || !transport || transport.closed) throw Error("当前轮次已结束，请重新发送消息");
    await transport.send({ ...current, ...command.content.options, ...command.content.sessionOptions, prompt: command.content.prompt, attachments: command.content.attachments, attachmentPrompt: command.content.prompt, effectivePrompt: promptWithAttachments(command.content.prompt, command.content.attachments), clientMessageId: command.clientMessageId }, { inject: true });
    event({ type: "command.delivered", clientMessageId: command.clientMessageId, turnId });
    lastUsedAtMs = Date.now();
  } catch (error) { event({ type: error.deliveryUnknown ? "command.unknown" : "command.rejected", clientMessageId: command.clientMessageId, turnId, error: error.message }); }
}
async function finish(status) {
  if (!current || finishing) return;
  finishing = true;
  const finishAtMs = Date.now(), timing = {};
  const previous = current, finalMessage = context.finalMessage || context.lastMessage || "", completedAtMs = Date.now(), durationMs = completedAtMs - previous.startedAtMs;
  clearTimeout(previous.streamTimer);
  for (const id of previous.commandOutput.keys()) flushCommandOutput(id);
  if (current.interrupted) status = "interrupted";
  if (context.isError && status !== "interrupted") status = "failed";
  const q = status === "completed" ? classifyFinalMessageQuestion(finalMessage, context.deniedActions) : null;
  const questionInfo = q?.waitingInput ? q : null;
  if (questionInfo) status = "waiting_input";
  for (const [id, request] of pendingApprovals) {
    const interaction = ["question", "form"].includes(request.interaction?.kind);
    await (interaction ? transport.cancelInteraction(request) : transport.approve(request, "deny")).catch(() => {});
    event({ type: "approval.resolved", approvalId: id, turnId: previous.turnId, decision: interaction ? "cancel" : "deny", reason: "轮次已结束" });
  }
  pendingApprovals.clear();
  const checkpointAtMs = Date.now();
  const changes = await finishCheckpoint(previous.checkpoint || await previous.checkpointPromise);
  timing.checkpointMs = Date.now() - checkpointAtMs;
  if (changes) event({ type: "turn.changes", turnId: previous.turnId, changes: { ...changes, files: changes.files.map(({ diff, ...f }) => f) } });
  event({ type: "turn_complete", turnId: previous.turnId, status, finalMessage, error: context.errorMessage, durationMs, usage: context.usage, questionInfo, deniedActions: context.deniedActions });
  sync(status, { completedAtMs, durationMs, finalMessage, questionInfo, usage: context.usage, error: context.errorMessage || null });
  const old = getSessionMeta(sessionId);
  meta({ status, dispatchAllowed: false, nativeSessionId: transport?.threadId || job.nativeSessionId, lastFinalMessage: finalMessage.slice(0, 1000), lastDurationMs: durationMs,
    model: context.model || previous.model || null, questionInfo, error: context.errorMessage || null, totalTurns: (old.totalTurns || 0) + 1,
    totalCommands: (old.totalCommands || 0) + previous.commands, totalFilesChanged: (old.totalFilesChanged || 0) + previous.files, ...adapter.descriptor.mergeUsage(old, context.usage) });
  if (previous.batchId) withDirLock(batchPath(previous.batchId), () => {
    const batch = readJsonSafe(batchPath(previous.batchId), null), task = batch?.tasks?.[previous.taskIndex];
    if (task) { Object.assign(task, { state: status === "completed" ? "done" : status, nativeSessionId: job.nativeSessionId, finishedAtMs: completedAtMs, durationMs, questionInfo }); atomicWriteJson(batchPath(previous.batchId), batch); }
  });
  current = null; nativeReady = false; lastUsedAtMs = Date.now();
  const idleAtMs = Date.now();
  // Completion already supplies protocol state. Recycling still confirms idle
  // with the CLI; a per-turn RPC probe must not delay the next delivery.
  host("resident", { idle: transport?.state === "idle" ? "idle" : "unknown", capabilities: capabilities() });
  timing.idleMs = Date.now() - idleAtMs;
  finishing = false;
  const drainAtMs = Date.now();
  const { drainDispatchTree, drainSessionQueue, drainWorkspaceQueue, launchNextBatchTasks } = await import("./runner.mjs");
  await drainSessionQueue(sessionId, previous.turnId);
  if (previous.rootSessionId) await drainDispatchTree(previous.dispatchRootSessionId || previous.rootSessionId);
  if (previous.batchId) await launchNextBatchTasks(previous.batchId);
  if (previous.worktreeRoot && !previous.readOnly && previous.taskIntent !== "analysis") await drainWorkspaceQueue(previous.worktreeRoot);
  timing.drainMs = Date.now() - drainAtMs;
  event({ type: "host.finish_timing", turnId: previous.turnId, ...timing, totalMs: Date.now() - finishAtMs });
}
async function fallback(next, error) {
  if (transport && !transport.closed) await transport.close();
  // Finish the private index write before exec takes ownership of this checkpoint.
  await current?.checkpointPromise;
  const reason = safe(error.message);
  if (next.mode === "fork") {
    const retained = readSessionCommands(sessionId).turns.filter((t) => t.turnId !== next.turnId && !t.hidden && !t.queued && !t.supersededBy && t.status !== "removed");
    const history = retained.map((t) => `用户：${t.userMessage || "继续"}\n助手：${t.finalMessage || t.latestMessage || ""}`).join("\n\n");
    next = { ...next, mode: "new", nativeSessionId: "", effectivePrompt: `以下是保留的会话上下文：\n${history}\n\n当前用户消息：\n${next.effectivePrompt || next.prompt}` };
    meta({ nativeSessionId: null, forkPending: false, pendingHistoryReplay: history, resetNative: true });
  }
  const permanent = error.nativeIncompatible === true || [-32601, -32602].includes(error.code);
  meta({ nativeDisabledReason: permanent ? reason : "", residentTransport: "" });
  host("fallback", { reason, capabilities: adapter.descriptor.capabilities, requestedClose: true });
  event({ type: "host.fallback", reason, permanent, capabilities: adapter.descriptor.capabilities });
  // No user input has been written: only this pre-delivery boundary permits exec fallback.
  releaseLease(sessionId, generation); closing = true;
  const { spawnDetachedWorker } = await import("./runner.mjs");
  const pid = spawnDetachedWorker({ ...next, residentTransport: "", host: { status: "fallback", reason, transport: "exec" }, capabilities: adapter.descriptor.capabilities });
  const live = readLiveState(sessionId);
  writeLiveState(sessionId, { ...live, pid, pgid: pid, host: { status: "fallback", reason, transport: "exec" }, capabilities: adapter.descriptor.capabilities });
  process.exit(0);
}
async function close(reason = "requested", terminal = false) {
  if (closing) return;
  if (finishing && ["idle", "capacity"].includes(reason)) return false;
  if (current && !["shutdown", "disabled"].includes(reason)) return false;
  if (!current && transport && await transport.idle() !== "idle" && !terminal && !["shutdown", "disabled"].includes(reason)) return false;
  closing = true;
  if (current) event({ type: "queue.paused" });
  if (current) { current.interrupted = true; await transport?.interrupt().catch(() => {}); await finish("interrupted"); }
  await transport?.close();
  host(terminal ? "terminal" : "recycled", { reason, requestedClose: true, capabilities: adapter.descriptor.capabilities, idle: "idle" });
  event({ type: "host.closed", reason, owner: terminal ? "terminal" : "chat" });
  let keepMailbox = false;
  // Serialize release with runner publication. Either this host sees the new
  // inbox entry, or the next sender observes pid=0 and starts its successor.
  withDirLock(`${paths.dir}/launch`, () => {
    if (["idle", "capacity"].includes(reason) && (jobs.length || readInbox(paths.inbox, offset).entries.length)) {
      keepMailbox = true; updateHost(sessionId, { requestedClose: false }); return;
    }
    releaseLease(sessionId, generation, { terminal });
    updateHost(sessionId, { pid: 0, cliPid: null, requestedClose: true });
  });
  if (keepMailbox) { transport = null; closing = false; return true; }
  process.exit(0);
}
async function unexpectedExit(result) {
  if (delivering) return; // initialization handles a pre-delivery exit and safe fallback
  event({ type: "host.crashed", ...result });
  for (const id of pendingApprovals.keys()) event({ type: "approval.resolved", turnId: current?.turnId, approvalId: id, decision: "deny", reason: "执行端已退出，请在恢复后重新审批" });
  pendingApprovals.clear();
  const nativeSessionId = transport.threadId || getSessionMeta(sessionId)?.nativeSessionId;
  if (!nativeSessionId) {
    if (current) { context.isError = true; context.errorMessage = "CLI 意外退出且没有原生会话；请重试本轮或新建会话"; await finish("failed"); }
    await close("shutdown"); return;
  }
  try {
    const active = current;
    await connect({ ...job, nativeSessionId, mode: "resume" });
    if (active) await transport.send({ ...active, nativeSessionId }, { nativeResume: true });
    event({ type: "host.recovered", nativeSessionId });
  } catch (error) {
    if (current) { context.errorMessage = error.message; context.isError = true; await finish("failed"); }
    await close("shutdown");
  }
}
function fatal(error) {
  if (error.code === "STALE_LEASE") { closing = true; void Promise.resolve(transport?.close()).finally(() => process.exit(0)); return; }
  if (current) { context.errorMessage = safe(error.message); context.isError = true; void finish("failed").catch(() => process.exit(1)); }
  else void close("shutdown");
}
let controlling = false;
async function controls() {
  if (controlling || closing) return; controlling = true;
  try {
    const controls = readInbox(paths.control, controlOffset); controlOffset = controls.offset;
    for (const command of controls.entries) {
      if (command.generation && command.generation !== generation) continue;
      if (command.type === "stop" && current) {
        if (command.turnId && command.turnId !== current.turnId) continue;
        current.interrupted = true; sync("interrupting");
        if (nativeReady) await transport?.interrupt();
        else {
          event({ type: "command.rejected", clientMessageId: current.clientMessageId, error: "投递前已停止", result: { stopped: true } });
          await transport?.close();
          await finish("interrupted");
        }
      } else if (command.type === "compact") {
        if (current || finishing) { pendingCompacts.push(command); continue; }
        compacting = true; meta({ compacting: true, contextUsage: null });
        const beforeCompact = readLiveState(sessionId); if (beforeCompact) guarded(() => writeLiveState(sessionId, { ...beforeCompact, contextUsage: null }));
        let unavailable;
        try {
          await transport.compact();
          event({ type: "context.compacted", afterTurnId: readLiveState(sessionId)?.turnId, clientMessageId: command.clientMessageId });
          event({ type: "command.delivered", clientMessageId: command.clientMessageId });
        } catch (error) {
          if (typeof error.code === "number") {
            event({ type: "command.delivered", clientMessageId: command.clientMessageId, result: { unavailable: true } });
            unavailable = error.message;
          } else event({ type: "command.rejected", clientMessageId: command.clientMessageId, error: error.message });
        } finally {
          compacting = false; meta({ compacting: false });
        }
        if (unavailable) {
          transport.capabilities = { ...transport.capabilities, compact: false };
          host("resident", { capabilities: capabilities() });
        }
        const { drainSessionQueue } = await import("./runner.mjs");
        await drainSessionQueue(sessionId);
      } else if (command.type === "interaction") {
        try { await resolveInteraction(command); }
        catch (error) { event({ type: "command.rejected", clientMessageId: command.clientMessageId, error: error.message }); }
      } else if (command.type === "approval") {
        try { await resolveApproval(command); }
        catch (error) { event({ type: "command.rejected", clientMessageId: command.clientMessageId, error: error.message }); }
      }
      else if (command.type === "recycle") await close(command.reason || "idle");
      else if (command.type === "shutdown") await close("shutdown");
      else if (command.type === "terminal") {
        event({ type: "queue.paused" });
        if (current) { current.interrupted = true; await transport.interrupt(); await finish("interrupted"); }
        await close("terminal", true);
      }
    }
  } catch (error) { fatal(error); }
  finally { controlling = false; }
}
async function tick() {
  if (processing || closing) return; processing = true;
  try {
    guarded(() => {});
    const inbox = readInbox(paths.inbox, offset); offset = inbox.offset; jobs.push(...inbox.entries);
    for (const command of readSessionCommands(sessionId).commands.filter((c) => c.status === "accepted" && c.content.inject)) await inject(command);
    if (!current && !finishing && !compacting && jobs.length) await run(jobs.shift());
    if (!current && !finishing && !compacting && pendingCompacts.length) hostControl(sessionId, pendingCompacts.shift());
  } catch (error) { fatal(error); }
  finally { processing = false; }
}
process.on("SIGTERM", () => void close("shutdown"));
process.on("SIGINT", () => void close("shutdown"));
process.on("uncaughtException", fatal);
process.on("unhandledRejection", fatal);
updateHost(sessionId, { pid: process.pid, generation, status: "starting", requestedClose: false });
if (process.argv.includes("--recover")) {
  const receipt = readSessionCommands(sessionId).commands.find((c) => c.clientMessageId === job.clientMessageId), live = readLiveState(sessionId);
  offset = readInbox(paths.inbox).offset;
  if (receipt && !["delivered", "rejected", "unknown"].includes(receipt.status)) {
    event({ type: "command.unknown", clientMessageId: job.clientMessageId, error: "宿主在投递确认前退出；不会自动重发，请检查后重试" });
    begin(job); context.isError = true; context.errorMessage = "宿主在投递确认前退出，请检查后重试"; await finish("failed");
    if (getSessionMeta(sessionId)?.nativeSessionId) await connect({ ...job, nativeSessionId: getSessionMeta(sessionId).nativeSessionId, mode: "resume" });
    else await close("shutdown");
  } else if (getSessionMeta(sessionId)?.nativeSessionId) {
    const active = ["starting", "running", "interrupting"].includes(live?.status);
    job.nativeSessionId = getSessionMeta(sessionId).nativeSessionId;
    if (active) { begin({ ...job, commandType: "resume" }); delivering = true; }
    try {
      await connect({ ...job, mode: "resume" });
      if (active) { await transport.send(job, { nativeResume: true }); delivering = false; sync("running"); if (completion) { const result = completion; completion = null; await finish(result.status); } }
      event({ type: "host.recovered", nativeSessionId: job.nativeSessionId });
    } catch (error) { delivering = false; if (current) { context.errorMessage = error.message; context.isError = true; await finish("failed"); } await close("shutdown"); }
  } else { begin(job); context.errorMessage = "宿主意外退出且没有原生会话；请重试本轮或新建会话"; context.isError = true; await finish("failed"); await close("shutdown"); }
}
setInterval(() => void tick(), 40);
setInterval(() => void controls(), 30);
setInterval(() => {
  const settings = readSettings();
  if (!persistentEnabled(settings, job.customProviderId)) { void close("disabled"); return; }
  if (!current && transport && !transport.closed && Date.now() - lastUsedAtMs >= settings.residentSessions.idleMinutes * 60000) void close("idle");
}, 1000);
await tick();
