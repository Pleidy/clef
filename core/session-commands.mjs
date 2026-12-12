import { randomUUID } from "node:crypto";
import { appendEvent, claimSessionCommand, eventsPath, findSessionByNativeId, getSessionMeta, isTurnActive, queuePath, readLiveState, readQueuedMessages, readSessionCommands, readSettings, removeQueuedMessage, updateQueue, upsertSessionMeta, withDirLock } from "./store.mjs";
import { drainSessionQueue, interruptSession, resolveSessionOptions, startWorkerSession } from "./runner.mjs";
import { startDirectSession } from "./direct-api.mjs";
import { CONTINUE_PROMPT, hostControl, isHostPid, persistentEnabled } from "./session-runtime.mjs";

import { createScratch, manageSession } from "./session-management.mjs";
import { normalizeAttachments, storeSessionAttachments } from "./attachments.mjs";
import { interactionAnswers, redactSecrets } from "./session-interactions.mjs";
import { delegationMention } from "./delegation-rules.mjs";
export { CONTINUE_PROMPT };
const MANAGEMENT = ["session-rename", "session-pin", "session-archive", "session-delete", "session-undo", "session-read", "notification-claim", "project-convert"];
const TYPES = [...MANAGEMENT,"send", "delegate", "stop", "resume", "queue-edit", "queue-remove", "queue-send-now", "approve", "respond", "compact", "fork", "rewind", "undo"];
const optionKeys = ["modelProfile", "modelTier", "taskMode", "model", "effort", "permissionMode", "readOnly", "fast", "customProviderId", "isolation", "conflictPolicy", "taskIntent", "roleLabel", "runId", "runTitle", "workflowStage", "fork"];

export function submitNewSessionCommand(start, options) {
  const sessionId = start.sessionId || randomUUID();
  let mention;
  try { mention = delegationMention(start.prompt, readSettings(), start.delegation); }
  catch (error) { return { ok: false, error: error.message }; }
  if (mention) start = { ...start, delegation: mention.target };
  queuePath(sessionId);
  const existing = getSessionMeta(sessionId);
  if (existing && !readSessionCommands(sessionId).commands.some((c) => c.clientMessageId === start.clientMessageId && c.content.start)) return { ok: false, error: "会话 id 已存在" };
  if (!existing) {
    const staged = normalizeAttachments(start.attachments, { staged: true });
    if (start.noProject) start = { ...start, cwd: createScratch(sessionId, start.title || start.prompt) };
    start = { ...start, attachments: storeSessionAttachments(staged, { ...start, sessionId }, { move: true }) };
  }
  if (!existing) upsertSessionMeta(sessionId, { provider: start.provider, customProviderId: start.customProviderId || "", sessionRole: start.asMaster ? "master" : "worker", masterSessionId: start.asMaster ? sessionId : "", rootSessionId: sessionId, masterCaller: "desktop", title: start.title || (mention ? mention.prompt.slice(0,30) : ""), cwd: start.cwd, noProject: start.noProject === true, projectName: start.noProject ? "无" : "", runMode: start.provider === "direct" ? "direct" : "cli", permissionMode: start.permissionMode || "ask", status: mention ? "completed" : "starting", createdAtMs: Date.now() });
  return submitSessionCommand({ ...start, sessionId, type: mention ? "delegate" : "send", ...(mention ? { prompt: mention.prompt, delegation: mention.target } : {}), start }, options);
}

