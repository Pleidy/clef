/** History operations share the command journal, host ownership and checkpoint store. */
import { randomUUID } from "node:crypto";
import { appendEvent, isTurnActive, readLiveState, readSessionCommands, upsertSessionMeta, writeLiveState } from "./store.mjs";
import { checkpointDiff, previewRestore, restoreCheckpoint } from "./checkpoints.mjs";
import { hostControl, isHostPid, shutdownSessionHost } from "./session-runtime.mjs";

export const visibleTurns = (id) => readSessionCommands(id).turns.filter((t) => !t.hidden && !t.queued && t.status !== "removed" && !t.supersededBy);
const historyText = (turns) => turns.map((t) => `用户：${t.userMessage || "继续"}\n助手：${t.finalMessage || t.latestMessage || ""}`).join("\n\n");
export function featurePreview(sessionId, type, turnId) {
  const turns = visibleTurns(sessionId), index = turns.findIndex((t) => t.turnId === turnId);
  if (index < 0) return { ok: false, error: "找不到该轮次" };
  const selected = type === "rewind" ? turns.slice(index) : [turns[index]];
  const preview = previewRestore(sessionId, selected.map((t) => t.turnId));
  return preview.ok ? { ok: true, turnIds: preview.turnIds, files: preview.files.map((f) => f.path) } : preview;
}
export async function executeSessionFeature(meta, command) {
  const { sessionId } = meta, { type, clientMessageId } = command;
  if (["rewind", "undo"].includes(type) && (isTurnActive(readLiveState(sessionId), meta).active || meta.compacting)) return { ok: false, error: "请先停止当前轮次" };
  const turns = visibleTurns(sessionId);
  const targetTurnId = type === "fork" && command.targetTurnId === undefined
    ? turns.findLast((turn) => turn.status === "completed")?.turnId
    : command.targetTurnId;
  const index = turns.findIndex((turn) => turn.turnId === targetTurnId);
  if (type === "compact") {
    if (!meta.capabilities?.compact) return { ok: true, unavailable: true };
    const live = readLiveState(sessionId);
    if (!isHostPid(live?.pid, sessionId)) return { ok: true, unavailable: true };
    hostControl(sessionId, { type: "compact", clientMessageId }); return { ok: true, deferred: true };
  }
  if (index < 0) return { ok: false, error: "找不到该轮次" };
  if (type === "fork") {
    if (!meta.capabilities?.fork) return { ok: true, unavailable: true };
    const forkId = randomUUID(), selected = turns[index], retained = turns.slice(0, index + 1);
    const native = meta.nativeSessionId && (meta.provider === "codex" && meta.capabilities.transport === "app-server" && selected.nativeTurnId || meta.provider === "claude" && selected.nativeMessageId || index === turns.length - 1 && ["acp", "rpc"].includes(meta.capabilities.transport));
    upsertSessionMeta(forkId, { provider: meta.provider, customProviderId: meta.customProviderId || "", customProviderName: meta.customProviderName, cwd: meta.cwd, project: meta.project,
      title: `${meta.title || "会话"} · 分叉`, sessionRole: "master", rootSessionId: forkId, masterSessionId: forkId, masterCaller: "desktop", depth: 0, runMode: "cli", status: "completed",
      model: selected.model || meta.model, effort: selected.effort || meta.effort, permissionMode: meta.sessionPermissionMode || "ask", sessionPermissionMode: meta.sessionPermissionMode || "ask", fast: meta.fast,
      modelProfileId: meta.modelProfileId, modelProfileAlias: meta.modelProfileAlias, capabilities: meta.capabilities, residentTransport: meta.residentTransport,
      forkedFromSessionId: sessionId, forkedFromTurnId: targetTurnId, forkedFromTitle: meta.title, forkPending: true, nativeSessionId: native ? meta.nativeSessionId : null,
      forkNativeTurnId: selected.nativeTurnId, forkNativeMessageId: selected.nativeMessageId, pendingHistoryReplay: native ? "" : historyText(retained), resetNative: !native, createdAtMs: Date.now() });
    for (const turn of retained) appendEvent(forkId, { type: "turn.snapshot", turnId: `fork-${turn.turnId}`, turn: { ...turn, turnId: `fork-${turn.turnId}`, changes: undefined } });
    writeLiveState(forkId, { sessionId: forkId, provider: meta.provider, status: "completed", pid: null, turnId: `fork-${selected.turnId}`, nativeSessionId: native ? meta.nativeSessionId : null }, { allowNewTurn: true });
    appendEvent(sessionId, { type: "session.forked", clientMessageId, forkSessionId: forkId, targetTurnId });
    return { ok: true, sessionId: forkId, forkSessionId: forkId };
  }
  const preview = featurePreview(sessionId, type, targetTurnId);
  if (!preview.ok) return preview;
  if (command.confirmed !== true) return { ...preview, requiresConfirmation: true };
  if (!await shutdownSessionHost(sessionId)) return { ok: false, error: "请先退出终端接管，再恢复工作目录文件" };
  const restoredFiles = await restoreCheckpoint(sessionId, preview.turnIds);
  appendEvent(sessionId, { type: "checkpoint.restored", targetTurnId, turnIds: preview.turnIds, restoredFiles, operation: type });
  if (type === "rewind") {
    const retained = turns.slice(0, index);
    appendEvent(sessionId, { type: "view.rewound", targetTurnId, hiddenTurnIds: turns.slice(index).map((t) => t.turnId) });
    upsertSessionMeta(sessionId, { nativeSessionId: null, resetNative: true, pendingHistoryReplay: historyText(retained), contextUsage: null, status: "completed", activeTurnId: retained.at(-1)?.turnId || "", lastFinalMessage: retained.at(-1)?.finalMessage || "", totalTurns: retained.length });
    writeLiveState(sessionId, { ...readLiveState(sessionId), nativeSessionId: null, contextUsage: null, status: "completed", turnId: retained.at(-1)?.turnId || "", pid: null }, { allowNewTurn: true });
  }
  return { ok: true, restoredFiles };
}
export function sessionCheckpoint(sessionId, turnId) { return checkpointDiff(sessionId, turnId); }
