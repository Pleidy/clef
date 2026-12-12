/** Dispatch lineage and the cross-process, per-tree session budget. */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { STATE_DIR, atomicWriteJson, readJsonSafe, withDirLock } from "./store-base.mjs";

export const DISPATCH_DEFAULTS = { allowNested: true, budget: 16, maxDepth: 3 };
export const treePath = (rootId) => join(STATE_DIR, "trees", `${encodeURIComponent(rootId)}.json`);

export function normalizeTaskPrompt(prompt) {
  let text = String(prompt || "").normalize("NFKC").trim();
  while (/^\[(执行规范|行为约束|分析约束|只读约束)\]/.test(text)) {
    const end = text.indexOf("\n\n");
    if (end < 0) break;
    text = text.slice(end + 2).trim();
  }
  return text.replace(/\s+/gu, "");
}
export const hashTaskPrompt = (prompt) => createHash("sha256").update(normalizeTaskPrompt(prompt)).digest("hex");

export const isDispatchMaster = (session) => Boolean(session && (session.sessionRole === "master" || session.masterSessionId === session.sessionId));
// External groups can contain several independent Worker subtrees.
export const dispatchRootId = (session) => session?.dispatchRootSessionId || session?.rootSessionId;

export function migrateLineage(session, sessions = {}) {
  const promptHash = session.promptHash || (session.prompt ? hashTaskPrompt(session.prompt) : null);
  if (isDispatchMaster(session)) return { ...session, rootSessionId: session.sessionId, parentSessionId: null, depth: 0, promptHash };
  if (session.dispatchRootSessionId) return { ...session, promptHash };
  // Pre-P1e records are independent top-level Workers. Rebase existing P1e
  // descendants through their explicit parents, including old depth-0 Workers.
  let root = session, depth = 1;
  const seen = new Set([session.sessionId]);
  while (!(root.rootSessionId === root.sessionId && root.depth === 1)) {
    const parent = sessions[root.parentSessionId];
    if (!parent) {
      const originalRoot = sessions[session.rootSessionId];
      // A depth-0 legacy Worker still needs the migration below.
      if (originalRoot?.depth === 1 && !isDispatchMaster(originalRoot)) return { ...session, promptHash };
      break;
    }
    if (isDispatchMaster(parent)) break;
    if (seen.has(parent.sessionId)) throw new Error("派发祖先链存在环路");
    seen.add(parent.sessionId); root = parent; depth++;
  }
  return { ...session, rootSessionId: root.sessionId,
    parentSessionId: (session.parentSessionId ?? session.masterSessionId) || null, depth, promptHash };
}

export function ancestorChain(sessionId, sessions) {
  const result = [], seen = new Set();
  let node = sessions[sessionId];
  while (node) {
    if (seen.has(node.sessionId)) throw new Error("派发祖先链存在环路");
    seen.add(node.sessionId); result.push(node);
    node = node.parentSessionId ? sessions[node.parentSessionId] : null;
  }
  return result;
}
export function isDescendant(sessionId, ancestorId, sessions) {
  return sessionId !== ancestorId && ancestorChain(sessionId, sessions).slice(1).some((node) => node.sessionId === ancestorId);
}
export function descendantIds(sessionId, sessions) {
  return Object.keys(sessions).filter((id) => isDescendant(id, sessionId, sessions));
}
export function validateDispatch({ parent, sessions, prompt, used, limit, maxDepth, allowNested = true }) {
  if (parent && !allowNested && parent.sessionRole !== "master" && !parent.virtual) return { ok: false, reason: "disabled", message: "子会话继续派发已关闭，请直接完成当前任务。" };
  if ((parent?.depth ?? -1) + 1 > maxDepth) return { ok: false, reason: "depth", message: `已达到最大派发深度 ${maxDepth}，请直接完成当前任务。` };
  const promptHash = hashTaskPrompt(prompt);
  if (parent && ancestorChain(parent.sessionId, sessions).some((node) => node.promptHash && node.promptHash === promptHash)) return { ok: false, reason: "duplicate", message: "这是你收到的原任务，请直接执行，或者拆成不同的子任务。" };
  if (used >= limit) return { ok: true, exhausted: true, message: `本次协作的派发额度已用完（${used}/${limit}），请直接在当前会话里完成剩余工作。` };
  return { ok: true, promptHash };
}

export function readDispatchTree(rootId) { return readJsonSafe(treePath(rootId), null); }
export function withDispatchTree(rootId, sessions, config, fn) {
  return withDirLock(treePath(rootId), () => {
    let tree = readDispatchTree(rootId);
    if (tree?.schemaVersion !== 2) {
      const records = Object.values(sessions).map((s) => migrateLineage(s, sessions)).filter((s) => !isDispatchMaster(s) && dispatchRootId(s) === rootId);
      const masterId = records.find((s) => s.sessionId === rootId)?.masterSessionId;
      const legacy = masterId && masterId !== rootId ? readDispatchTree(masterId) : null;
      const members = Object.fromEntries(records.map((s) => {
        const previous = tree?.members?.[s.sessionId] || legacy?.members?.[s.sessionId];
        const lineage = { rootSessionId: s.rootSessionId, dispatchRootSessionId: s.dispatchRootSessionId, parentSessionId: s.parentSessionId, depth: s.depth, promptHash: s.promptHash };
        return [s.sessionId, { ...previous, ...lineage, sessionId: s.sessionId, sessionRole: s.sessionRole, turnId: s.activeTurnId, waiting: previous?.waiting || false,
          ...(previous?.job ? { job: { ...previous.job, ...lineage } } : {}) }];
      }));
      if (!members[rootId]) members[rootId] = { sessionId: rootId, rootSessionId: rootId, parentSessionId: null, depth: 1, promptHash: null, virtual: true };
      tree = { schemaVersion: 2, rootSessionId: rootId, limit: tree?.limit ?? config.budget, maxDepth: tree?.maxDepth ?? config.maxDepth, maxParallel: 3,
        used: Object.values(members).filter((m) => m.depth >= 2).length, members };
    }
    const result = fn(tree);
    atomicWriteJson(treePath(rootId), tree, { mode: 0o600 });
    return result;
  });
}
export function addDispatchBudget(rootId, amount = 8) {
  return withDirLock(treePath(rootId), () => {
    const tree = readDispatchTree(rootId);
    if (!tree) return { ok: false, error: "找不到派发树" };
    tree.limit += amount;
    atomicWriteJson(treePath(rootId), tree, { mode: 0o600 });
    return { ok: true, rootSessionId: rootId, used: tree.used, limit: tree.limit };
  });
}
