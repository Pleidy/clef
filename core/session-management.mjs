/** Session records and project changes share the command journal and existing index. */
import { mkdirSync, renameSync, existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DATA_ROOT, withDirLock, eventsPath, appendEvent, deleteBridgeSession, getSessionMeta, hasPendingWorktree, isTurnActive, readLiveState, readSessionCommands, readSessionsIndex, renameSession, upsertSessionMeta, writeLiveState } from "./store.mjs";
import { shutdownSessionHost, forgetSessionHost } from "./session-runtime.mjs";
import { relocateCheckpoints } from "./checkpoints.mjs";
import { execGit } from "./git.mjs";

export const SESSION_UNDO_MS = 5000;
const deletions = new Map();
export function createScratch(sessionId, title) {
  const name = Array.from(String(title || "新聊天").replace(/[^\p{L}\p{N}]/gu, "")).slice(0, 24).join("") || "新聊天";
  const now = new Date(), date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const cwd = join(DATA_ROOT, "scratch", `${date}-${name}-${sessionId.slice(0, 8)}`);
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  return cwd;
}
function scheduleDelete(meta) {
  clearTimeout(deletions.get(meta.sessionId));
  const timer = setTimeout(async () => {
    deletions.delete(meta.sessionId);
    const current = getSessionMeta(meta.sessionId);
    if (current?.deleteCommandId !== meta.deleteCommandId || !current.deletedUntil) return;
    if ((meta.external || await shutdownSessionHost(meta.sessionId)) && deleteBridgeSession(meta.sessionId)) {
      if (!meta.external) forgetSessionHost(meta.sessionId);
    }
    else if (getSessionMeta(meta.sessionId)?.deleteCommandId === meta.deleteCommandId) upsertSessionMeta(meta.sessionId, { deletedUntil: null, deleteCommandId: null });
  }, Math.max(0, meta.deletedUntil - Date.now()));
  timer.unref(); deletions.set(meta.sessionId, timer);
}
export function resumePendingDeletes() {
  for (const meta of Object.values(readSessionsIndex().sessions || {})) if (meta.deletedUntil) scheduleDelete(meta);
}
const pick = (meta, keys) => Object.fromEntries(keys.map((key) => [key, meta[key] ?? null]));
export async function manageSession(meta, command) {
  const { sessionId } = meta, { type, clientMessageId } = command;
  if (type === "session-read") {
    upsertSessionMeta(sessionId, { readAtMs: Date.now() }); return { ok: true };
  }
  if (type === "notification-claim") {
    // Command acceptance/claim is serialized; preserve the decision across monitor restarts.
    return withDirLock(`${eventsPath(sessionId)}.notifications`, () => {
      const turnId = command.targetId, notified = getSessionMeta(sessionId).notifiedTurns || [];
      if (!turnId || notified.includes(turnId)) return { ok: true, claimed: false };
      upsertSessionMeta(sessionId, { notifiedTurns: [...notified, turnId] }); return { ok: true, claimed: true };
    });
  }
  if (type === "session-undo") {
    const journal = readSessionCommands(sessionId), original = journal.commands.find((c) => c.clientMessageId === command.targetId);
    const undo = original?.result?.undo;
    if (!undo || undo.expiresAtMs < Date.now() || journal.commands.some((c) => c.commandType === type && c.content.targetId === command.targetId && c.status === "delivered")) return { ok: false, error: "撤销时间已过" };
    clearTimeout(deletions.get(sessionId)); deletions.delete(sessionId);
    upsertSessionMeta(sessionId, undo.before); return { ok: true, restored: true };
  }
  if (type === "project-convert") {
    if (!meta.noProject) return { ok: false, error: "该会话已有项目" };
    if (isTurnActive(readLiveState(sessionId), meta).active) return { ok: false, error: "请在本轮结束后转为项目" };
    if (command.location && (typeof command.location !== "string" || !isAbsolute(command.location))) return { ok: false, error: "请输入绝对目录路径" };
    const name = String(command.name || "").trim();
    if (command.inPlace && (!name || name === "." || name === ".." || /[/\\]/.test(name))) return { ok: false, error: "请输入不含路径分隔符的项目名称" };
    const cwd = resolve(command.inPlace ? join(dirname(meta.cwd), name) : command.location || meta.cwd), moved = cwd !== resolve(meta.cwd);
    if (moved && existsSync(cwd)) return { ok: false, error: "目标目录已存在，请更换项目名称或位置" };
    if (moved) {
      if (!await shutdownSessionHost(sessionId)) return { ok: false, error: "请先退出终端接管" };
      if (existsSync(cwd)) return { ok: false, error: "目标目录已存在，请更换项目名称或位置" };
      mkdirSync(dirname(cwd), { recursive: true }); renameSync(meta.cwd, cwd);
      await relocateCheckpoints(sessionId, cwd);
    }
    if (command.initGit) execGit(["init", "--quiet", cwd]);
    const patch = { cwd, worktreeRoot: cwd, noProject: false, projectName: String(command.name || basename(cwd)).trim() || basename(cwd) };
    const autoTitle = meta.autoTitle || (!meta.manualTitle ? meta.title : "");
    if (autoTitle?.includes("｜")) { patch.autoTitle = autoTitle.replace(/^(.*?)｜[^｜]*｜/, (_, prefix) => `${prefix}｜${patch.projectName}｜`); if (!meta.manualTitle) patch.title = patch.autoTitle; }
    if (moved) {
      const turns = readSessionCommands(sessionId).turns.filter((t) => !t.hidden && !t.queued && t.status !== "removed");
      Object.assign(patch, { nativeSessionId: null, resetNative: true, pendingHistoryReplay: turns.map((t) => `用户：${t.userMessage || "继续"}\n助手：${t.finalMessage || t.latestMessage || ""}`).join("\n\n") });
      const live = readLiveState(sessionId); if (live) writeLiveState(sessionId, { ...live, cwd, nativeSessionId: null, pid: null }, { allowNewTurn: true });
    }
    upsertSessionMeta(sessionId, patch); appendEvent(sessionId, { type: "project.converted", cwd, name: patch.projectName });
    return { ok: true, cwd, project: patch.projectName };
  }
  let before;
  if (type === "session-rename") { before = pick(meta, ["title", "manualTitle", "autoTitle", "masterTitle"]); renameSession(sessionId, command.title); }
  else if (type === "session-pin") { before = pick(meta, ["pinned"]); upsertSessionMeta(sessionId, { pinned: command.value === true }); }
  else if (type === "session-archive") { before = pick(meta, ["archived"]); upsertSessionMeta(sessionId, { archived: command.value === true }); }
  else if (type === "session-delete") {
    if (meta.external && Object.values(readSessionsIndex().sessions || {}).some((s) => s.sessionId !== sessionId && s.masterSessionId === sessionId)) return { ok: false, error: "请先删除该来源下的子会话记录" };
    if (hasPendingWorktree(meta) || isTurnActive(readLiveState(sessionId), meta).active || Object.values(readSessionsIndex().sessions || {}).some((s) => s.sessionId !== sessionId && (s.masterSessionId === sessionId || s.parentSessionId === sessionId) && isTurnActive(readLiveState(s.sessionId), s).active)) return { ok: false, error: "请先结束运行中的会话与子会话，并处理工作树" };
    if (!meta.external && !await shutdownSessionHost(sessionId)) return { ok: false, error: "请先结束终端接管，再删除会话记录" };
    before = pick(meta, ["deletedUntil", "deleteCommandId"]);
    scheduleDelete(upsertSessionMeta(sessionId, { deletedUntil: Date.now() + SESSION_UNDO_MS, deleteCommandId: clientMessageId }));
  } else return { ok: false, error: "未知会话操作" };
  return { ok: true, undo: { id: clientMessageId, sessionId, expiresAtMs: Date.now() + SESSION_UNDO_MS, before } };
}
