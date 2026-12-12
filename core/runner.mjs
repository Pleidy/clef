import { collectTurnImages } from "./session-content.mjs";
import { normalizeSessionPermissions } from "./permissions.mjs";
import { approveDelegation } from "./delegation-permissions.mjs";
import { clefConversationRules } from "./delegation-rules.mjs";
import { promptWithAttachments } from "./text-attachments.mjs";
import { storeSessionAttachments } from "./attachments.mjs";
/**
 * Core orchestration API shared by mcp/server.mjs and cli.mjs:
 *  - startWorkerSession (detached worker-exec.mjs + Codex lock check + serial lock + counter)
 *  - startBatch & launchNextBatchTasks (worktree isolation + queue)
 *  - interruptSession (verified worker signal + deferred fallback)
 *  - ensureMonitorRunning (on-demand single-instance HTTP monitor)
 */

import { execGit } from "./git.mjs";
import { startDirectSession, interruptDirectSession } from "./direct-api.mjs";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, openSync, closeSync, writeFileSync, realpathSync, statSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveProfileOptions, normalizeModelTier, supportsFastMode } from "./model-profiles.mjs";
export { normalizeModelTier } from "./model-profiles.mjs";
import { readSessionCommands, claimSessionCommand, eventsPath, readSettings } from "./store.mjs";
import { resolveProviderSelection } from "./provider-selection.mjs";
import { isUpdateLocked } from "./updater.mjs";
import { isWorkerExecPid } from "./process-tree.mjs";
import { withEnvProxy, withoutClaudeSessionEnv } from "./shell.mjs";
import { resolveMasterIdentity } from "./master-identity.mjs";
import { listRuns, registerRunTurn } from "./runs.mjs";
import { monitorIdentity, stopMonitorListener } from "./monitor-runtime.mjs";
import { cliAuth } from "./cli-auth.mjs";
import { hostControl, isHostPid, hasResidentLease, persistentEnabled, persistentTransport, readLease, spawnSessionHost } from "./session-runtime.mjs";
import { unavailableReason, installationHelp } from "./cli-install.mjs";
import { makeWorktree, mergeWorktree, discardWorktree, worktreePreflight } from "./worktrees.mjs";
export { makeWorktree } from "./worktrees.mjs";
import { canQueueSession, enqueueMessage, readQueuedMessages, removeQueuedMessage, updateQueue } from "./store.mjs";
import { getDescriptor, driversForProtocol, normalizeProvider, visibleProviderIds } from "../adapters/index.mjs";
import {
  atomicWriteJson, batchPath, counterKey, ensureDirs, findSessionByNativeId, formatSessionTitle, formatWorkerTitle, getSessionMeta, isPidAlive, isWorkerAlive, isTurnActive, markQuestionDelivered, isPlatformMaster, sessionProject, workspaceLedgerPath, livePath, logPath, readJsonSafe, readLiveState, readSessionsIndex, reserveTitleNumber, trackMasterAssociation, upsertSessionMeta, userDecisionNotice, withDirLock, JOBS_DIR, writeLiveState, appendEvent, parseBridgeEventsIncremental
} from "./store.mjs";

import { descendantIds, dispatchRootId, hashTaskPrompt, isDescendant, isDispatchMaster, readDispatchTree, validateDispatch, withDispatchTree } from "./dispatch-tree.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const WORKER_EXEC_SCRIPT = join(__dirname, "worker-exec.mjs");
export const WAIT_SCRIPT = join(__dirname, "wait.mjs");
export const MONITOR_SCRIPT = join(__dirname, "..", "monitor", "server.mjs");
export const MONITOR_PORT = Number(process.env.AGENT_BRIDGE_PORT || 43917);
export const MONITOR_URL = `http://127.0.0.1:${MONITOR_PORT}`;

const WORKER_PREAMBLE_SHARED_RULES = [
  "2. 常规代码读写、构建与测试在工作目录内自主完成。",
  "3. 严禁自主执行不可逆高危操作（删除重要文件/目录、rm -rf、git reset --hard、git push --force、删库/清表、修改全局凭据）。",
  "4. 若任务确需上述高危操作，或遇到无法自行决定的分歧，请立即停止该步，并在回复末尾输出：",
  '<agent_bridge_question risk="normal|high">{"question":"具体问题","options":["选项1","选项2"],"impact":"影响说明"}</agent_bridge_question>',
  "   （一般技术细节填 normal；涉及删除重要文件、不可逆操作或业务方向分歧必须填 high。）",
];

const WORKER_PREAMBLE = [
  "[执行规范]",
  "1. 你当前以受控子执行器身份完成主会话委派的任务。",
  ...WORKER_PREAMBLE_SHARED_RULES,
].join("\n");

export function buildEffectivePrompt(prompt, { isNew, readOnly, role = "worker", taskIntent = "write", guardrailsText = "", provider, clefInstructions = "" }) {
  const parts = [];
  if (isNew && !["codex", "claude"].includes(provider) && clefInstructions) parts.push(clefInstructions);
  if (isNew && role !== "master") parts.push(WORKER_PREAMBLE);
  if (isNew && role !== "master" && guardrailsText?.trim()) parts.push(`[行为约束]\n${guardrailsText.trim()}`);
  if (role !== "master" && taskIntent === "analysis" && !readOnly) parts.push("[分析约束] 本轮为调研/方案/审查任务，请勿修改或删除仓库业务代码。");
  if (readOnly) parts.push("[只读约束] 本轮为只读分析/审查模式，禁止修改或删除任何文件。");
  parts.push(String(prompt || ""));
  return parts.join("\n\n");
}

export async function ensureMonitorRunning({ restart = false } = {}) {
  if (!existsSync(MONITOR_SCRIPT)) return false;
  const expected = monitorIdentity();
  try {
    const res = await fetch(`${MONITOR_URL}/api/health`, { signal: AbortSignal.timeout(800) });
    if (res.ok) {
      const health = await res.json();
      if (!restart && health.version === expected.version && health.fingerprint === expected.fingerprint) return true;
      restart = true;
    }
  } catch {}
  if (restart) await stopMonitorListener(MONITOR_PORT);

  try {
    ensureDirs();
    const outFd = openSync(logPath("_monitor"), "a");
    const child = spawn(process.execPath, [MONITOR_SCRIPT], {
      detached: true,
      stdio: ["ignore", outFd, outFd],
      env: withEnvProxy({ ...process.env, AGENT_BRIDGE_PORT: String(MONITOR_PORT) }),
    });
    child.unref();
    try { closeSync(outFd); } catch {}
    return true;
  } catch {
    return false;
  }
}

export function buildWaitCommand({ sessionId, turnId, batchId, sinceMs }) {
  if (batchId) {
    return `"${process.execPath}" "${WAIT_SCRIPT}" --batch ${batchId}`;
  }
  return `"${process.execPath}" "${WAIT_SCRIPT}" --since ${sinceMs || Date.now()} ${sessionId}${turnId ? `:${turnId}` : ""}`;
}