/** Accept synchronously into the journal; transport dispatch may run after the HTTP receipt. */
export async function submitSessionCommand(input, { waitForDispatch = false } = {}) {
  const meta = getSessionMeta(input.sessionId) || findSessionByNativeId(input.sessionId);
  if (!meta) return { ok: false, error: "找不到可续接的会话" };
  const sessionId = meta.sessionId, clientMessageId = input.clientMessageId || randomUUID(), settings = readSettings();
  let type = input.type || "send", mention;
  if (meta.external && !MANAGEMENT.includes(type)) return { ok: false, error: "外部主会话仅记录来源，无法续接" };
  if (["send", "delegate"].includes(type)) {
    try { mention = delegationMention(input.prompt, settings, input.delegation); }
    catch (error) { return { ok: false, error: error.message }; }
    if (mention) type = "delegate";
    else if (type === "delegate") return { ok: false, error: "请选择已启用的执行端" };
  }
  if (!TYPES.includes(type) || typeof clientMessageId !== "string") return { ok: false, error: "命令类型或 clientMessageId 无效" };
  for (const key of ["immediate", "queue", "fork", "fast", "readOnly"]) if (input[key] !== undefined && typeof input[key] !== "boolean") return { ok: false, error: `${key} 必须是布尔值` };
  const options = Object.fromEntries(optionKeys.filter((key) => input[key] !== undefined).map((key) => [key, input[key]]));
  if (options.roleLabel === undefined && input.label !== undefined) options.roleLabel = input.label;
  const journal = readSessionCommands(sessionId), previous = journal.commands.find((c) => c.clientMessageId === clientMessageId);
  if (previous) return { ok: true, accepted: true, duplicate: true, sessionId, clientMessageId, command: previous };
  let prompt = mention ? mention.prompt : String(input.prompt || "").trim();
  const latest = journal.turns.findLast((t) => t.commandType !== "resume" && t.status !== "removed" && (t.userMessage || t.attachments?.length));
  const queued = readQueuedMessages(sessionId).filter((item) => item.queued !== false);
  const resumeQueue = type === "resume" && queued.length > 0;
  const nativeResume = type === "resume" && Boolean(meta.nativeSessionId) && meta.residentTransport !== "stream-json" && meta.capabilities?.resume === "native" && meta.host?.status !== "fallback" && persistentEnabled(readSettings(), meta.customProviderId);
  let attachmentInput = input.attachments;
  if (type === "resume") prompt = nativeResume ? "" : meta.nativeSessionId || meta.runMode === "direct" ? CONTINUE_PROMPT : latest?.originalPrompt || latest?.userMessage || "";
  if (type === "resume" && !resumeQueue && !meta.nativeSessionId && meta.runMode !== "direct") attachmentInput = latest?.attachments;
  if (input.retryTurnId) {
    const turn = journal.turns.find((t) => t.turnId === input.retryTurnId);
    if (!turn) return { ok: false, error: "找不到需要重试的轮次" };
    prompt = turn.originalPrompt || turn.userMessage;
    attachmentInput = turn.attachments;
    options.permissionMode = "full-access";
  }
  if (type === "queue-edit") attachmentInput = queued.find((item) => item.id === input.targetId)?.attachments;
  let attachments;
  try { attachments = normalizeAttachments(attachmentInput, { session: meta }); } catch (error) { return { ok: false, error: error.message }; }
  if (["send", "delegate", "queue-edit"].includes(type) && (!prompt.trim() && !attachments.length || prompt.length > 200_000)) return { ok: false, error: "消息不能为空且不能超过 200000 字符" };
  if (type === "resume" && !prompt && !attachments.length && !resumeQueue && !nativeResume) return { ok: false, error: "没有可恢复的原始提问" };
  const live = readLiveState(sessionId), busy = !input.start && (meta.compacting || isTurnActive(live, meta).active && (live?.status !== "waiting_input" || live.questionInfo?.nativeInteraction) || journal.commands.some((c) => ["send", "resume"].includes(c.commandType) && !c.content.queued && !c.content.resumeQueue && ["accepted", "dispatching"].includes(c.status)));
  if (input.questionTurnId && (live?.status !== "waiting_input" || live.turnId !== input.questionTurnId)) return { ok: false, conflict: true, error: "该问题已续接或结案，请刷新会话" };
  const secret = settings.customProviders.find((p) => p.id === meta.customProviderId)?.apiKey;
  let responseAnswers;
  if (type === "respond") {
    const pending = journal.turns.flatMap((t) => t.approvals || []).find((a) => a.approvalId === input.approvalId && a.status === "pending" && ["question", "form"].includes(a.interaction?.kind));
    if (!pending || !["submit", "cancel"].includes(input.decision)) return { ok: false, error: "该交互请求已处理或回答方式无效" };
    try { responseAnswers = input.decision === "cancel" ? { values: {}, publicAnswers: {} } : interactionAnswers(pending.interaction, input.answers); }
    catch (error) { return { ok: false, error: error.message }; }
  }
  if (secret) { prompt = prompt.split(secret).join("[REDACTED]"); attachments = attachments.map((a) => a.kind === "text" ? { ...a, text: a.text.split(secret).join("[REDACTED]") } : a); }
  let sessionOptions, resolutionError;
  if (["send", "resume"].includes(type) && meta.runMode !== "direct") {
    try { sessionOptions = resolveSessionOptions({ ...(input.start ? { provider: input.start.provider, role: input.start.asMaster ? "master" : "worker" } : {}), ...options }, { settings, existing: input.start ? null : meta, live }); }
    catch (error) { resolutionError = error.message; }
  }
  const inject = type === "send" && busy && !live?.questionInfo?.nativeInteraction && !meta.compacting && meta.capabilities?.steering === "inject" && isHostPid(live?.pid, sessionId) && !input.queue && !input.immediate;
  const content = { prompt, attachments, ...(mention ? { delegation: mention.target } : {}), management: MANAGEMENT.includes(type) ? { title: input.title, value: input.value, location: input.location, name: input.name, initGit: input.initGit, inPlace: input.inPlace } : undefined, options, sessionOptions, queued: type === "send" && !inject && (busy || queued.length > 0), inject, injectTurnId: inject ? live.turnId : undefined, targetId: input.targetId,
    approvalId: input.approvalId, decision: input.decision, ...(responseAnswers ? { answers: redactSecrets(responseAnswers.publicAnswers, settings.customProviders.map((p) => p.apiKey)) } : {}),
    immediate: input.immediate === true, retryOf: input.retryOf, resumeQueue, start: input.start ? { ...input.start, attachments: undefined, prompt } : undefined, permissionOverrideOnce: Boolean(input.retryTurnId), retryTurnId: input.retryTurnId, targetTurnId: input.targetTurnId, confirmed: input.confirmed };
  let duplicate;
  withDirLock(`${eventsPath(sessionId)}.commands`, () => {
    duplicate = readSessionCommands(sessionId).commands.find((c) => c.clientMessageId === clientMessageId);
    if (!duplicate) {
      if (["send", "resume"].includes(type) && readSessionCommands(sessionId).queuePaused && readQueuedMessages(sessionId).length) appendEvent(sessionId, { type: "queue.resumed" });
      appendEvent(sessionId, { type: "command.accepted", clientMessageId, commandType: type, content });
    }
  });
  if (duplicate) return { ok: true, accepted: true, duplicate: true, sessionId, clientMessageId, command: duplicate };
  const receipt = { ok: true, accepted: true, sessionId, clientMessageId };
  const finish = (status, result = {}) => {
    appendEvent(sessionId, { type: `command.${status}`, clientMessageId, error: result.error, result });
    if (input.start && status === "rejected" && !result.stopped) upsertSessionMeta(sessionId, { status: "failed", error: result.error });
    return { ...receipt, ...result, queuedMessages: readQueuedMessages(sessionId) };
  };
  const deliver = async () => {
    if (resolutionError) return finish("rejected", { ok: false, error: resolutionError });
    if (inject) return { ...receipt, injected: true, turnId: live.turnId };
    if (type === "send" && content.queued) {
      let stopped;
      if (input.immediate) {
        stopped = interruptSession(sessionId, { immediate: true });
        if (!stopped.ok && busy) return finish("rejected", stopped);
      }
      if (stopped?.status === "interrupted" || !isTurnActive(readLiveState(sessionId), getSessionMeta(sessionId)).active) {
        await drainSessionQueue(sessionId, "", { resume: true });
      }
      return { ...receipt, queued: true, item: { id: clientMessageId, clientMessageId, prompt, attachments, options: sessionOptions, createdAtMs: Date.now() }, queuedMessages: readQueuedMessages(sessionId) };
    }
    if (!claimSessionCommand(sessionId, clientMessageId)) return receipt;
    try {
      if (MANAGEMENT.includes(type)) { const result = await manageSession(getSessionMeta(sessionId), { ...input, type, clientMessageId }); return finish(result.ok ? "delivered" : "rejected", result); }
      if (type === "stop") { const result = interruptSession(sessionId); return finish(result.ok ? "delivered" : "rejected", result); }
      if (["compact", "fork", "rewind", "undo"].includes(type)) {
        const { executeSessionFeature } = await import("./session-features.mjs");
        const result = await executeSessionFeature(getSessionMeta(sessionId), { ...input, type, clientMessageId });
        return result.deferred ? receipt : finish(result.ok ? "delivered" : "rejected", result);
      }
      if (type === "respond") {
        if (!isHostPid(live?.pid, sessionId)) return finish("rejected", { ok: false, error: "交互宿主已退出，请恢复会话" });
        hostControl(sessionId, { type: "interaction", approvalId: input.approvalId, decision: input.decision, answers: responseAnswers.values, clientMessageId });
        return receipt;
      }
      if (type === "approve") {
        if (!["once", "session", "deny", "turbo"].includes(input.decision) || !journal.turns.some((turn) => turn.approvals?.some((approval) => approval.approvalId === input.approvalId && approval.status === "pending" && !approval.interaction))) return finish("rejected", { ok: false, error: "审批请求不存在或已处理" });
        const delegated = journal.turns.flatMap(t => t.approvals || []).find(a => a.approvalId === input.approvalId && a.source === "delegation");
        if (delegated) {
          if (!["once", "deny"].includes(input.decision)) return finish("rejected", { ok: false, error: "权限提升确认只接受允许或拒绝" });
          appendEvent(sessionId, { type: "approval.resolved", turnId: delegated.turnId || live?.turnId, approvalId: input.approvalId, decision: input.decision });
          return finish("delivered", { ok: true });
        }
        if (!isHostPid(live?.pid, sessionId)) return finish("rejected", { ok: false, error: "审批宿主已退出，请恢复会话" });
        hostControl(sessionId, { type: "approval", approvalId: input.approvalId, decision: input.decision, clientMessageId });
        return receipt;
      }
      if (type.startsWith("queue-")) {
        const item = readQueuedMessages(sessionId).find((q) => q.id === input.targetId);
        if (!item) return finish("rejected", { ok: false, error: "该消息已投递或不存在，不能修改队列" });
        if (type === "queue-send-now" && busy) {
          const result = interruptSession(sessionId, { immediate: true });
          if (!result.ok) return finish("rejected", result);
        }
        const result = withDirLock(`${eventsPath(sessionId)}.commands`, () => {
          if (!readQueuedMessages(sessionId).some((q) => q.id === item.id)) return finish("rejected", { ok: false, error: "该消息已投递或不存在，不能修改队列" });
          if (!item.clientMessageId) {
            if (type === "queue-remove") removeQueuedMessage(sessionId, item.id);
            else updateQueue(sessionId, (queue) => {
              const index = queue.findIndex((q) => q.id === item.id), target = queue[index];
              if (!target || target.dispatchId) throw Error("消息正在投递，不能修改");
              if (type === "queue-edit") target.prompt = prompt;
              else { queue.splice(index, 1); queue.unshift(target); }
            });
          }
          return finish("delivered", { ok: true, removed: type === "queue-remove" });
        });
        if (result.ok && type === "queue-send-now") await drainSessionQueue(sessionId, "", { resume: true });
        return result;
      }
      if (resumeQueue) {
        const result = finish("delivered", { ok: true, resumeQueue: true });
        await drainSessionQueue(sessionId, "", { resume: true });
        return result;
      }
      if (type === "delegate") {
        const childId = randomUUID(), cwd = meta.cwd || createScratch(childId, prompt);
        const result = await startWorkerSession({ provider: mention.target.provider, customProviderId: mention.target.customProviderId, prompt, attachments, cwd, noProject: meta.noProject || !meta.cwd, reserved: { sessionId: childId },
          masterSessionId: meta.sessionRole === "master" ? sessionId : meta.masterSessionId || sessionId, masterTitle: meta.masterTitle || meta.title, masterCaller: meta.provider, role: "worker",
          runId: options.runId, runTitle: options.runTitle, roleLabel: options.roleLabel });
        if (result.ok && !meta.cwd) upsertSessionMeta(result.sessionId, { noProject: true, projectName: "无" });
        return result.ok ? finish("delivered", { ok: true, childSessionId: result.sessionId, childTurnId: result.turnId }) : finish("rejected", result);
      }
      if (meta.runMode === "direct" && options.fork) return finish("rejected", { ok: false, error: "直接 API 对话不支持 CLI 分叉" });
      const result = meta.runMode === "direct" ? startDirectSession({ sessionId, prompt, attachments, ...options, clientMessageId })
        : await startWorkerSession({ ...input.start, ...options, sessionId: input.start ? "" : sessionId, ...(input.start ? { reserved: { sessionId } } : {}), prompt, attachments, sessionOptions, clientMessageId, commandType: type,
          permissionOverrideOnce: Boolean(input.retryTurnId), role: meta.sessionRole === "master" ? "master" : "worker", masterCaller: meta.masterCaller || "desktop",
          userChoice: live?.status === "waiting_input" && !options.fork ? { questionTurnId: input.questionTurnId || live.turnId, choice: input.choice || prompt } : null });
      if (!result.ok) return finish("rejected", result);
      if (result.sessionId !== sessionId) return finish("delivered", { ...result, forkSessionId: result.sessionId });
      return { ...receipt, ...result };
    } catch (error) { return finish("unknown", { ok: false, error: secret ? String(error.message).split(secret).join("[REDACTED]") : error.message }); }
  };
  const task = new Promise((resolve) => setImmediate(() => { void deliver().then(resolve).catch((error) => resolve(finish("unknown", { ok: false, error: error.message }))); }));
  return waitForDispatch ? task : receipt;
}