function isGitRepo(cwd) {
  try {
    execGit(["-C", cwd, "rev-parse", "--show-toplevel"], { stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

export function spawnDetachedWorker(job) {
  ensureDirs();
  if (job.residentTransport) return spawnSessionHost(job);
  const jobFile = join(JOBS_DIR, `agent-bridge-job-${job.sessionId}-${Date.now()}.json`);
  writeFileSync(jobFile, JSON.stringify(job), { encoding: "utf8", mode: 0o600, flag: "wx" });
  const fd = openSync(logPath(job.sessionId), "a");
  const env = withoutClaudeSessionEnv(withEnvProxy());
  // An exec fallback owns its turn independently of the released host lease.
  delete env.CLEF_SESSION_HOST; delete env.CLEF_HOST_GENERATION;
  const child = spawn(process.execPath, [WORKER_EXEC_SCRIPT, jobFile], {
    detached: true,
    stdio: ["ignore", fd, fd],
    env,
  });
  child.unref();
  try { closeSync(fd); } catch {}
  return child.pid;
}

/** The only place that resolves CLI/profile defaults. Empty strings are explicit. */
export function resolveSessionOptions(input, { settings = readSettings(), existing = null, live = null, allowDisabled = Boolean(existing) } = {}) {
  const { customProviderId, custom, provider } = resolveProviderSelection(input, { settings, existing, allowDisabled });
  if (custom?.runMode === "direct" && (!existing || existing.runMode === "direct")) throw new Error("直接 API 仅支持 Clef 中的纯对话，不能通过 MCP/CLI 派发");
  const enabled = visibleProviderIds(settings);
  if (!provider) throw new Error("没有可用的执行端，请在 Clef 设置 → 执行端中开启");
  if (!allowDisabled && !enabled.includes(provider)) throw new Error(`${getDescriptor(provider).label} 尚未启用，请在 Clef 设置 → 执行端中开启`);
  if (existing?.provider && provider !== existing.provider) throw new Error("续接或分叉不能切换 CLI 执行端，请新建会话");
  if (custom) {
    const drivers = driversForProtocol(custom.protocol);
    if (!drivers.length) throw new Error("该服务商协议暂无兼容执行端");
    if (!drivers.includes(provider)) throw new Error("无效的执行端或自定义服务商协议不匹配");
  }
  const config = custom || settings.providers[provider];
  const sameProfile = existing && provider === existing.provider && customProviderId === (existing.customProviderId || "");
  const options = resolveProfileOptions(input, config, { existing: sameProfile ? { ...existing, permissionMode: existing.sessionPermissionMode || existing.permissionMode } : null, live, customProviders: settings.customProviders });
  // A proxy has no CLI model default: a catalog-only configuration uses its first model.
  if (custom && !sameProfile && input.model === undefined && !options.model) options.model = custom.models?.[0]?.id || "";
  if (typeof options.model !== "string" || (options.model && !/^[A-Za-z0-9._:/+@\[\]-]{1,160}$/.test(options.model))) throw new Error("模型名称格式无效");
  if (typeof options.effort !== "string" || (options.effort && !/^[a-z]{1,16}$/.test(options.effort))) throw new Error("思考强度格式无效");
  if (input.fast !== undefined && typeof input.fast !== "boolean") throw new Error("fast 必须是布尔值");
  if (custom?.protocol === "openai-responses" && !options.model) throw new Error("OpenAI Responses 自定义服务商必须明确指定模型");
  const requestedRole = input.role ?? existing?.sessionRole ?? live?.sessionRole ?? "worker";
  return { permissionVersion: 3, permissionExplicit: input.permissionMode !== undefined || input.permission_mode !== undefined, provider, customProviderId, customProviderName: custom?.name || "", ...options, fast: !customProviderId && supportsFastMode(provider) && options.fast === true,
    readOnly: input.readOnly ?? (existing?.permissionVersion === 3 && existing?.readOnly) ?? false, role: requestedRole === "master" ? "master" : "worker",
    guardrailsText: options.guardrails?.enabled !== false ? options.guardrails?.text || "" : "",
    allowMasterOrchestration: settings.providers[provider].allowMasterOrchestration !== false };
}

const worktreeRoots = new Map();
export function resolveWorktreeRoot(cwd) {
  const directory = realpathSync(cwd);
  let boundary = directory, signature;
  // A warm delivery needs no synchronous Git subprocess. Recheck the nearest
  // .git boundary/config so git init, nested repositories and relocation invalidate it.
  if (!process.env.GIT_DIR && !process.env.GIT_WORK_TREE) try {
    while (!existsSync(join(boundary, ".git")) && dirname(boundary) !== boundary) boundary = dirname(boundary);
    const marker = join(boundary, ".git"), entry = statSync(marker, { throwIfNoEntry: false });
    const gitDir = entry?.isFile() ? resolve(boundary, readFileSync(marker, "utf8").replace(/^gitdir:\s*/, "").trim()) : marker;
    const config = entry ? statSync(join(gitDir, "config"), { throwIfNoEntry: false }) : null;
    signature = JSON.stringify([boundary, entry?.ino, entry?.isFile() ? entry.mtimeMs : null, config?.ino, config?.mtimeMs, config?.size]);
    if (worktreeRoots.get(directory)?.signature === signature) return worktreeRoots.get(directory).root;
  } catch { /* Keep the existing Git/fallback behavior when metadata is unreadable. */ }
  let root;
  try {
    root = realpathSync(execGit(["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", directory, "rev-parse", "--show-toplevel"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim());
  } catch { root = directory; }
  if (signature !== undefined) worktreeRoots.set(directory, { signature, root });
  return root;
}

export { isTurnActive } from "./store.mjs";

const readLedger = (root) => readJsonSafe(workspaceLedgerPath(root), { worktreeRoot: root, active: [], queue: [] });
const saveLedger = (ledger) => atomicWriteJson(workspaceLedgerPath(ledger.worktreeRoot), ledger, { mode: 0o600 });

/** Called only inside the workspace lock; never runs git or asynchronous work. */
export function reconcileLedger(ledger) {
  ledger.active = (ledger.active || []).filter((item) => {
    const meta = getSessionMeta(item.sessionId), live = readLiveState(item.sessionId);
    if (meta) item.rootSessionId = dispatchRootId(meta);
    return meta && !isPlatformMaster(meta) && live?.turnId === item.turnId &&
      (live.status === "waiting_input" || (["starting", "running", "interrupting"].includes(live.status) && isTurnActive(live, meta).active));
  });
  ledger.queue = (ledger.queue || []).filter((item) => {
    const live = readLiveState(item.sessionId);
    const meta = getSessionMeta(item.sessionId);
    if (meta && item.jobOptions) Object.assign(item.jobOptions, { rootSessionId: meta.rootSessionId, dispatchRootSessionId: meta.dispatchRootSessionId, parentSessionId: meta.parentSessionId, depth: meta.depth, promptHash: meta.promptHash });
    return meta && live?.status === "queued" && live.turnId === item.turnId;
  });
  return ledger;
}

function failReservedJob(job, error) {
  const message = String(error?.message || error);
  withDirLock(livePath(job.sessionId), () => {
    const live = readLiveState(job.sessionId);
    if (live?.turnId !== job.turnId) return;
    writeLiveState(job.sessionId, { ...live, status: "failed", dispatchAllowed: false, error: message, completedAtMs: Date.now() }, { locked: true });
    upsertSessionMeta(job.sessionId, { status: "failed", error: message }, { expectedTurnId: job.turnId });
    appendEvent(job.sessionId, { type: "turn_complete", turnId: job.turnId, status: "failed", error: message });
  });
  if (job.batchId) withDirLock(batchPath(job.batchId), () => {
    const batch = readJsonSafe(batchPath(job.batchId), null), task = batch?.tasks?.[job.taskIndex];
    if (task) { Object.assign(task, { state: "failed", error: message }); atomicWriteJson(batchPath(job.batchId), batch); }
  });
}

function launchReservedJob(job, { locked = false, timing } = {}) {
  const launch = () => {
    const live = readLiveState(job.sessionId);
    if (live?.turnId !== job.turnId || live.status !== "starting") throw new Error("预留轮次已取消或已改变");
    const atMs = Date.now(), pid = spawnDetachedWorker(job);
    if (timing) timing.publishMs = Date.now() - atMs;
    writeLiveState(job.sessionId, { ...live, pid, pgid: pid }, { locked: true });
    return pid;
  };
  return locked ? launch() : withDirLock(livePath(job.sessionId), launch);
}

export async function drainWorkspaceQueue(worktreeRoot) {
  if (!worktreeRoot) return;
  let roots = [], queued = [];
  withDirLock(workspaceLedgerPath(worktreeRoot), () => {
    const ledger = reconcileLedger(readLedger(worktreeRoot)); saveLedger(ledger);
    queued = ledger.queue.slice();
    roots = [...new Set(ledger.queue.map((item) => dispatchRootId(getSessionMeta(item.sessionId))).filter(Boolean))];
  });
  for (const item of queued) {
    const meta = getSessionMeta(item.sessionId);
    if (!meta || !item.jobOptions) continue;
    withDispatchTree(dispatchRootId(meta), readSessionsIndex().sessions, dispatchConfig(), (tree) => {
      const member = tree.members[meta.sessionId];
      if (member && !member.job) member.job = { ...item.jobOptions, needsWriteLock: true, conflictPolicy: item.jobOptions.conflictPolicy || "queue" };
    });
  }
  for (const root of roots) await drainDispatchTree(root);
}

export async function inspectWorkspaceBlockers(worktreeRoot) {
  if (!worktreeRoot) return [];
  await drainWorkspaceQueue(worktreeRoot);
  return readLedger(worktreeRoot).active.map((item) => {
    const live = readLiveState(item.sessionId), meta = getSessionMeta(item.sessionId);
    return { sessionId: item.sessionId, status: live?.status || meta?.status, questionInfo: live?.questionInfo || meta?.questionInfo || null };
  });
}

function laterQuestionSibling(meta, live, siblings) {
  const completedAtMs = live?.completedAtMs || meta.completedAtMs || live?.questionInfo?.deliveredAtMs;
  return completedAtMs && siblings.some((sibling) => sibling.sessionId !== meta.sessionId && !isPlatformMaster(sibling) &&
    sibling.masterSessionId === meta.masterSessionId && (sibling.parentSessionId || sibling.masterSessionId) === (meta.parentSessionId || meta.masterSessionId) &&
    !(meta.batchId && sibling.batchId === meta.batchId) && sibling.createdAtMs > completedAtMs);
}

export function userDecisionResult(meta, live, decision = "") {
  if (!meta?.userDecision || live?.turnId !== meta.userDecisionResumeTurnId || live?.status === "waiting_input") return null;
  const same = [meta.userDecision.choice, meta.userDecision.text].includes(String(decision).trim());
  return { ok: true, sessionId: meta.sessionId, turnId: live.turnId, noOp: true, userDecision: meta.userDecision,
    decisionMatches: same, notice: userDecisionNotice(meta),
    message: same ? "主会话决定与用户选择相同，无需再次续接或结案。" : "以用户选择为准，未按主会话决定再次续接或结案；请主会话按用户选择继续。" };
}

/** Repair old normal-risk questions when a later sibling proves the master continued. */
export async function supersedeWaitingSessions(masterSessionId = "", newSibling = null) {
  const sessions = Object.values(readSessionsIndex().sessions || {});
  const siblings = newSibling ? [newSibling] : sessions;
  for (const meta of sessions) {
    if (!meta.masterSessionId || (masterSessionId && meta.masterSessionId !== masterSessionId) || isPlatformMaster(meta)) continue;
    const live = readLiveState(meta.sessionId);
    if (live?.status === "waiting_input" && live.questionInfo?.riskLevel === "normal" && laterQuestionSibling(meta, live, siblings)) {
      await resolveWaitingSession(meta.sessionId, { reason: "superseded", newSibling });
    }
  }
}

export async function resolveWaitingSession(sessionId, { reason = "manual", masterSessionId = "", decision = "", note = "", newSibling = null } = {}) {
  const meta = getSessionMeta(sessionId) || findSessionByNativeId(sessionId);
  if (!meta || meta.external || meta.readonlyNative) return { ok: false, error: "会话不存在或不可续接" };
  if (reason === "master" && (!masterSessionId || isPlatformMaster(meta) || (meta.parentSessionId || meta.masterSessionId) !== masterSessionId)) {
    return { ok: false, error: "只能结案自己主会话下的子会话。" };
  }
  const sid = meta.sessionId;
  let turnId, resolved = false, userResult;
  withDirLock(livePath(sid), () => {
    const live = readLiveState(sid);
    if (reason === "master") {
      userResult = userDecisionResult(getSessionMeta(sid), live, decision);
      if (userResult) return;
    }
    if (live?.status !== "waiting_input") return;
    // Recheck under the live lock so a concurrent high-risk question is never superseded.
    if (reason === "superseded" && (live.questionInfo?.riskLevel !== "normal" ||
      !laterQuestionSibling(meta, live, newSibling ? [newSibling] : Object.values(readSessionsIndex().sessions || {})))) return;
    turnId = live.turnId;
    const patch = { status: "completed", questionInfo: null, resolvedReason: reason, completedAtMs: Date.now(),
      ...(reason === "master" ? { masterDecision: { questionTurnId: turnId, decision, note, atMs: Date.now() } } : {}),
      currentStep: { kind: "done", label: reason === "superseded" ? "已完成（主会话已继续）" : "已处理" } };
    writeLiveState(sid, { ...live, ...patch }, { locked: true });
    upsertSessionMeta(sid, patch, { expectedTurnId: turnId });
    appendEvent(sid, { type: "turn_complete", turnId, status: "completed", questionInfo: null, resolved: true, resolvedReason: reason, masterDecision: patch.masterDecision });
    resolved = true;
  });
  if (userResult) return userResult;
  if (!resolved) return { ok: false, error: "会话当前不满足待确认结案条件", notice: userDecisionNotice(getSessionMeta(sid)) };
  if (meta.batchId) withDirLock(batchPath(meta.batchId), () => {
    const batch = readJsonSafe(batchPath(meta.batchId), null);
    const task = batch?.tasks?.find((item) => item.sessionId === sid && (!item.turnId || item.turnId === turnId));
    if (task) { task.state = "done"; atomicWriteJson(batchPath(meta.batchId), batch); }
  });
  // Workspace draining acquires ledger -> live locks, so it must run after releasing liveLock.
  if (meta.worktreeRoot) await drainWorkspaceQueue(meta.worktreeRoot);
  return { ok: true, sessionId: sid, turnId, resolved: true, reason, notice: userDecisionNotice(getSessionMeta(sid)) };
}

function dispatchConfig() { return readSettings().dispatch; }

export function checkDispatchActor(actor) {
  const meta = actor?.sessionId ? getSessionMeta(actor.sessionId) : null;
  if (isDispatchMaster(meta) && !meta.external) return { ok: true, meta };
  const live = meta ? readLiveState(meta.sessionId) : null;
  if (!meta || !actor.turnId || live?.turnId !== actor.turnId || live.status !== "running" || meta.dispatchAllowed === false || (actor.rootSessionId && ![meta.rootSessionId, dispatchRootId(meta)].includes(actor.rootSessionId))) {
    return { ok: false, error: "当前会话轮次已结束或不可派发，请直接完成当前任务。" };
  }
  return { ok: true, meta };
}
export function checkDispatchTarget(actor, targetId) {
  const caller = getSessionMeta(actor?.sessionId);
  if (isDispatchMaster(caller) || !actor?.sessionId) return null;
  const target = getSessionMeta(targetId) || findSessionByNativeId(targetId);
  return caller && target && target.rootSessionId === caller.rootSessionId && isDescendant(target.sessionId, caller.sessionId, readSessionsIndex().sessions) ? null : "只能向自己的后代发送消息或中断，不能操作祖先或其他分支。";
}

function reserveDispatchSession({ sessionId, turnId, prompt, role, existing, isNew, masterSessionId, externalRootId, actor, maxParallel }) {
  const config = dispatchConfig();
  const identity = actor ? checkDispatchActor(actor) : null;
  if (identity && !identity.ok) return identity;
  const parentMeta = identity?.meta;
  const nested = Boolean(parentMeta && !isDispatchMaster(parentMeta));
  const prepared = isNew ? getSessionMeta(sessionId) : null;
  const previous = isNew ? prepared : existing;
  if (role === "master" || (!isNew && isDispatchMaster(existing))) return { ok: true, rootSessionId: sessionId, parentSessionId: null, depth: 0, promptHash: hashTaskPrompt(prompt) };
  const rootId = dispatchRootId(previous) || (nested ? dispatchRootId(parentMeta) : sessionId);
  const rootSessionId = (previous?.masterSessionId && previous.rootSessionId) || (nested ? parentMeta.rootSessionId : externalRootId || rootId);
  const dispatchRootSessionId = rootSessionId === rootId ? undefined : rootId;
  const parentId = previous?.parentSessionId || parentMeta?.sessionId || masterSessionId || null;
  return withDispatchTree(rootId, readSessionsIndex().sessions, config, (tree) => {
    if (nested && maxParallel !== undefined) tree.maxParallel = Math.min(Math.max(Number(maxParallel) || 3, 1), 6);
    const old = tree.members[sessionId];
    if (prepared && old?.turnId === turnId && !old.virtual) return { ok: true, rootSessionId, dispatchRootSessionId, parentSessionId: old.parentSessionId, depth: old.depth, promptHash: old.promptHash };
    // Check again while holding the budget lock: a completed parent cannot race a reservation.
    if (actor) { const current = checkDispatchActor(actor); if (!current.ok) return current; }
    if (isNew && nested) tree.members[parentMeta.sessionId] = { ...tree.members[parentMeta.sessionId], ...parentMeta };
    const parent = parentId ? tree.members[parentId] : null;
    const validation = isNew && nested ? validateDispatch({ parent, sessions: tree.members, prompt, used: tree.used, limit: tree.limit, maxDepth: tree.maxDepth, allowNested: config.allowNested }) : { ok: true, promptHash: hashTaskPrompt(prompt) };
    if (!validation.ok || validation.exhausted) return { ...validation, error: validation.message, rootSessionId: rootId };
    const lineage = { rootSessionId, dispatchRootSessionId, parentSessionId: parentId, depth: previous?.depth ?? (nested ? parentMeta.depth + 1 : 1), promptHash: validation.promptHash };
    if (isNew && nested) tree.used++;
    tree.members[sessionId] = { ...old, ...lineage, sessionId, turnId, sessionRole: role, waiting: false, canceled: false, virtual: false };
    return { ok: true, ...lineage };
  });
}

const memberActive = (member) => {
  const live = readLiveState(member.sessionId);
  return member.depth >= 2 && !member.waiting && !member.canceled && (!member.turnId || live?.turnId === member.turnId) &&
    ["starting", "running", "interrupting"].includes(live?.status) && isTurnActive(live, getSessionMeta(member.sessionId)).active;
};
const treeSlots = (tree, exceptId = "") => Object.values(tree.members).filter((member) => member.sessionId !== exceptId && memberActive(member)).length;

/** Admit queued jobs under tree -> workspace -> live lock order. */
export async function drainDispatchTree(rootId) {
  if (!rootId) return;
  const sessions = readSessionsIndex().sessions, record = sessions[rootId], previous = readDispatchTree(rootId);
  if (!record || isDispatchMaster(record)) {
    // Old master-root ledgers are only migration sources. Drain their separate
    // Worker roots without imposing a shared budget or concurrency limit.
    if (previous && previous.schemaVersion !== 2) {
      for (const s of Object.values(sessions).filter((s) => s.depth === 1 && s.masterSessionId === rootId)) {
        withDispatchTree(s.sessionId, sessions, dispatchConfig(), () => {});
        await drainDispatchTree(s.sessionId);
      }
    }
    return;
  }
  if (!previous) withDispatchTree(rootId, sessions, dispatchConfig(), () => {});
  for (;;) {
    let selected;
    withDispatchTree(rootId, readSessionsIndex().sessions, dispatchConfig(), (tree) => {
      for (const member of Object.values(tree.members)) {
        const job = member.job, live = readLiveState(member.sessionId);
        if (!job || member.canceled || live?.status !== "queued" || live.turnId !== job.turnId || live.queueInfo?.reason === "batch") continue;
        if (member.depth >= 2 && treeSlots(tree) >= tree.maxParallel) continue;
        const claim = (ledger) => {
          if (ledger) {
            reconcileLedger(ledger);
            const foreign = ledger.active.filter((item) => item.rootSessionId !== rootId);
            const head = ledger.queue[0];
            if (job.conflictPolicy !== "shared" && (foreign.length || (!ledger.active.length && head && (dispatchRootId(head.jobOptions) || dispatchRootId(getSessionMeta(head.sessionId))) !== rootId))) return;
          }
          withDirLock(livePath(job.sessionId), () => {
            const current = readLiveState(job.sessionId);
            if (current?.status !== "queued" || current.turnId !== job.turnId) return;
            writeLiveState(job.sessionId, { ...current, status: "starting", pid: null, queueInfo: null, currentStep: { kind: "thinking", label: "启动预检中" } }, { locked: true });
            upsertSessionMeta(job.sessionId, { status: "starting", queueInfo: null }, { expectedTurnId: job.turnId });
            if (ledger) {
              ledger.queue = ledger.queue.filter((item) => item.sessionId !== job.sessionId);
              ledger.active.push({ sessionId: job.sessionId, rootSessionId: rootId, turnId: job.turnId, updatedAtMs: Date.now() });
            }
            selected = job;
          });
        };
        if (job.needsWriteLock) withDirLock(workspaceLedgerPath(job.worktreeRoot), () => { const ledger = readLedger(job.worktreeRoot); claim(ledger); saveLedger(ledger); });
        else claim(null);
        if (selected) break;
      }
    });
    if (!selected) return;
    try { launchReservedJob(selected); }
    catch (error) {
      failReservedJob(selected, error);
      if (selected.worktreeRoot) void drainWorkspaceQueue(selected.worktreeRoot).catch(() => {});
    }
  }
}

export async function setDispatchWaiting(actor, waiting) {
  const meta = getSessionMeta(actor?.sessionId);
  if (!meta || meta.depth < 2 || isDispatchMaster(meta)) return;
  for (;;) {
    let changed = false;
    withDispatchTree(dispatchRootId(meta), readSessionsIndex().sessions, dispatchConfig(), (tree) => {
      const member = tree.members[meta.sessionId];
      if (!member || (actor.turnId && member.turnId !== actor.turnId)) { changed = true; return; }
      const live = readLiveState(meta.sessionId);
      if (waiting || member.waiting > 1 || live?.turnId !== actor.turnId || live?.status !== "running" || treeSlots(tree, meta.sessionId) < tree.maxParallel) {
        member.waiting = Math.max(0, Number(member.waiting || 0) + (waiting ? 1 : -1)); changed = true;
      }
    });
    if (changed) { await drainDispatchTree(dispatchRootId(meta)); return; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export function deriveRunId(runId, existing, caller, masterSessionId, runTitle, fallback = "") {
  return runId || existing?.runId || caller?.runId || (runTitle ? `t-${createHash("sha1").update(`${masterSessionId}\0${runTitle}`).digest("hex").slice(0, 10)}` : "") || (masterSessionId ? fallback : "");
}

export async function startWorkerSession({
  provider: rawProvider = "", sessionId: inputSessionId = "", prompt, cwd = "", title = "", project = "", noProject,
  readOnly, sandbox = "", permissionMode, modelTier, modelProfile, taskMode, customProviderId, model, effort, fast, allowMcp = [], role, sessionOptions,
  fork = false, waitLockSec = 0, masterCaller = process.env.AGENT_BRIDGE_CALLER || "cli",
  masterSessionId = "", masterTitle = "", masterCwd = "", externalMaster = null, batchId = "", taskIndex = -1,
  isolation = "auto", conflictPolicy = "auto", taskIntent = "write", roleLabel = "", runId = "", runTitle = "", workflowStage = "",
  dispatchFrom = null, reserved = null, worktreeInfo = null, waitForCompletion = false, syncTimeoutSec = 1800, supersedeWaiting = false,
  userChoice = null, masterReply = false, attachments = [], clientMessageId = "", commandType = "send", permissionOverrideOnce = false,
}) {
  const dispatchAtMs = Date.now(), dispatchTiming = {};
  if (isUpdateLocked()) return { ok: false, error: "Clef 正在执行版本更新，请等待更新重启完成后再发起会话。" };
  ensureDirs();
  if ((!prompt || !String(prompt).trim()) && !attachments.length && commandType !== "resume") return { ok: false, error: "缺少 prompt 参数。" };
  if (!["auto", "worktree", "shared"].includes(isolation) || !["auto", "queue", "worktree", "shared"].includes(conflictPolicy) || !["write", "analysis"].includes(taskIntent)) return { ok: false, error: "工作区策略或任务意图无效" };
  const existing = inputSessionId ? getSessionMeta(inputSessionId) || findSessionByNativeId(inputSessionId) : null;
  if (existing?.external) return { ok: false, error: "外部主会话仅记录来源，无法续接" };
  if (existing?.runMode === "direct") return { ok: false, error: "直接 API 仅支持 Clef 中的纯对话，不能通过 MCP/CLI 派发；请在 Clef 新建直接 API 对话。" };
  if (dispatchFrom && existing) { const error = checkDispatchTarget(dispatchFrom, existing.sessionId); if (error) return { ok: false, error }; }
  const isResume = Boolean(inputSessionId && !fork), isFork = Boolean(inputSessionId && fork), isNewSession = !isResume;
  if (existing && isResume && masterReply) {
    const userResult = userDecisionResult(existing, readLiveState(existing.sessionId), prompt);
    if (userResult) return userResult;
  }
  const settings = readSettings();
  let resolved;
  try { resolved = sessionOptions ? normalizeSessionPermissions(sessionOptions) : resolveSessionOptions({ provider: rawProvider, customProviderId, modelTier, modelProfile, taskMode, permissionMode, readOnly, sandbox, model, effort, fast, role }, { settings, existing, allowDisabled: isResume, live: existing ? readLiveState(existing.sessionId) : null }); }
  catch (error) { return { ok: false, error: error.message }; }
  if ((!existing || fork || reserved) && settings.customProviders.find((item) => item.id === resolved.customProviderId)?.runMode === "direct") return { ok: false, error: "直接 API 仅支持 Clef 中的纯对话，不能通过 MCP/CLI 派发；请在 Clef 新建直接 API 对话。" };
  if (sessionOptions?.customProviderId) resolved = { ...resolved, fast: false };
  try { await approveDelegation(resolved, dispatchFrom, title || roleLabel || "子会话"); } catch (error) { return { ok: false, error: error.message }; }
  const { provider, role: effectiveRole, permissionMode: effectivePermission, customProviderId: effectiveCustomProviderId,
    modelTier: effectiveModelTier, readOnly: effectiveReadOnly, model: effectiveModel, effort: effectiveEffort } = resolved;
  const descriptor = getDescriptor(provider);
  if (!descriptor) return { ok: false, error: `找不到适配器：${provider}` };
  if (isFork && !descriptor.capabilities.fork) return { ok: false, error: `${descriptor.label} 不支持 fork，请直接续接或新开会话。` };
  const sessionId = isResume && existing ? existing.sessionId : reserved?.sessionId || randomUUID();
  const turnId = reserved?.turnId || newTurnId();
  const targetNativeId = existing?.resetNative ? "" : existing?.nativeSessionId || (inputSessionId && !existing ? inputSessionId : "");
  if (isResume && existing && isTurnActive(readLiveState(sessionId), existing).active) {
    const live = readLiveState(sessionId);
    if (existing.capabilities?.steering === "inject" && isHostPid(live.pid, sessionId)) {
      const { submitSessionCommand } = await import("./session-commands.mjs");
      const receipt = await submitSessionCommand({ sessionId, type: "send", prompt, attachments, clientMessageId: clientMessageId || randomUUID(), model, effort, permissionMode, fast }, { waitForDispatch: true });
      if (!receipt.ok) return receipt;
      const result = { ...receipt, turnId: live.turnId, provider, pid: live.pid, cwd: existing.cwd, waitCommand: buildWaitCommand({ sessionId, turnId: live.turnId }), monitorUrl: `${MONITOR_URL}/?sessionId=${sessionId}` };
      if (!waitForCompletion) return result;
      const deadline = Date.now() + syncTimeoutSec * 1000;
      while (Date.now() < deadline) {
        const state = readLiveState(sessionId);
        if (state?.turnId === live.turnId && !["starting", "running", "interrupting"].includes(state.status)) return { ...result, ...state, ok: ["completed", "waiting_input"].includes(state.status) };
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return { ...result, ok: false, error: "等待超时，任务仍在后台运行" };
    }
    return { ok: false, error: `会话 ${sessionId} 当前正在运行中或排队，请等待当前轮次结束或先中断后再续接。` };
  }
  const authAtMs = Date.now();
  const hostLease = isResume && existing?.residentTransport && persistentEnabled(settings, effectiveCustomProviderId) ? readLease(sessionId) : null;
  const reuseHost = hasResidentLease(hostLease, existing?.host);
  // An already handshaken, leased process needs no installation/login probe.
  // Cold starts and exec retain the normal probe and compatibility checks.
  const auth = reuseHost ? null : (await cliAuth.inspect({ provider })).auth[provider];
  dispatchTiming.authMs = Date.now() - authAtMs;
  dispatchTiming.reusedHost = Boolean(reuseHost);
  const prepareAtMs = Date.now();
  if (unavailableReason(auth)) return { ok: false, status: auth.status, error: installationHelp(descriptor, auth) };
  const usesApiKey = Boolean(settings.customProviders.find((entry) => entry.id === effectiveCustomProviderId)?.apiKey);
  const obsoleteConfigurationFallback = /^(?:ACP (?:未提供所选思考强度|模型配置不可用|未提供模型选择能力)|pi RPC (?:未提供模型服务商|未确认所选模型))/.test(existing?.nativeDisabledReason || "");
  const residentTransport = persistentEnabled(settings, effectiveCustomProviderId) && !isFork && (!existing?.nativeDisabledReason || obsoleteConfigurationFallback) ? reuseHost ? existing.residentTransport : persistentTransport(provider, auth?.version) : "";
  const authNotice = auth?.status === "unauthenticated" && !usesApiKey
    ? `${auth.summary}。如运行失败，请先完成认证：${descriptor.install?.authCommand || descriptor.loginCommand?.() || ""}` : "";
  // Native lock checks, monitor startup, git resolution and worktree creation all happen outside locks.
  if (descriptor.preflight && !residentTransport) {
    const result = await descriptor.preflight({ isResume, isFork, targetNativeId, waitLockSec });
    if (!result.ok) return result;
  }
  const callerMeta = dispatchFrom ? getSessionMeta(dispatchFrom.sessionId) : null;
  if (clientMessageId && readSessionCommands(existing?.sessionId || reserved?.sessionId || sessionId).commands.find((c) => c.clientMessageId === clientMessageId)?.status === "rejected") return { ok: false, stopped: true, error: "消息在投递前已停止" };
  const preparedSession = (isResume && existing) || (reserved?.sessionId ? getSessionMeta(reserved.sessionId) : null);
  const inheritedSession = existing || preparedSession;
  const rootWorker = callerMeta && !isDispatchMaster(callerMeta) ? getSessionMeta(dispatchRootId(callerMeta)) || callerMeta
    : inheritedSession?.depth > 1 ? getSessionMeta(dispatchRootId(inheritedSession)) : null;
  let effectiveMasterSessionId = effectiveRole === "master" ? (isResume && existing?.masterSessionId) || sessionId
    : preparedSession?.masterSessionId || (callerMeta ? (isDispatchMaster(callerMeta) ? callerMeta.sessionId : callerMeta.masterSessionId || callerMeta.sessionId) : masterSessionId);
  // Sessions the user starts from Clef's own UI are top-level conversations; only MCP dispatches need a fallback master.
  if (!effectiveMasterSessionId && masterCaller !== "desktop") {
    ({ masterSessionId: effectiveMasterSessionId, externalMaster } = resolveMasterIdentity({ env: {}, caller: masterCaller, masterCwd, masterTitle, runTitle }));
  }
  const master = getSessionMeta(effectiveMasterSessionId);
  const externalRecord = effectiveRole === "worker" && externalMaster?.sessionId === effectiveMasterSessionId ? externalMaster : null;
  const externalRootId = (master ? master.external : externalRecord) ? effectiveMasterSessionId : "";
  let isolationInfo = worktreeInfo || rootWorker?.isolation || existing?.isolation || null;
  // Descendants share the root Worker's worktree below; otherwise an explicit cwd still wins.
  let workDir = cwd || existing?.cwd || callerMeta?.cwd || rootWorker?.cwd || masterCwd || process.cwd();
  let workspaceNotice = isolationInfo?.workspaceNotice || "";
  try {
    if (isolationInfo?.worktree) {
      if (!existsSync(isolationInfo.worktree)) {
        const previous = isolationInfo;
        isolationInfo = { mode: "worktree", ...makeWorktree(previous.repoCwd, provider, roleLabel || provider, sessionId.slice(0, 8), { previous }) };
        workspaceNotice = ["已重新创建工作树", isolationInfo.workspaceNotice].filter(Boolean).join("\n");
        persistWorktreeIsolation(previous.worktree, isolationInfo);
      }
      workDir = isolationInfo.cwd;
    }
  } catch (error) { return { ok: false, error: `git worktree 重新创建失败：${error.message}` }; }
  let worktreeRoot;
  const workspaceAtMs = Date.now();
  try { worktreeRoot = resolveWorktreeRoot(workDir); } catch (error) { return { ok: false, error: error.message }; }
  dispatchTiming.workspaceMs = Date.now() - workspaceAtMs;
  const needsWriteLock = !effectiveReadOnly && taskIntent !== "analysis" && effectiveRole !== "master" && !isPlatformMaster(existing);
  const effectivePolicy = isolation === "shared" ? "shared" : conflictPolicy === "auto" ? settings.workspaceConflictPolicy : conflictPolicy;
  const isolate = () => {
    isolationInfo = { mode: "worktree", ...makeWorktree(workDir, provider, roleLabel, sessionId.slice(0, 8), { title: title || existing?.title || "" }) };
    workspaceNotice = isolationInfo.workspaceNotice;
    workDir = isolationInfo.cwd; worktreeRoot = resolveWorktreeRoot(workDir);
  };
  try { if (isNewSession && !rootWorker && needsWriteLock && isolation === "worktree" && !isolationInfo?.worktree) isolate(); }
  catch (error) { return { ok: false, error: `git worktree 创建失败：${error.message}` }; }
  const lineage = reserveDispatchSession({ sessionId, turnId, prompt, role: effectiveRole, existing, isNew: isNewSession || !existing,
    masterSessionId: effectiveMasterSessionId, externalRootId, actor: dispatchFrom });
  if (!lineage.ok || lineage.exhausted) return lineage;
  const treeRootId = dispatchRootId(lineage);
  const effectiveMasterCaller = effectiveRole === "master" && isNewSession ? masterCaller || provider : (isResume && existing?.masterCaller) || masterCaller;
  let finalTitle = title || preparedSession?.title || "";
  if (!finalTitle && (isNewSession || !existing)) finalTitle = effectiveRole === "worker" ? formatWorkerTitle(roleLabel, prompt) :
    formatSessionTitle({ caller: effectiveMasterCaller, cwd: masterCwd || workDir, masterTitle, prompt,
      n: reserveTitleNumber(counterKey(effectiveMasterSessionId, masterTitle, effectiveMasterCaller)), project });
  const effectiveMasterTitle = effectiveRole === "master" && isNewSession ? masterTitle || finalTitle
    : masterTitle || existing?.masterTitle || callerMeta?.masterTitle || callerMeta?.title || master?.title || externalRecord?.title || "";
  if (effectiveRole === "master" && effectiveMasterSessionId === sessionId && !runId) {
    runId = newTurnId();
    runTitle ||= [...String(prompt).replace(/[\r\n]/g, "").trim()].slice(0, 15).join("");
  }
  const startedAtMs = Date.now(), effectiveSandbox = effectiveReadOnly ? "read-only" : effectivePermission === "full-access" ? "danger-full-access" : "workspace-write";
  const newRequirement = Boolean(existing && runId && runId !== existing.runId);
  if (residentTransport && !clientMessageId) {
    clientMessageId = randomUUID();
    appendEvent(sessionId, { type: "command.accepted", clientMessageId, commandType, content: { prompt: String(prompt || ""), attachments, options: resolved, queued: false } });
    claimSessionCommand(sessionId, clientMessageId);
  }
  const hostInfo = descriptor.residentTransport ? { status: residentTransport ? "starting" : "fallback", transport: residentTransport || "exec",
    ...(!residentTransport ? { reason: !persistentEnabled(settings, effectiveCustomProviderId) ? "常驻会话已关闭" : isFork ? "分叉使用 exec" : `CLI ${auth?.version || "未知版本"} 未通过常驻协议版本校验` } : {}) } : undefined;
  const capabilities = residentTransport && existing?.capabilities?.transport === residentTransport ? existing.capabilities : descriptor.capabilities;
  const job = { sessionId, turnId, clientMessageId, commandType, residentTransport, host: hostInfo, capabilities, permissionOverrideOnce, sessionPermissionMode: permissionOverrideOnce ? existing?.sessionPermissionMode || existing?.permissionMode || "ask" : effectivePermission, runMode: "cli", rootSessionId: lineage.rootSessionId, dispatchRootSessionId: lineage.dispatchRootSessionId, parentSessionId: lineage.parentSessionId, depth: lineage.depth, promptHash: lineage.promptHash, needsWriteLock, conflictPolicy: effectivePolicy, provider, role: effectiveRole, mode: isFork || existing?.forkPending && targetNativeId ? "fork" : isResume && targetNativeId ? "resume" : "new", nativeSessionId: targetNativeId,
    resetNative: existing?.resetNative, forkNativeTurnId: existing?.forkNativeTurnId, forkNativeMessageId: existing?.forkNativeMessageId,
    prompt, title: finalTitle, taskTitle: roleLabel || title || (!newRequirement && finalTitle) || "", readOnly: effectiveReadOnly, permissionMode: effectivePermission, permissionSource: resolved.permissionExplicit ? "explicit" : existing?.permissionSource || "settings-default", permissionVersion: 3, modelTier: effectiveModelTier,
    customProviderId: effectiveCustomProviderId, sandbox: effectiveSandbox, model: effectiveModel, effort: effectiveEffort,
    customProviderName: resolved.customProviderName, modelProfileId: resolved.modelProfileId, modelProfileAlias: resolved.modelProfileAlias, fast: resolved.fast, guardrails: resolved.guardrails, allowMasterOrchestration: resolved.allowMasterOrchestration,
    allowMcp: allowMcp.length ? allowMcp : existing?.allowMcp || [], masterCaller: effectiveMasterCaller, masterSessionId: effectiveMasterSessionId,
    masterTitle: effectiveMasterTitle, batchId, taskIndex, taskIntent, roleLabel: roleLabel || (!newRequirement && existing?.roleLabel) || "", runId: deriveRunId(runId, existing, callerMeta, effectiveMasterSessionId, runTitle, `r-${turnId}`),
    runTitle: runTitle || (!newRequirement && (existing?.runTitle || (dispatchFrom && getSessionMeta(dispatchFrom.sessionId)?.runTitle))) || "", workflowStage: workflowStage || (!newRequirement && existing?.workflowStage) || "" };
  let pid, queued = false, queueReason = "workspace", blockedBy = [], busyError = "", createWorktree = false, worktreeUnavailable = false, userResult;
  const monitorAtMs = Date.now();
  dispatchTiming.prepareMs = monitorAtMs - prepareAtMs;
  await ensureMonitorRunning();
  dispatchTiming.monitorMs = Date.now() - monitorAtMs;
  const register = (ledger) => withDirLock(livePath(sessionId), () => {
    const current = readLiveState(sessionId);
    if (clientMessageId && readSessionCommands(sessionId).commands.find((c) => c.clientMessageId === clientMessageId)?.result?.stopped) { busyError = "消息在投递前已停止"; return; }
    if (masterReply && isResume) {
      userResult = userDecisionResult(getSessionMeta(sessionId), current, prompt);
      if (userResult) return;
    }
    if (userChoice && (current?.status !== "waiting_input" || current.turnId !== userChoice.questionTurnId)) { busyError = "该问题已续接或结案，请刷新会话。"; return; }
    if (isResume && existing && isTurnActive(readLiveState(sessionId), getSessionMeta(sessionId)).active) { busyError = "当前轮次正在运行或排队，请先等待或中断。"; return; }
    Object.assign(job, { cwd: workDir, worktreeRoot, isolation: isolationInfo, workspaceWarning: isolationInfo?.workspaceWarning || "", workspaceNotice });
    job.noProject = noProject ?? preparedSession?.noProject ?? false;
    if (project) job.projectName = project;
    if (!isFork && preparedSession?.cwd && !preparedSession.noProject && preparedSession.cwd !== workDir)
      job.attachmentCwds = [...new Set([...(preparedSession.attachmentCwds || []), preparedSession.cwd])];
    job.attachments = storeSessionAttachments(attachments, job);
    const promptContext = { isNew: isNewSession || (commandType === "resume" && !targetNativeId), readOnly: effectiveReadOnly, role: effectiveRole, sessionId,
      title: finalTitle, cwd: workDir, provider, taskIntent, guardrailsText: resolved.guardrailsText };
    job.clefInstructions = clefConversationRules({ provider, role: effectiveRole, model: effectiveModel, customProviderId: effectiveCustomProviderId }, settings);
    promptContext.clefInstructions = job.clefInstructions;
    if (!existing?.activeTurnId) promptContext.isNew = true;
    const effectivePrompt = buildEffectivePrompt(prompt, promptContext);
    job.attachmentPrompt = job.attachments.length ? effectivePrompt : undefined;
    job.effectivePrompt = promptWithAttachments(effectivePrompt, job.attachments);
    if (existing?.pendingHistoryReplay && job.attachmentPrompt !== undefined) job.attachmentPrompt = `以下是保留的会话上下文：\n${existing.pendingHistoryReplay}\n\n当前用户消息：\n${job.attachmentPrompt}`;
    if (existing?.pendingHistoryReplay) job.effectivePrompt = `以下是保留的会话上下文：\n${existing.pendingHistoryReplay}\n\n当前用户消息：\n${job.effectivePrompt}`;
    if (isResume && readSessionCommands(sessionId).queuePaused && readQueuedMessages(sessionId).length) appendEvent(sessionId, { type: "queue.resumed" });
    const status = queued ? "queued" : "starting";
    const queueInfo = queued ? { blockedBy, enqueuedAtMs: startedAtMs, reason: queueReason } : null;
    const live = { ...job, prompt: undefined, effectivePrompt: undefined, clefInstructions: undefined, sessionRole: effectiveRole, status, queueInfo, pid: null, pgid: null,
      turnStartedAtMs: startedAtMs, currentStep: { kind: queued ? "queued" : "thinking", label: queued ? queueReason === "dispatch" ? "排队等待树内并发名额" : "排队等待工作区释放" : "启动预检中", startedAtMs }, deniedActions: [], error: null };
    registerRunTurn(job, startedAtMs, () => {
      upsertSessionMeta(sessionId, { ...job, ...(obsoleteConfigurationFallback ? { nativeDisabledReason: "" } : {}), prompt: undefined, attachments: undefined, attachmentPrompt: undefined, effectivePrompt: undefined, clefInstructions: undefined, nativeSessionId: isResume ? targetNativeId || null : null,
        sessionRole: effectiveRole, dispatchAllowed: false, status, activeTurnId: turnId, turnStartedAtMs: startedAtMs, requestedModel: effectiveModel, requestedEffort: effectiveEffort,
        forkedFromId: isFork ? targetNativeId || existing?.sessionId || null : existing?.forkedFromId || null, queueInfo, stopCause: null, error: null, questionInfo: null, resolvedReason: null,
        ...(userChoice ? { userDecision: { questionTurnId: userChoice.questionTurnId, choice: userChoice.choice, text: String(prompt).trim(), atMs: Date.now() }, userDecisionResumeTurnId: turnId } : {}) }, { externalMaster: externalRecord });
      writeLiveState(sessionId, live, { allowNewTurn: true, locked: true });
    });
    if (queued && ledger) ledger.queue.push({ sessionId, turnId, enqueuedAtMs: startedAtMs, jobOptions: job });
    else if (!queued) {
      pid = launchReservedJob(job, { locked: true, timing: dispatchTiming });
      if (ledger) ledger.active.push({ sessionId, rootSessionId: treeRootId, turnId, pid, updatedAtMs: Date.now() });
    }
  });
  const registerWithWorkspace = () => withDirLock(workspaceLedgerPath(worktreeRoot), () => {
    const ledger = reconcileLedger(readLedger(worktreeRoot));
    if (masterReply && isResume) {
      userResult = userDecisionResult(getSessionMeta(sessionId), readLiveState(sessionId), prompt);
      if (userResult) return;
    }
    if (isResume && existing && isTurnActive(readLiveState(sessionId), getSessionMeta(sessionId)).active) { busyError = "当前轮次正在运行或排队，请先等待或中断。"; return; }
    // A waiting_input writer may resume itself, while other writers must still queue.
    ledger.active = ledger.active.filter((item) => item.sessionId !== sessionId);
    blockedBy = ledger.active.filter((item) => item.rootSessionId !== treeRootId).map((item) => item.sessionId);
    if (effectivePolicy !== "shared" && (blockedBy.length || (!ledger.active.length && ledger.queue.length && (dispatchRootId(ledger.queue[0].jobOptions) || dispatchRootId(getSessionMeta(ledger.queue[0].sessionId))) !== treeRootId))) {
      if (isNewSession && !rootWorker && effectivePolicy === "worktree" && !isolationInfo?.worktree && !worktreeUnavailable) createWorktree = true;
      else queued = true;
    }
    if (!createWorktree) register(ledger);
    saveLedger(ledger);
  });
  const registerInTree = () => {
    if (effectiveRole === "master" || isDispatchMaster(existing)) { if (needsWriteLock) registerWithWorkspace(); else register(null); return; }
    return withDispatchTree(treeRootId, readSessionsIndex().sessions, settings.dispatch, (tree) => {
      const member = tree.members[sessionId];
      if (member.canceled) { busyError = "派发子树已中断"; return; }
      if (lineage.depth >= 2 && treeSlots(tree, sessionId) >= tree.maxParallel) { queued = true; queueReason = "dispatch"; }
      if (needsWriteLock) registerWithWorkspace(); else register(null);
      if (!createWorktree && !busyError && !userResult) { member.job = job; member.turnId = turnId; }
    });
  };
  try {
    if (supersedeWaiting && isNewSession && effectiveRole !== "master" && effectiveMasterSessionId) {
      await supersedeWaitingSessions(effectiveMasterSessionId, { sessionId, masterSessionId: effectiveMasterSessionId,
        parentSessionId: lineage.parentSessionId, createdAtMs: startedAtMs, batchId });
    }
    const registerAtMs = Date.now();
    registerInTree();
    dispatchTiming.registerMs = Date.now() - registerAtMs;
    if (createWorktree) {
      if (isGitRepo(workDir)) {
        try { isolate(); }
        catch (error) {
          if (error.code !== "WORKTREE_UNAVAILABLE") throw error;
          worktreeUnavailable = true; queued = true;
          workspaceNotice = `${error.message}；自动隔离已退回排队`;
        }
      } else { worktreeUnavailable = true; queued = true; workspaceNotice = "非 Git 仓库，自动隔离已退回排队"; }
      createWorktree = false; registerInTree();
    }
  } catch (error) { failReservedJob(job, error); if (needsWriteLock) await drainWorkspaceQueue(worktreeRoot); return { ok: false, error: error.message }; }
  if (userResult) return userResult;
  if (busyError) return { ok: false, error: busyError, ...(clientMessageId && readSessionCommands(sessionId).commands.find((c) => c.clientMessageId === clientMessageId)?.result?.stopped ? { stopped: true } : {}) };
  if (residentTransport) appendEvent(sessionId, { type: "host.dispatch_timing", turnId, clientMessageId, ...dispatchTiming, totalMs: Date.now() - dispatchAtMs });
  if (effectiveMasterSessionId) trackMasterAssociation(effectiveMasterSessionId, { sessionId, cwd: workDir, masterTitle: effectiveMasterTitle });
  const waitCommand = buildWaitCommand({ sessionId, turnId, sinceMs: startedAtMs });
  const monitorUrl = `${MONITOR_URL}/?${effectiveMasterSessionId ? `masterSessionId=${encodeURIComponent(effectiveMasterSessionId)}&` : ""}sessionId=${encodeURIComponent(sessionId)}`;
  const result = { ok: true, sessionId, turnId, provider, title: finalTitle, pid, cwd: workDir, startedAtMs, waitCommand, monitorUrl, queued, blockedBy, isolation: isolationInfo, workspaceWarning: job.workspaceWarning, workspaceNotice, authNotice, notice: userDecisionNotice(getSessionMeta(sessionId)) };
  if (queued) { void drainDispatchTree(treeRootId).catch(() => {}); if (!waitForCompletion) return result; }
  if (!waitForCompletion) return result;
  if (dispatchFrom) await setDispatchWaiting(dispatchFrom, true);
  try {
  const deadline = Date.now() + syncTimeoutSec * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1200));
    const live = readLiveState(sessionId);
    if (!live || live.turnId !== turnId) continue;
    if (!["running", "starting", "interrupting", "queued"].includes(live.status)) {
      if (live.status === "waiting_input") live.questionInfo = markQuestionDelivered(sessionId, turnId) || live.questionInfo;
      return { ...result,
      ok: ["completed", "waiting_input"].includes(live.status), nativeSessionId: live.nativeSessionId || null, status: live.status,
      images: collectTurnImages(parseBridgeEventsIncremental(eventsPath(sessionId)).turns.find(t => t.turnId === turnId) || {}, result.cwd || getSessionMeta(sessionId)?.cwd),
      durationMs: live.durationMs || Date.now() - startedAtMs, finalMessage: live.finalMessage || "", questionInfo: live.questionInfo || null,
      deniedActions: live.deniedActions || [], error: live.error || null };
    }
    if (live.pid && !isWorkerAlive(live.pid, sessionId) && Date.now() - startedAtMs > 5000) return { ...result, ok: false, status: "failed", error: `Worker 进程（pid=${live.pid}）异常退出，请查看日志：${logPath(sessionId)}` };
  }
  return { ...result, ok: false, status: "running", error: `等待超过 ${syncTimeoutSec}s，任务仍在后台运行。` };
  } finally { if (dispatchFrom) await setDispatchWaiting(dispatchFrom, false); }
}

const newTurnId = () => `t-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;

export async function promoteQueuedToWorktree(sessionId) {
  const meta = getSessionMeta(sessionId);
  if (!meta?.worktreeRoot || meta.mode !== "new" || readLiveState(sessionId)?.status !== "queued") return { ok: false, error: "仅可将排队中的新建会话切换为 worktree" };
  if (!isGitRepo(meta.cwd)) return { ok: false, error: "该工作区不是 Git 仓库" };
  try { worktreePreflight(meta.cwd); } catch (error) { return { ok: false, error: error.message }; }
  let item;
  withDirLock(workspaceLedgerPath(meta.worktreeRoot), () => {
    const ledger = reconcileLedger(readLedger(meta.worktreeRoot));
    const index = ledger.queue.findIndex((entry) => entry.sessionId === sessionId);
    if (index < 0) return;
    withDirLock(livePath(sessionId), () => {
      const live = readLiveState(sessionId);
      if (live?.status !== "queued") return;
      item = ledger.queue.splice(index, 1)[0];
      writeLiveState(sessionId, { ...live, status: "starting", queueInfo: null, pid: null }, { locked: true });
      upsertSessionMeta(sessionId, { status: "starting", queueInfo: null }, { expectedTurnId: item.turnId });
    });
    saveLedger(ledger);
  });
  if (!item) return { ok: false, error: "排队任务已被认领或取消" };
  try {
    const iso = { mode: "worktree", ...makeWorktree(meta.cwd, meta.provider, meta.roleLabel || "parallel", sessionId.slice(0, 8), { title: meta.title }) };
    const job = { ...item.jobOptions, cwd: iso.cwd, isolation: iso, workspaceWarning: iso.workspaceWarning, workspaceNotice: iso.workspaceNotice, worktreeRoot: resolveWorktreeRoot(iso.cwd) };
    const effectivePrompt = buildEffectivePrompt(job.prompt, { isNew: true, readOnly: job.readOnly, ...job, guardrailsText: resolveSessionOptions(job).guardrailsText });
    if (job.attachments?.length) {
      job.attachmentCwds = [...new Set([...(meta.attachmentCwds || []), meta.cwd])];
      job.attachments = storeSessionAttachments(job.attachments, job);
      job.attachmentPrompt = effectivePrompt;
    }
    job.effectivePrompt = promptWithAttachments(effectivePrompt, job.attachments);
    let pid;
    withDirLock(workspaceLedgerPath(job.worktreeRoot), () => {
      const ledger = reconcileLedger(readLedger(job.worktreeRoot));
      withDirLock(livePath(sessionId), () => {
        const live = readLiveState(sessionId);
        if (live?.turnId !== job.turnId || live.status !== "starting") throw new Error("预留轮次已取消或已改变");
        upsertSessionMeta(sessionId, { isolation: iso, workspaceWarning: iso.workspaceWarning, workspaceNotice: iso.workspaceNotice, cwd: job.cwd, worktreeRoot: job.worktreeRoot, attachmentCwds: job.attachmentCwds, queueInfo: null });
        writeLiveState(sessionId, { ...live, isolation: iso, workspaceNotice: iso.workspaceNotice, cwd: job.cwd, worktreeRoot: job.worktreeRoot }, { locked: true });
        pid = launchReservedJob(job, { locked: true });
        ledger.active.push({ sessionId, turnId: job.turnId, pid, updatedAtMs: Date.now() });
      });
      saveLedger(ledger);
    });
    await drainWorkspaceQueue(meta.worktreeRoot);
    return { ok: true, sessionId, turnId: job.turnId, pid, isolation: iso };
  } catch (error) { failReservedJob(item.jobOptions, error); await drainWorkspaceQueue(meta.worktreeRoot); return { ok: false, error: error.message }; }
}

/**
 * Start a parallel batch of independent tasks (each writable task in a git repo
 * automatically gets its own git worktree & branch; queued up to maxParallel).
 */
export async function startBatch({
  tasks = [], dispatchFrom = null,
  provider: defaultProvider = "",
  cwd: defaultCwd = "",
  sandbox: defaultSandbox = "",
  allowMcp = [],
  readOnly: defaultReadOnly,
  permissionMode,
  modelTier, modelProfile, fast,
  taskMode,
  isolation: defaultIsolation = "auto",
  conflictPolicy = "auto",
  taskIntent = "write",
  runId = "", runTitle = "", workflowStage = "",
  customProviderId,
  model,
  effort,
  maxParallel = 3,
  masterCaller = process.env.AGENT_BRIDGE_CALLER || "cli",
  masterSessionId = "",
  masterTitle = "",
  masterCwd = "",
  externalMaster = null,
  project = "",
}) {
  ensureDirs();
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.some((t) => !t || !t.prompt)) {
    return { ok: false, error: "agent_batch 需要非空 tasks 数组，每项至少包含 prompt。" };
  }

  const callerMeta = dispatchFrom ? getSessionMeta(dispatchFrom.sessionId) : null;
  const nested = Boolean(callerMeta && !isDispatchMaster(callerMeta));
  masterSessionId = callerMeta ? isDispatchMaster(callerMeta) ? callerMeta.sessionId : callerMeta.masterSessionId || callerMeta.sessionId : masterSessionId;
  if (!masterSessionId) ({ masterSessionId, externalMaster } = resolveMasterIdentity({ env: {}, caller: masterCaller, masterCwd, masterTitle, runTitle }));
  const master = getSessionMeta(masterSessionId);
  const externalRecord = externalMaster?.sessionId === masterSessionId ? externalMaster : null;
  const externalRootId = (master ? master.external : externalRecord) ? masterSessionId : "";
  const rootWorker = nested ? getSessionMeta(dispatchRootId(callerMeta)) || callerMeta : null;
  let budgetNotice = "";
  const batchId = `b${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const limit = Math.min(Math.max(Number(maxParallel) || 3, 1), 6);
  const batch = {
    id: batchId,
    createdAtMs: Date.now(),
    maxParallel: limit,
    masterCaller,
    masterSessionId,
    masterTitle,
    masterCwd: masterCwd || defaultCwd || process.cwd(),
    project,
    tasks: [],
  };

  // Resolve every task before reserving budget, creating worktrees, or publishing queued sessions.
  let prepared;
  try {
    const settings = readSettings();
    prepared = tasks.map((t, i) => {
      const resumeSessionId = t.session_id || t.resumeSessionId || "";
      const existing = resumeSessionId ? getSessionMeta(resumeSessionId) || findSessionByNativeId(resumeSessionId) : null;
      if (existing?.external) throw new Error("外部主会话仅记录来源，无法续接");
      const taskCustomProviderId = t.customProviderId ?? customProviderId;
      const options = resolveSessionOptions({ provider: t.provider || (resumeSessionId || taskCustomProviderId ? undefined : defaultProvider),
        readOnly: t.readOnly ?? defaultReadOnly, permissionMode: t.permissionMode ?? permissionMode,
        sandbox: t.sandbox || defaultSandbox, modelTier: t.modelTier ?? t.taskMode ?? modelTier ?? taskMode, modelProfile: t.modelProfile ?? (t.modelTier !== undefined || t.taskMode !== undefined ? undefined : modelProfile), fast: t.fast ?? fast,
        customProviderId: taskCustomProviderId, model: t.model ?? model, effort: t.effort ?? effort },
      { settings, existing, live: existing ? readLiveState(existing.sessionId) : null });
      if (!String(t.prompt).trim() || !["auto", "worktree", "shared"].includes(t.isolation || defaultIsolation) ||
          !["auto", "queue", "worktree", "shared"].includes(t.conflictPolicy || conflictPolicy) ||
          !["write", "analysis"].includes(t.taskIntent || taskIntent)) throw new Error("工作区策略或任务意图无效");
      if (dispatchFrom && existing) {
        const error = checkDispatchTarget(dispatchFrom, existing.sessionId);
        if (error) throw new Error(error);
      }
      return { i, t, resumeSessionId, existing, options };
    });
  } catch (error) { return { ok: false, error: error.message }; }

  for (const { i, t, resumeSessionId, existing, options } of prepared) {
    if (budgetNotice) break;
    try { await approveDelegation(options, dispatchFrom, t.title || t.label || "子会话"); } catch (error) { return { ok: false, error: error.message }; }
    const prov = options.provider;
    const label = String(t.label || `task${i + 1}`);
    const branchLabel = label
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 30) || `task${i + 1}`;
    const taskCwd = t.cwd || existing?.cwd || rootWorker?.cwd || defaultCwd || masterCwd || process.cwd();
    const taskReadOnly = options.readOnly;
    const taskSandbox = t.sandbox || defaultSandbox || (taskReadOnly ? "read-only" : "");
    const iso = t.isolation || defaultIsolation;

    const entry = {
      index: i,
      label,
      provider: prov,
      prompt: t.prompt,
      cwd: taskCwd,
      readOnly: taskReadOnly,
      sandbox: taskSandbox,
      allowMcp: t.allowMcp ?? allowMcp,
      model: options.model,
      effort: options.effort,
      permissionMode: options.permissionMode,
      modelTier: options.modelTier, modelProfileId: options.modelProfileId, modelProfileAlias: options.modelProfileAlias, fast: options.fast, sessionOptions: options,
      taskIntent: t.taskIntent || taskIntent, conflictPolicy: t.conflictPolicy || conflictPolicy,
      roleLabel: t.label || "", runId: deriveRunId(t.runId || runId, existing, callerMeta, existing?.masterSessionId || masterSessionId, t.runTitle || runTitle, `r-${batchId}`), runTitle: t.runTitle || runTitle, workflowStage: t.workflowStage || workflowStage,
      resumeSessionId,
      customProviderId: options.customProviderId,
      isolation: iso,
      state: "queued",
      sessionId: existing ? null : randomUUID(),
      turnId: newTurnId(),
      nativeSessionId: null,
      title: existing?.title || t.title || formatWorkerTitle(t.label, t.prompt),
      worktree: null,
      branch: null,
      base: null,
      error: null,
    };

    const auth = (await cliAuth.inspect({ provider: prov })).auth[prov];
    if (unavailableReason(auth)) {
      entry.state = "failed"; entry.error = installationHelp(getDescriptor(prov), auth); batch.tasks.push(entry); continue;
    }
    const reservation = reserveDispatchSession({ sessionId: entry.sessionId || existing?.sessionId || resumeSessionId, turnId: entry.turnId, prompt: t.prompt,
      role: "worker", existing, isNew: !existing, masterSessionId: existing?.masterSessionId || masterSessionId, externalRootId, actor: dispatchFrom, maxParallel: limit });
    if (reservation.exhausted) { budgetNotice = reservation.message; break; }
    if (!reservation.ok) { entry.state = "failed"; entry.error = reservation.error; batch.tasks.push(entry); continue; }
    Object.assign(entry, { rootSessionId: reservation.rootSessionId, dispatchRootSessionId: reservation.dispatchRootSessionId, parentSessionId: reservation.parentSessionId, depth: reservation.depth, promptHash: reservation.promptHash });

    try {
      // Only an explicit worktree request isolates up front. An "auto" task edits the checkout directly and
      // gets a worktree at launch only if another session is writing to the same checkout then.
      if (!resumeSessionId && !nested && iso === "worktree") {
        Object.assign(entry, makeWorktree(taskCwd, prov, branchLabel, entry.sessionId.slice(0, 8), { title: t.title || t.label }));
      } else if (!resumeSessionId && !nested && iso === "auto" && entry.conflictPolicy === "auto" && !taskReadOnly && entry.taskIntent !== "analysis" && isGitRepo(taskCwd)) {
        entry.conflictPolicy = "worktree";
      } else if (nested) {
        const inherited = rootWorker.isolation;
        if (inherited?.worktree) Object.assign(entry, inherited);
      }
    } catch (e) {
      entry.state = "failed";
      entry.error = `git worktree 创建失败：${String(e.message || e).split("\n")[0]}`;
    }

    if (entry.state !== "failed") {
      try {
        const member = { ...entry, sessionId: entry.sessionId || existing?.sessionId || resumeSessionId, masterSessionId: existing?.masterSessionId || masterSessionId, batchId, taskIndex: i };
        const publish = () => registerRunTurn(member, Date.now(), () => {
          if (!entry.sessionId) return;
          const taskMasterTitle = masterTitle ? `${masterTitle} [${label}]` : label;
          const { title } = entry;
          upsertSessionMeta(entry.sessionId, { rootSessionId: entry.rootSessionId, dispatchRootSessionId: entry.dispatchRootSessionId, parentSessionId: entry.parentSessionId, depth: entry.depth, promptHash: entry.promptHash, dispatchAllowed: false, provider: prov, title, cwd: entry.cwd, mode: "new", sessionRole: "worker", masterCaller, masterSessionId, masterTitle: taskMasterTitle,
            modelTier: options.modelTier, modelProfileId: options.modelProfileId, modelProfileAlias: options.modelProfileAlias, model: options.model, requestedModel: options.model, effort: options.effort, requestedEffort: options.effort, fast: options.fast, taskIntent: entry.taskIntent, permissionMode: options.permissionMode, permissionVersion: 3, permissionSource: options.permissionExplicit ? "explicit" : "settings-default", readOnly: taskReadOnly,
            roleLabel: entry.roleLabel, runId: entry.runId, runTitle: entry.runTitle, workflowStage: entry.workflowStage, batchId, ...(project ? { projectName: project } : {}),
            isolation: batchTaskIsolation(entry), workspaceWarning: entry.workspaceWarning || "", workspaceNotice: entry.workspaceNotice || "",
            status: "queued", activeTurnId: entry.turnId, queueInfo: { reason: "batch", enqueuedAtMs: Date.now(), blockedBy: [] } }, { externalMaster: externalRecord });
          writeLiveState(entry.sessionId, { sessionId: entry.sessionId, turnId: entry.turnId, status: "queued", provider: prov, title, batchId, pid: null,
            masterSessionId, rootSessionId: entry.rootSessionId, dispatchRootSessionId: entry.dispatchRootSessionId, parentSessionId: entry.parentSessionId, depth: entry.depth,
            runId: entry.runId, runTitle: entry.runTitle, workspaceNotice: entry.workspaceNotice || "",
            currentStep: { kind: "queued", label: "排队等待批次并发名额" } }, { allowNewTurn: true, locked: true });
        });
        if (entry.sessionId) withDirLock(livePath(entry.sessionId), publish);
        else publish();
      } catch (error) {
        entry.state = "failed"; entry.error = error.message; batch.tasks.push(entry); continue;
      }
      if (entry.sessionId && masterSessionId) trackMasterAssociation(masterSessionId, { sessionId: entry.sessionId, cwd: entry.cwd, masterTitle });
    }
    batch.tasks.push(entry);
  }

  if (!batch.tasks.length && budgetNotice) return { ok: true, exhausted: true, message: budgetNotice };
  batch.budgetNotice = budgetNotice;
  const bp = batchPath(batchId);
  atomicWriteJson(bp, batch);

  if (masterSessionId) {
    trackMasterAssociation(masterSessionId, { batchId, cwd: batch.masterCwd, masterTitle });
  }

  await ensureMonitorRunning();
  await launchNextBatchTasks(batchId);

  const fresh = readJsonSafe(bp, batch);
  const waitCommand = buildWaitCommand({ batchId });
  const monitorUrl = masterSessionId
    ? `${MONITOR_URL}/?masterSessionId=${encodeURIComponent(masterSessionId)}`
    : MONITOR_URL;

  return { ok: true, batch: fresh, waitCommand, monitorUrl, message: budgetNotice };
}

/**
 * Atomically claim queued tasks up to `maxParallel` and spawn detached workers.
 * Safe to invoke from both runner.mjs and detached worker-exec.mjs on completion.
 */
export async function launchNextBatchTasks(batchId) {
  if (isUpdateLocked()) return [];
  const bp = batchPath(batchId);
  const toLaunch = [];

  withDirLock(bp, () => {
    const b = readJsonSafe(bp, null);
    if (!b || !Array.isArray(b.tasks)) return;

    const nowMs = Date.now();
    // Reconcile crashed workers or tasks stuck in `starting` without a sessionId
    for (const t of b.tasks) {
      if ((t.state === "running" || t.state === "starting") && t.sessionId) {
        const live = readLiveState(t.sessionId);
        const meta = getSessionMeta(t.sessionId);
        if (live?.turnId === t.turnId && !isTurnActive(live, meta).active) {
          t.state = ["running", "starting", "interrupting"].includes(live.status) ? "failed" : live.status === "completed" ? "done" : live.status;
          if (t.state === "failed") t.error ||= live.error || "Worker 进程已异常退出";
        } else if (!live && !isTurnActive(live, meta).active) {
          t.state = "failed"; t.error ||= "Worker 状态丢失或启动超时";
        }
      } else if (t.state === "starting" && !t.sessionId && t.startedAtMs && nowMs - t.startedAtMs > 60_000) {
        t.state = "failed";
        t.error = t.error || "批次任务启动超时（未成功分配子会话）";
      }
    }

    for (const t of b.tasks) if (t.state === "queued" && t.sessionId) {
      const live = readLiveState(t.sessionId);
      if (live?.turnId === t.turnId && ["interrupted", "failed"].includes(live.status)) t.state = live.status;
    }
    let active = b.tasks.filter((t) => t.state === "running" || t.state === "starting").length;
    for (const t of b.tasks) {
      if (active >= b.maxParallel) break;
      if (t.state !== "queued" || (t.sessionId && ["workspace", "dispatch"].includes(getSessionMeta(t.sessionId)?.queueInfo?.reason))) continue;
      t.state = "starting";
      t.startedAtMs = nowMs;
      active += 1;
      toLaunch.push({ batch: b, task: { ...t } });
    }
    atomicWriteJson(bp, b);
  });

  if (!toLaunch.length) return [];

  return Promise.allSettled(
    toLaunch.map(async ({ batch: b, task: t }) => {
      const res = await startWorkerSession({
        provider: t.provider,
        sessionId: t.resumeSessionId || "",
        reserved: { sessionId: t.sessionId || t.resumeSessionId, turnId: t.turnId },
        worktreeInfo: batchTaskIsolation(t),
        isolation: t.resumeSessionId ? "auto" : t.worktree ? "auto" : t.isolation,
        conflictPolicy: t.conflictPolicy, taskIntent: t.taskIntent, roleLabel: t.roleLabel, runId: t.runId, runTitle: t.runTitle, workflowStage: t.workflowStage,
        prompt: t.prompt,
        cwd: t.cwd,
        title: t.title,
        project: b.project,
        readOnly: t.readOnly,
        sandbox: t.sandbox,
        allowMcp: t.allowMcp || [],
        permissionMode: t.permissionMode,
        sessionOptions: t.sessionOptions, modelTier: t.modelTier, modelProfile: t.modelProfileId, fast: t.fast,
        customProviderId: t.customProviderId,
        model: t.model,
        effort: t.effort,
        masterCaller: b.masterCaller,
        masterSessionId: b.masterSessionId,
        masterTitle: b.masterTitle ? `${b.masterTitle} [${t.roleLabel || t.label}]` : t.roleLabel || t.label,
        masterCwd: b.masterCwd,
        batchId: b.id,
        taskIndex: t.index,
        waitForCompletion: false,
      });
      if (res.ok) withDirLock(bp, () => {
        const current = readJsonSafe(bp, null), task = current?.tasks?.[t.index];
        if (!task) return;
        task.sessionId = res.sessionId; task.turnId = res.turnId;
        Object.assign(task, res.isolation || { cwd: res.cwd });
        task.workspaceNotice = res.workspaceNotice || "";
        task.workspaceWarning = res.workspaceWarning || "";
        const live = readLiveState(res.sessionId);
        task.state = live?.turnId === res.turnId ? live.status === "completed" ? "done" : live.status : "starting";
        atomicWriteJson(bp, current);
      });
      if (res.ok && res.queued) await launchNextBatchTasks(batchId);
      if (!res.ok) {
        withDirLock(bp, () => {
          const cur = readJsonSafe(bp, null);
          if (cur?.tasks?.[t.index]) {
            cur.tasks[t.index].state = "failed";
            cur.tasks[t.index].error = res.error;
            atomicWriteJson(bp, cur);
          }
        });
        if (t.runId) listRuns();
        await launchNextBatchTasks(batchId);
      }
      return res;
    })
  );
}

function updateInterruptedBatch(meta, turnId) {
  if (!meta?.batchId) return;
  withDirLock(batchPath(meta.batchId), () => {
    const batch = readJsonSafe(batchPath(meta.batchId), null);
    const task = batch?.tasks?.find((item) => item.sessionId === meta.sessionId && (!item.turnId || item.turnId === turnId));
    if (task) { task.state = "interrupted"; atomicWriteJson(batchPath(meta.batchId), batch); }
  });
}

function wakeSessionQueues(meta) {
  if (meta?.worktreeRoot) void drainWorkspaceQueue(meta.worktreeRoot).catch(() => {});
  if (meta?.rootSessionId) void drainDispatchTree(dispatchRootId(meta)).catch(() => {});
  if (meta?.batchId) void launchNextBatchTasks(meta.batchId).catch(() => {});
}

function interruptPendingCommand(sid) {
  const live = readLiveState(sid);
  if (live?.status !== "queued" && !(live?.pid && ["starting", "running", "interrupting"].includes(live.status) && isWorkerAlive(live.pid, sid))) {
    const command = [...readSessionCommands(sid).commands].reverse().find((c) => ["accepted", "dispatching"].includes(c.status) && !c.content.queued && ["send", "resume"].includes(c.commandType));
    if (command) {
      appendEvent(sid, { type: "command.rejected", clientMessageId: command.clientMessageId, error: "投递前已停止", result: { stopped: true } });
      const turnId = readSessionCommands(sid).turns.find((t) => t.clientMessageId === command.clientMessageId)?.turnId || `command-${command.clientMessageId}`;
      appendEvent(sid, { type: "turn_complete", turnId, status: "interrupted" });
      writeLiveState(sid, { ...live, sessionId: sid, turnId, status: "interrupted", completedAtMs: Date.now() }, { allowNewTurn: true });
      upsertSessionMeta(sid, { status: "interrupted" });
      return { ok: true, sessionId: sid, status: "interrupted" };
    }
  }
  return null;
}
function interruptOneSession(sessionId, { immediate = false, expectedTurnId = "" } = {}) {
  const meta = getSessionMeta(sessionId) || findSessionByNativeId(sessionId);
  const sid = meta?.sessionId || sessionId;
  const pending = interruptPendingCommand(sid);
  if (pending) return pending;
  const live = readLiveState(sid);
  if (expectedTurnId && live?.turnId !== expectedTurnId) return { ok: false, turnChanged: true, error: "会话已进入下一轮" };
  if (live?.status === "queued") {
    let canceled = false;
    const cancel = () => withDirLock(livePath(sid), () => {
      const current = readLiveState(sid);
      if (current?.status !== "queued" || current.turnId !== live.turnId) return;
      writeLiveState(sid, { ...current, status: "interrupted", queueInfo: null, completedAtMs: Date.now() }, { locked: true });
      upsertSessionMeta(sid, { status: "interrupted", queueInfo: null }, { expectedTurnId: live.turnId });
      appendEvent(sid, { type: "turn_complete", turnId: live.turnId, status: "interrupted", finalMessage: "" });
      canceled = true;
    });
    if (meta?.worktreeRoot) withDirLock(workspaceLedgerPath(meta.worktreeRoot), () => {
      const ledger = readLedger(meta.worktreeRoot);
      cancel();
      if (canceled) { ledger.queue = ledger.queue.filter((item) => item.sessionId !== sid); ledger.active = ledger.active.filter((item) => item.sessionId !== sid); saveLedger(ledger); }
    }); else cancel();
    if (canceled) {
      updateInterruptedBatch(meta, live.turnId);
      wakeSessionQueues(meta);
    }
    return { ok: canceled, sessionId: sid, status: "interrupted" };
  }
  if (!live || !live.pid || !["starting", "running", "interrupting"].includes(live.status) && !live.questionInfo?.nativeInteraction) {
    return { ok: false, error: `未找到正在运行的会话：${sessionId}` };
  }
  if (!isPidAlive(live.pid)) {
    let finalized = false;
    withDirLock(livePath(sid), () => {
      const current = readLiveState(sid);
      if (current?.turnId !== live.turnId || current.pid !== live.pid || !["starting", "running", "interrupting"].includes(current.status)) return;
      writeLiveState(sid, { ...current, status: "interrupted", stream: null, questionInfo: null, completedAtMs: Date.now() }, { locked: true });
      upsertSessionMeta(sid, { status: "interrupted", dispatchAllowed: false, questionInfo: null }, { expectedTurnId: live.turnId });
      appendEvent(sid, { type: "turn_complete", turnId: live.turnId, status: "interrupted", finalMessage: "" });
      finalized = true;
    });
    if (finalized) {
      updateInterruptedBatch(meta, live.turnId);
      wakeSessionQueues(meta);
    }
    return { ok: finalized, sessionId: sid, status: "interrupted", pid: live.pid, killed: false };
  }
  if (!isWorkerExecPid(live.pid, undefined, sid)) {
    return { ok: false, error: "目标 PID 已失效或不属于 worker-exec，未发送信号", pid: live.pid };
  }
  if (isHostPid(live.pid, sid)) {
    withDirLock(livePath(sid), () => {
      const current = readLiveState(sid);
      if (current?.turnId !== live.turnId) return;
      writeLiveState(sid, { ...current, status: "interrupting", interruptReason: immediate ? "queue" : "manual" }, { locked: true });
      upsertSessionMeta(sid, { status: "interrupting" }, { expectedTurnId: live.turnId });
      hostControl(sid, { type: "stop", turnId: live.turnId });
    });
    return { ok: true, sessionId: sid, status: "interrupting", pid: live.pid };
  }
  let signaled = false;
  withDirLock(livePath(sid), () => {
    const current = readLiveState(sid);
    if (current?.turnId !== live.turnId || current.pid !== live.pid || !["starting", "running", "interrupting"].includes(current.status)) return;
    writeLiveState(sid, { ...current, status: "interrupting", interruptReason: immediate ? "queue" : "manual" }, { locked: true });
    upsertSessionMeta(sid, { status: "interrupting" }, { expectedTurnId: live.turnId });
    try { process.kill(live.pid, "SIGTERM"); signaled = true; } catch {}
  });
  if (signaled) setTimeout(() => {
    let fallbackFinalized = false;
    withDirLock(livePath(sid), () => {
      const current = readLiveState(sid);
      if (current?.turnId !== live.turnId || current.pid !== live.pid || current.status !== "interrupting") return;
      const alive = isPidAlive(live.pid);
      if (alive && !isWorkerExecPid(live.pid, undefined, sid)) return;
      if (alive) {
        // Only the verified detached worker owns this group; never trust a stored PGID.
        try { process.kill(-live.pid, "SIGKILL"); } catch { try { process.kill(live.pid, "SIGKILL"); } catch {} }
      }
      writeLiveState(sid, { ...current, status: "interrupted", stream: null, completedAtMs: Date.now() }, { locked: true });
      upsertSessionMeta(sid, { status: "interrupted" }, { expectedTurnId: live.turnId });
      appendEvent(sid, { type: "turn_complete", turnId: live.turnId, status: "interrupted", finalMessage: "", fallback: true });
      fallbackFinalized = true;
    });
    if (fallbackFinalized) {
      updateInterruptedBatch(meta, live.turnId);
      if (meta?.rootSessionId) void drainDispatchTree(dispatchRootId(meta)).catch(() => {});
      void drainSessionQueue(sid, live.turnId).then(() => meta?.batchId ? launchNextBatchTasks(meta.batchId) : null)
        .then(() => meta?.worktreeRoot ? drainWorkspaceQueue(meta.worktreeRoot) : null).catch(() => {});
    }
  }, meta?.provider === "opencode" ? 1000 : 6000).unref();
  return { ok: signaled, sessionId: sid, killed: signaled, pid: live.pid, status: "interrupting" };
}

export function activeDescendants(sessionId) {
  const sessions = readSessionsIndex().sessions;
  const meta = sessions[sessionId];
  if (!meta) return [];
  return descendantIds(sessionId, sessions).filter((id) => {
    const live = readLiveState(id);
    return (isDispatchMaster(meta) ? sessions[id].masterSessionId === sessionId : sessions[id].rootSessionId === meta.rootSessionId) && ((live?.status || sessions[id].status) === "waiting_input" || isTurnActive(live, sessions[id]).active);
  });
}
export function interruptSession(sessionId, options = {}) {
  const meta = getSessionMeta(sessionId) || findSessionByNativeId(sessionId);
  if (meta?.external) return { ok: false, error: "外部主会话仅记录来源，无法中断" };
  if (!options.immediate && meta) appendEvent(meta.sessionId, { type: "queue.paused" });
  if (meta?.runMode === "direct") return interruptDirectSession(meta.sessionId);
  if (!meta) return interruptOneSession(sessionId, options);
  if (isDispatchMaster(meta)) {
    const children = activeDescendants(meta.sessionId);
    const childResults = children.filter((id) => !children.includes(getSessionMeta(id)?.parentSessionId)).map((id) => interruptSession(id, options));
    const own = interruptOneSession(meta.sessionId, options);
    return { ...own, ok: own.ok || childResults.some((r) => r.ok), cascadedCount: children.length, sessionIds: [meta.sessionId, ...children] };
  }
  if (options.expectedTurnId && readLiveState(meta.sessionId)?.turnId !== options.expectedTurnId) return { ok: false, turnChanged: true, error: "会话已进入下一轮" };
  const children = activeDescendants(meta.sessionId);
  const ids = [meta.sessionId, ...children];
  if (!options.immediate) for (const id of children) appendEvent(id, { type: "queue.paused" });
  withDispatchTree(dispatchRootId(meta), readSessionsIndex().sessions, dispatchConfig(), (tree) => {
    for (const member of Object.values(tree.members)) {
      if (member.sessionId === meta.sessionId || isDescendant(member.sessionId, meta.sessionId, tree.members)) member.canceled = true;
    }
    for (const id of ids) upsertSessionMeta(id, { dispatchAllowed: false });
  });
  const results = ids.reverse().map((id) => {
    const pending = interruptPendingCommand(id);
    if (pending) return pending;
    const live = readLiveState(id);
    if (live && (live.status === "waiting_input" && !live.questionInfo?.nativeInteraction || (!live.pid && ["running", "starting", "interrupting"].includes(live.status)))) {
      let interrupted = false;
      withDirLock(livePath(id), () => {
        const current = readLiveState(id);
        if (current?.turnId !== live.turnId || (current.status !== "waiting_input" && (current.pid || !["running", "starting", "interrupting"].includes(current.status)))) return;
        writeLiveState(id, { ...current, status: "interrupted", stream: null, questionInfo: null, completedAtMs: Date.now() }, { locked: true });
        upsertSessionMeta(id, { status: "interrupted", questionInfo: null }, { expectedTurnId: live.turnId });
        appendEvent(id, { type: "turn_complete", turnId: live.turnId, status: "interrupted", finalMessage: "" });
        interrupted = true;
      });
      if (interrupted) {
        const member = getSessionMeta(id);
        updateInterruptedBatch(member, live.turnId);
        wakeSessionQueues(member);
      }
      return { ok: interrupted, sessionId: id, status: "interrupted" };
    }
    return interruptOneSession(id, id === meta.sessionId ? options : {});
  });
  const rootResult = results.at(-1);
  return { ...rootResult, ok: results.some((r) => r.ok), error: results.some((r) => r.ok) ? undefined : rootResult.error, sessionId: meta.sessionId, cascadedCount: children.length, sessionIds: [meta.sessionId, ...children] };
}

/** Resolve uncertainty from real process liveness, never from an elapsed-time guess. */
export function reconcileCommandDeliveries(sessionId) {
  const live = readLiveState(sessionId);
  for (const command of readSessionCommands(sessionId).commands) {
    if (command.status !== "dispatching" || live?.status === "queued") continue;
    const workerAlive = live?.pid && isPidAlive(live.pid);
    if (!workerAlive && (command.ownerPid && !isPidAlive(command.ownerPid) || live?.clientMessageId === command.clientMessageId && live.pid && !isPidAlive(live.pid))) {
      appendEvent(sessionId, { type: "command.unknown", clientMessageId: command.clientMessageId, error: "投递进程已退出，结果未确认；不会自动重发" });
    }
  }
}

/** Claim only a contiguous group with the same resolved options. */
export async function drainSessionQueue(sessionId, completedTurnId = "", { resume = false } = {}) {
  const meta = getSessionMeta(sessionId), live = readLiveState(sessionId);
  const queuedMessages = readQueuedMessages(sessionId);
  const journal = readSessionCommands(sessionId);
  if (journal.queuePaused) return { ok: true, paused: true };
  if (journal.commands.some((c) => c.status === "dispatching" && ["send", "resume"].includes(c.commandType))) return { ok: true, dispatching: true };
  if (!canQueueSession(meta) || (completedTurnId && live?.turnId !== completedTurnId)) return { ok: false };
  if (!["completed", "waiting_input"].includes(live?.status) && !(resume && live?.status === "failed") && !(live?.status === "interrupted" && (live.interruptReason === "queue" || journal.commands.length > 0))) return { ok: false };
  const pending = queuedMessages.find((item) => item.clientMessageId && item.queued);
  if (pending) {
    const command = claimSessionCommand(sessionId, pending.clientMessageId);
    if (!command) return { ok: true };
    const result = meta.runMode === "direct" ? startDirectSession({ sessionId, prompt: pending.prompt, attachments: command.content.attachments, ...command.content.options, clientMessageId: pending.clientMessageId })
      : await startWorkerSession({ ...command.content.options, sessionId, prompt: pending.prompt, attachments: command.content.attachments, sessionOptions: pending.options, clientMessageId: pending.clientMessageId, permissionOverrideOnce: command.content.permissionOverrideOnce });
    if (!result.ok) appendEvent(sessionId, { type: "command.rejected", clientMessageId: pending.clientMessageId, error: result.error });
    else if (result.sessionId !== sessionId) appendEvent(sessionId, { type: "command.delivered", clientMessageId: pending.clientMessageId, result: { forkSessionId: result.sessionId } });
    return result;
  }
  if (meta?.runMode === "direct") return { ok: true, empty: true };
  const dispatchId = randomUUID();
  const previous = resolveSessionOptions({}, { existing: meta, live });
  const items = updateQueue(sessionId, (queue) => {
    if (queue.some((item) => item.dispatchId && Date.now() - item.dispatchAtMs < 30_000)) return [];
    const group = [], key = JSON.stringify(queue[0]?.options || previous);
    for (const item of queue) {
      if (JSON.stringify(item.options || previous) !== key) break;
      Object.assign(item, { dispatchId, dispatchAtMs: Date.now() });
      group.push({ ...item });
    }
    return group;
  });
  if (!items.length) return { ok: true, empty: true };
  let result;
  try { result = await startWorkerSession({ sessionId, prompt: items.map((item) => item.prompt).join("\n\n"), sessionOptions: items[0].options || previous }); }
  catch (error) { result = { ok: false, error: error.message }; }
  updateQueue(sessionId, (queue) => {
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].dispatchId === dispatchId) {
      if (result.ok) queue.splice(i, 1);
      else { delete queue[i].dispatchId; delete queue[i].dispatchAtMs; }
    }
  });
  return result;
}

export async function queueSessionMessage({ sessionId, prompt, immediate = false, ...input } = {}) {
  const meta = getSessionMeta(sessionId);
  if (!canQueueSession(meta)) return { ok: false, error: "该会话暂不支持排队" };
  const before = readLiveState(sessionId);
  let options;
  try { options = resolveSessionOptions(input, { existing: meta, live: before }); }
  catch (error) { return { ok: false, error: error.message }; }
  const item = enqueueMessage(sessionId, { prompt, immediate, options });
  const live = readLiveState(sessionId);
  if (immediate && ["starting", "running", "interrupting"].includes(live?.status)) {
    if (before?.turnId !== live.turnId) return { ok: true, item, queuedMessages: readQueuedMessages(sessionId) };
    const interrupted = interruptSession(sessionId, { immediate: true, expectedTurnId: live.turnId });
    if (!interrupted.ok) {
      if (interrupted.turnChanged) return { ok: true, item, queuedMessages: readQueuedMessages(sessionId) };
      removeQueuedMessage(sessionId, item.id);
      return interrupted;
    }
  } else if (["completed", "waiting_input"].includes(live?.status)) await drainSessionQueue(sessionId);
  return { ok: true, item, queuedMessages: readQueuedMessages(sessionId) };
}

const batchTaskIsolation = (task) => task.worktree ? Object.fromEntries(["cwd", "relativeCwd", "worktree", "branch", "base", "baseBranch", "baseCommit", "repoCwd", "workspaceWarning", "workspaceNotice", "mergedAtMs", "cleanedAtMs", "discardedAtMs", "recreatedAtMs"].map((key) => [key, task[key]]).concat([["mode", "worktree"]])) : null;

/** Shared descendants and batch cards must observe the same worktree lifecycle. */
export function persistWorktreeIsolation(worktree, isolation) {
  const batches = new Set();
  for (const meta of Object.values(readSessionsIndex().sessions || {}).filter((s) => s.isolation?.worktree === worktree)) {
    upsertSessionMeta(meta.sessionId, { isolation, cwd: isolation.cwd, workspaceWarning: isolation.workspaceWarning || "", workspaceNotice: isolation.workspaceNotice || "" });
    const live = readLiveState(meta.sessionId);
    if (live) writeLiveState(meta.sessionId, { ...live, isolation, cwd: isolation.cwd });
    if (meta.batchId) batches.add(meta.batchId);
  }
  for (const id of batches) withDirLock(batchPath(id), () => {
    const batch = readJsonSafe(batchPath(id), null);
    if (!batch) return;
    for (const task of batch.tasks || []) if (task.worktree === worktree) Object.assign(task, isolation);
    atomicWriteJson(batchPath(id), batch);
  });
}

function worktreeBusy(worktree) {
  return Object.values(readSessionsIndex().sessions || {}).some((meta) => meta.isolation?.worktree === worktree &&
    isTurnActive(readLiveState(meta.sessionId), meta).active);
}

export function mergeSessionWorktree({ sessionId, confirm = false } = {}) {
  const meta = getSessionMeta(sessionId);
  if (!meta?.isolation?.worktree) return { ok: false, error: "该会话没有 worktree" };
  if (worktreeBusy(meta.isolation.worktree)) return { ok: false, error: "工作树仍有活动会话，请先结束任务再合并" };
  if (meta.isolation.mergedAtMs && meta.isolation.cleanedAtMs && !existsSync(meta.isolation.worktree)) return { ok: true, merged: true, cleaned: true };
  const isolation = { ...meta.isolation };
  const result = mergeWorktree(isolation, meta.title || meta.roleLabel || "会话", confirm);
  if (isolation.mergedAtMs) persistWorktreeIsolation(isolation.worktree, isolation);
  return result;
}

export function cleanupSessionWorktree({ sessionId, force = false } = {}) {
  const meta = getSessionMeta(sessionId);
  if (!meta?.isolation?.worktree) return { ok: false, error: "该会话没有 worktree" };
  if (worktreeBusy(meta.isolation.worktree)) return { ok: false, error: "工作树仍有活动会话，请先结束任务再放弃" };
  if (meta.isolation.cleanedAtMs && !existsSync(meta.isolation.worktree)) return { ok: true, cleaned: true, branchRetained: false };
  const isolation = { ...meta.isolation };
  const result = discardWorktree(isolation, force);
  if (result.cleaned) persistWorktreeIsolation(isolation.worktree, isolation);
  return result;
}

export function cleanupBatchWorktree({ batchId, taskIndex, force = false } = {}) {
  if (typeof batchId !== "string" || !/^[\w-]+$/.test(batchId) || !Number.isInteger(taskIndex)) return { ok: false, error: "批次或任务参数无效" };
  const file = batchPath(batchId), batch = readJsonSafe(file, null), task = batch?.tasks?.[taskIndex];
  if (!task?.worktree) return { ok: false, error: "该任务没有 worktree" };
  if (task.cleanedAtMs && !existsSync(task.worktree)) return { ok: true, cleaned: true, branchRetained: false };
  if (["queued", "starting", "running", "interrupting"].includes(task.state) || worktreeBusy(task.worktree)) return { ok: false, error: "请先结束任务再放弃 worktree" };
  const result = discardWorktree(task, force);
  if (result.cleaned) {
    withDirLock(file, () => {
      const fresh = readJsonSafe(file, null);
      if (fresh?.tasks?.[taskIndex]) { Object.assign(fresh.tasks[taskIndex], task); atomicWriteJson(file, fresh); }
    });
    persistWorktreeIsolation(task.worktree, batchTaskIsolation(task));
  }
  return result;
}

export function listSessions({ provider = "", masterCaller = "", masterSessionId = "", status = "", limit = 25 } = {}) {
  const idx = readSessionsIndex();
  let list = Object.values(idx.sessions || {}).filter((s) => !s.external).map((s) => {
    const live = readLiveState(s.sessionId);
    let st = live?.status || s.status || "completed";
    if (["running", "starting", "interrupting"].includes(st) && live?.runMode !== "direct" && live?.pid && !isWorkerAlive(live.pid, s.sessionId)) {
      st = "failed";
    }
    return {
      ...s,
      ...sessionProject({ ...s, cwd: s.cwd || live?.cwd, repoCwd: s.isolation?.repoCwd || live?.isolation?.repoCwd || s.repoCwd || live?.repoCwd }),
      status: st,
      currentStep: live?.currentStep || null,
      turnStartedAtMs: live?.turnStartedAtMs || s.turnStartedAtMs || null,
      questionInfo: live?.questionInfo || s.questionInfo || null,
    };
  });

  if (provider) {
    const norm = normalizeProvider(provider);
    list = list.filter((s) => s.provider === norm);
  }
  if (masterCaller) list = list.filter((s) => s.masterCaller === masterCaller);
  if (masterSessionId) list = list.filter((s) => s.masterSessionId === masterSessionId);
  if (status) list = list.filter((s) => s.status === status);

  list.sort((a, b) => {
    const ar = ["queued", "starting", "running", "interrupting", "waiting_input"].includes(a.status) ? 1 : 0;
    const br = ["queued", "starting", "running", "interrupting", "waiting_input"].includes(b.status) ? 1 : 0;
    if (ar !== br) return br - ar;
    return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
  });

  return list.slice(0, Math.min(Math.max(Number(limit) || 25, 1), 100));
}
