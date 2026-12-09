/**
 * Unified storage, title counter (lock-compatible with legacy codex-bridge),
 * master-session tracking, tightened two-tier question classification,
 * and incremental byte-offset JSONL event reader.
 */

import { execGit } from "./git.mjs";
import { addUsage } from "./usage-math.mjs";
import { randomUUID } from "node:crypto";
import { resolvePermissionMode } from "./permissions.mjs";
import { normalizeModelProfiles, normalizeProviderModels, validateModelProfiles } from "./model-profiles.mjs";
import {
  appendFileSync, closeSync, existsSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { getDescriptor, PROVIDER_IDS, driversForProtocol } from "../adapters/index.mjs";
import { DISPATCH_DEFAULTS, migrateLineage } from "./dispatch-tree.mjs";
import {
  CUSTOM_PROTOCOLS, normalizeCustomProtocol, legacyDefaultDriver, BRIDGE_ROOT, DIRECT_DIR, STATE_DIR, SESSIONS_FILE, LIVE_DIR, EVENTS_DIR, LOGS_DIR, QUEUE_DIR, ROTATE_BYTES, BATCHES_DIR, WORKSPACES_DIR, MASTERS_DIR, SETTINGS_FILE, HIDDEN_LEGACY_FILE, CUSTOM_PROVIDER_ID_RE, ensureDirs, withDirLock, atomicWriteJson, readJsonSafe, truncateText, isWorkerAlive, configWritePath
} from "./store-base.mjs";
export * from "./store-base.mjs";

export const DEFAULT_SETTINGS = {
  workspaceConflictPolicy: "queue",
  dispatch: { ...DISPATCH_DEFAULTS },
  customProviders: [],
  updater: {
    autoCheck: true,
    autoInstall: false,
  },
  providers: Object.fromEntries(PROVIDER_IDS.map((key) => {
    const { catalog, defaults } = getDescriptor(key);
    return [key, {
      enabled: false,
      modelProfiles: [{ id: "default", alias: "默认", model: catalog.defaultModel, effort: catalog.defaultEffort,
        fast: false, guardrails: structuredClone(defaults.guardrails), permissionMode: defaults.permissionMode }],
      allowMasterOrchestration: true, ...structuredClone(defaults.extraProfileFields),
    }];
  })),
};

function normalizeProfile(src = {}, def = {}) {
  return {
    modelProfiles: normalizeModelProfiles(src, def),
    allowMasterOrchestration: src.allowMasterOrchestration ?? def.allowMasterOrchestration ?? true,
  };
}

// Title counters stored in Clef state directory (migrated from legacy codex-bridge).
export const COUNTERS_FILE = join(STATE_DIR, "title-counters.json");
export const NO_PROJECT = "无";

export const CALLER_PREFIX = {
  claude: "cc",
  codex: "cx",
  antigravity: "ag",
  opencode: "oc",
  pi: "pi",
  dsh: "ds",
  cli: "ab",
  desktop: "dt",
};

export function readSettings(settingsPath = SETTINGS_FILE) {
  const raw = readJsonSafe(settingsPath, null);
  const settings = normalizeSettings(raw);
  if (raw && !PROVIDER_IDS.some((id) => Object.hasOwn(raw.providers?.[id] || {}, "enabled"))) atomicWriteJson(settingsPath, settings, { mode: 0o600 });
  return settings;
}

/** Pure migration, also used to audit existing user settings without writing them. */
export function normalizeSettings(raw) {
  const migrateEnabled = Boolean(raw && !PROVIDER_IDS.some((id) => Object.hasOwn(raw.providers?.[id] || {}, "enabled")));
  const providers = {};
  for (const key of PROVIDER_IDS) {
    const def = DEFAULT_SETTINGS.providers[key];
    const src = raw?.providers?.[key] || {};
    providers[key] = normalizeProfile(src, def);
    providers[key].enabled = migrateEnabled
      ? !getDescriptor(key).experimental || raw.experimentalProviders === true
      : src.enabled === true;
    const descriptor = getDescriptor(key);
    for (const field of Object.keys(descriptor.defaults.extraProfileFields)) {
      providers[key][field] = src[field] ?? structuredClone(def[field]);
    }
    Object.assign(providers[key], descriptor.normalizeProfile?.(src, def));
  }
  const customProviders = (Array.isArray(raw?.customProviders) ? raw.customProviders : [])
    .filter((p) => p && CUSTOM_PROVIDER_ID_RE.test(p.id) && CUSTOM_PROTOCOLS.includes(normalizeCustomProtocol(p.protocol)))
    .map((p) => {
      const protocol = normalizeCustomProtocol(p.protocol);
      const defaultDriver = p.defaultDriver ?? legacyDefaultDriver(p.protocol) ?? "";
      const driverPermission = providers[defaultDriver]?.modelProfiles.find((profile) => profile.id === "default")?.permissionMode;
      const source = { ...p, permissionMode: resolvePermissionMode({ ...p, permissionMode: p.permissionMode || undefined }, driverPermission),
        guardrails: { enabled: p.guardrails?.enabled !== false, text: p.guardrails?.text ?? "" } };
      return {
        id: p.id, name: String(p.name || ""), enabled: p.enabled !== false,
        runMode: p.runMode === "direct" ? "direct" : "cli", protocol, defaultDriver, baseUrl: String(p.baseUrl || ""),
        apiKey: typeof p.apiKey === "string" ? p.apiKey : "",
        modelProfiles: normalizeModelProfiles(source).map((profile) => ({ ...profile, fast: false })), models: normalizeProviderModels(p.models || []),
        ...(typeof p.allowMasterOrchestration === "boolean" ? { allowMasterOrchestration: p.allowMasterOrchestration } : {}),
      };
    });
  for (const custom of customProviders) {
    if (custom.runMode === "direct") continue;
    const drivers = driversForProtocol(custom.protocol).filter((id) => providers[id].enabled);
    if (!custom.defaultDriver) custom.defaultDriver = drivers[0] || "";
    else if (!drivers.includes(custom.defaultDriver)) custom.defaultDriver = "";
  }
  const rawUpdater = raw?.updater && typeof raw.updater === "object" ? raw.updater : {};
  const updater = {
    autoCheck: typeof rawUpdater.autoCheck === "boolean" ? rawUpdater.autoCheck : DEFAULT_SETTINGS.updater.autoCheck,
    autoInstall: typeof rawUpdater.autoInstall === "boolean" ? rawUpdater.autoInstall : DEFAULT_SETTINGS.updater.autoInstall,
  };
  const settings = { workspaceConflictPolicy: raw?.workspaceConflictPolicy === "worktree" ? "worktree" : "queue", dispatch: { ...DISPATCH_DEFAULTS, ...raw?.dispatch }, providers, customProviders, updater };
  return settings;
}

export function sanitizeSettingsForPublic(settings) {
  return {
    ...settings,
    customProviders: (settings.customProviders || []).map(({ apiKey, ...provider }) => ({
      ...provider, hasApiKey: Boolean(apiKey), apiKeyMasked: apiKey ? "••••••••" : "",
    })),
  };
}

function mergeProfile(previous, patch) {
  const next = { ...previous, ...patch };
  if (patch.modelProfiles !== undefined) {
    validateModelProfiles(patch.modelProfiles);
    next.modelProfiles = normalizeModelProfiles(patch, previous);
  } else if (["deep", "standard", "plan", "build", "model", "effort", "permissionMode", "readOnly", "guardrails"].some((key) => Object.hasOwn(patch, key))) {
    const standard = previous.modelProfiles.find((p) => p.id === "default");
    const deep = previous.modelProfiles.find((p) => p.id === "deep") || standard;
    const legacy = { ...patch, permissionMode: resolvePermissionMode(patch, standard.permissionMode), guardrails: { ...standard.guardrails, ...patch.guardrails },
      standard: { model: standard.model, effort: standard.effort, ...patch.standard, ...patch.build },
      deep: { model: deep.model, effort: deep.effort, ...patch.deep, ...patch.plan } };
    for (const tier of ["standard", "deep"]) for (const field of ["model", "effort"]) {
      if (Object.hasOwn(patch, field) && patch[tier]?.[field] === undefined && patch[tier === "deep" ? "plan" : "build"]?.[field] === undefined) legacy[tier][field] = patch[field];
    }
    next.modelProfiles = [...normalizeModelProfiles(legacy), ...previous.modelProfiles.filter((p) => !["default", "deep"].includes(p.id))];
  }
  for (const field of ["deep", "standard", "plan", "build", "model", "effort", "guardrails", "permissionMode", "readOnly", "binPath", "defaultCwd"]) delete next[field];
  if (patch.proxyGuard) next.proxyGuard = { ...previous.proxyGuard, ...patch.proxyGuard };
  return next;
}

export function writeSettings(next, settingsPath = SETTINGS_FILE) {
  const merged = readSettings(settingsPath);
  if (["queue", "worktree"].includes(next?.workspaceConflictPolicy)) merged.workspaceConflictPolicy = next.workspaceConflictPolicy;
  if (next?.dispatch) merged.dispatch = { ...merged.dispatch, ...next.dispatch };
  for (const key of PROVIDER_IDS) {
    const patch = next?.providers?.[key];
    if (patch && typeof patch === "object") merged.providers[key] = mergeProfile(merged.providers[key], patch);
  }
  if (Array.isArray(next?.customProviders)) {
    const old = new Map(merged.customProviders.map((p) => [p.id, p]));
    const ids = new Set();
    merged.customProviders = next.customProviders.map((patch) => {
      const id = patch.id || randomUUID();
      if (!CUSTOM_PROVIDER_ID_RE.test(id) || ids.has(id)) throw new Error("自定义服务商 ID 无效或重复");
      ids.add(id);
      const previous = old.get(id);
      const base = previous || { enabled: true, modelProfiles: normalizeModelProfiles({}) };
      const item = mergeProfile(base, { ...patch, id });
      item.modelProfiles = item.modelProfiles.map((profile) => ({ ...profile, fast: false }));
      item.models = normalizeProviderModels(item.models || []);
      if (patch.allowMasterOrchestration === null) delete item.allowMasterOrchestration;
      item.protocol = normalizeCustomProtocol(item.protocol);
      item.runMode = item.runMode === "direct" ? "direct" : "cli";
      const drivers = driversForProtocol(item.protocol).filter((id) => merged.providers[id].enabled);
      item.defaultDriver = patch.defaultDriver ?? previous?.defaultDriver ?? drivers[0] ?? "";
      if (!CUSTOM_PROTOCOLS.includes(item.protocol)) throw new Error("无效的服务商协议");
      if (item.runMode === "cli" && (typeof item.defaultDriver !== "string" || (item.defaultDriver && !drivers.includes(item.defaultDriver)))) {
        throw new Error("驱动 CLI 与服务商协议不匹配或尚未启用；请在 Clef 设置 → 执行端中开启");
      }
      item.apiKey = typeof patch.apiKey === "string" && patch.apiKey !== "" ? patch.apiKey : previous?.apiKey || "";
      delete item.hasApiKey; delete item.apiKeyMasked;
      return item;
    });
  }
  if (next?.updater && typeof next.updater === "object") {
    merged.updater = {
      autoCheck: typeof next.updater.autoCheck === "boolean" ? next.updater.autoCheck : merged.updater.autoCheck,
      autoInstall: typeof next.updater.autoInstall === "boolean" ? next.updater.autoInstall : merged.updater.autoInstall,
    };
  }
  for (const custom of merged.customProviders) if (custom.defaultDriver && !merged.providers[custom.defaultDriver]?.enabled) custom.defaultDriver = "";
  atomicWriteJson(settingsPath, merged, { mode: 0o600 });
  return readSettings(settingsPath);
}

/** Git repo name (worktree-aware) or folder name; "无" for scratch/temp/home. */
// The session list resolves a project name per row on every poll; spawning git each time blocked the
// monitor for seconds, so names are cached per folder for a few minutes.
const PROJECT_NAME_TTL_MS = 5 * 60 * 1000;
const projectNameCache = new Map();
export function projectInfo(cwd) {
  if (!cwd) return { name: NO_PROJECT, root: "", exists: false };
  const dir = resolvePath(cwd);
  const now = Date.now();
  const hit = projectNameCache.get(dir);
  if (hit && now - hit.checkedAt < 30_000) return hit.info;
  const exists = existsSync(dir);
  const info = !exists ? { name: fallbackProjectName(dir), root: dir, exists: false }
    : hit?.info.exists && now - hit.at < PROJECT_NAME_TTL_MS ? hit.info : resolveProjectInfo(dir);
  if (projectNameCache.size > 2000) projectNameCache.clear();
  projectNameCache.set(dir, { info, at: info === hit?.info ? hit.at : now, checkedAt: now });
  return info;
}
export function projectName(cwd) { return projectInfo(cwd).name; }

function resolveProjectInfo(dir) {
  try {
    const common = execGit(["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    if (common) {
      const root = basename(common) === ".git" ? dirname(common) : common;
      return { name: basename(root), root, exists: true };
    }
  } catch {}
  return { name: fallbackProjectName(dir), root: dir, exists: true };
}
function fallbackProjectName(dir) {
  const home = homedir();
  const noProject =
    dir === home ||
    dir === "/" ||
    dir.includes("/Library/Application Support/Claude/scratch-workspaces/") ||
    dir.includes("/.gemini/antigravity/scratch") ||
    dir.startsWith(join(home, "Documents", "Codex")) ||
    /^\/(private\/)?(tmp|var\/folders)(\/|$)/.test(dir);
  return noProject ? NO_PROJECT : basename(dir) || NO_PROJECT;
}

export function mmdd() {
  const d = new Date();
  return String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
}

export function counterKey(masterSessionId, masterTitle, fallbackCaller = "cli") {
  const sid = String(masterSessionId || "").trim();
  if (sid) return sid;
  const title = String(masterTitle || "").replace(/\s+/g, " ").trim();
  if (title) return `title:${title}`;
  return `caller:${fallbackCaller}:${mmdd()}`;
}

/** Reserve next sequential number using the exact same lock & file as legacy codex-bridge. */
export function reserveTitleNumber(key) {
  return withDirLock(COUNTERS_FILE, () => {
    const counters = readJsonSafe(COUNTERS_FILE, {});
    const n = (Number(counters[key]) || 0) + 1;
    counters[key] = n;
    try {
      const tmp = `${COUNTERS_FILE}.tmp`;
      writeFileSync(tmp, JSON.stringify(counters, null, 2), "utf8");
      renameSync(tmp, COUNTERS_FILE);
    } catch {}
    return n;
  });
}

export function formatSessionTitle({ caller = "cli", cwd = "", masterTitle = "", prompt = "", n = 1, project = "" }) {
  const prefix = CALLER_PREFIX[caller] || "ab";
  const proj = (project || "").trim() || projectName(cwd);
  const cleanMaster = String(masterTitle || "").replace(/\s+/g, " ").trim();
  const fallbackTopic = String(prompt || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 20);
  const topic = cleanMaster || fallbackTopic || "会话";
  return `${prefix}${mmdd()}｜${proj}｜${topic}（${n}）`;
}

// ---------------------------------------------------------------------------
// Sessions Index & Live State
// ---------------------------------------------------------------------------

export function readSessionsIndex() {
  const index = readJsonSafe(SESSIONS_FILE, { sessions: {} });
  return { ...index, sessions: Object.fromEntries(Object.entries(index.sessions || {}).map(([id, session]) => [id, migrateLineage(session, index.sessions)])) };
}

export function getSessionMeta(sessionId) {
  const idx = readSessionsIndex();
  return Object.hasOwn(idx.sessions || {}, sessionId) ? idx.sessions[sessionId] : null;
}

export function findSessionByNativeId(nativeId) {
  if (!nativeId) return null;
  const idx = readSessionsIndex();
  for (const s of Object.values(idx.sessions || {})) {
    if (s.sessionId === nativeId || s.nativeSessionId === nativeId) return s;
  }
  return null;
}

export function upsertSessionMeta(sessionId, patch, { expectedTurnId } = {}) {
  ensureDirs();
  return withDirLock(SESSIONS_FILE, () => {
    const idx = readSessionsIndex();
    if (!idx.sessions) idx.sessions = {};
    const prev = idx.sessions[sessionId] || { sessionId, createdAtMs: Date.now() };
    if (expectedTurnId && ((prev.activeTurnId && prev.activeTurnId !== expectedTurnId) ||
        (readLiveState(sessionId)?.turnId && readLiveState(sessionId).turnId !== expectedTurnId))) return prev;
    const live = readLiveState(sessionId);
    const next = { ...prev, ...patch, sessionId, updatedAtMs: Date.now() };
    if (expectedTurnId && live?.turnId === expectedTurnId && live.status === "interrupting" && ["starting", "running"].includes(next.status)) next.status = "interrupting";
    idx.sessions[sessionId] = next;
    atomicWriteJson(SESSIONS_FILE, idx);
    return next;
  });
}

export function livePath(sessionId) {
  return join(LIVE_DIR, `${sessionId}.json`);
}

export function eventsPath(sessionId) {
  return join(EVENTS_DIR, `${sessionId}.jsonl`);
}

export function logPath(sessionId) {
  return join(LOGS_DIR, `${sessionId}.log`);
}

export function batchPath(batchId) {
  return join(BATCHES_DIR, `${String(batchId).replace(/[^\w-]/g, "")}.json`);
}

export function readLiveState(sessionId) {
  return readJsonSafe(livePath(sessionId), null);
}

export function isTurnActive(live, meta) {
  if (live?.status === "queued") return { active: true, status: "queued", pid: null };
  const now = Date.now();
  if (["starting", "running", "interrupting"].includes(live?.status)) {
    const active = live.runMode === "direct" ? true : live.pid ? isWorkerAlive(live.pid, live.sessionId || meta?.sessionId) : now - (live.updatedAtMs || live.turnStartedAtMs || 0) < 30_000;
    return { active, status: live.status, pid: live.pid || null };
  }
  return { active: meta?.status === "starting" && now - (meta.updatedAtMs || meta.turnStartedAtMs || 0) < 30_000 && live?.turnId !== meta.activeTurnId, status: "starting" };
}

/** Mark only the delivered turn, after acquiring its live lock. */
export function markQuestionDelivered(sessionId, turnId) {
  return withDirLock(livePath(sessionId), () => {
    const live = readLiveState(sessionId);
    if (!turnId || live?.turnId !== turnId || live.status !== "waiting_input" || !live.questionInfo) return null;
    if (!live.questionInfo.deliveredAtMs) {
      live.questionInfo = { ...live.questionInfo, deliveredAtMs: Date.now() };
      writeLiveState(sessionId, live, { locked: true });
    }
    return live.questionInfo;
  });
}

export function userDecisionNotice(meta) {
  const decision = meta?.userDecision;
  return decision ? `用户已在 Clef 中对该问题作出选择：${decision.choice === "其它" ? `其它：${decision.text}` : decision.text || decision.choice}（已按用户选择续接）` : "";
}

export function writeLiveState(sessionId, data, { expectedTurnId = data.turnId, allowNewTurn = false, locked = false } = {}) {
  ensureDirs();
  const write = () => {
    const current = readLiveState(sessionId);
    if (!allowNewTurn && expectedTurnId && current?.turnId && current.turnId !== expectedTurnId) return false;
    // Late stream flushes must not turn an interrupt request back into "running".
    const status = current?.turnId === data.turnId && current?.status === "interrupting" &&
      ["starting", "running"].includes(data.status) ? "interrupting" : data.status;
    const interrupt = current && current.turnId === data.turnId && current.interruptReason ? { interruptReason: current.interruptReason } : {};
    atomicWriteJson(livePath(sessionId), { ...interrupt, ...data, status, updatedAtMs: Date.now() });
    return true;
  };
  return locked ? write() : withDirLock(livePath(sessionId), write);
}

/** Strip OSC (including clipboard and proprietary commands), retaining SGR/text. */
export function stripTerminalOsc(text) {
  return String(text).replace(/(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g, "");
}

export function sanitizeTerminalValue(value) {
  if (typeof value === "string") return stripTerminalOsc(value);
  if (Array.isArray(value)) return value.map(sanitizeTerminalValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeTerminalValue(v)]));
  return value;
}

function appendRotating(file, text) {
  withDirLock(file, () => {
    let size = 0;
    try { size = statSync(file).size; } catch {}
    if (size && size + Buffer.byteLength(text) > ROTATE_BYTES) renameSync(file, `${file}.old`);
    appendFileSync(file, text, "utf8");
  });
}

export function appendLog(sessionId, text) {
  ensureDirs();
  const safe = stripTerminalOsc(text);
  // Split abnormally long output so a single write cannot bypass the size cap.
  for (let i = 0; i < safe.length; i += ROTATE_BYTES / 4) appendRotating(logPath(sessionId), safe.slice(i, i + ROTATE_BYTES / 4));
}

export function appendEvent(sessionId, evt) {
  ensureDirs();
  appendRotating(eventsPath(sessionId), JSON.stringify(sanitizeTerminalValue({ ts: Date.now(), ...evt })) + "\n");
}

export function isPlatformMaster(session) {
  return session?.sessionRole === "master" && session?.masterSessionId === session?.sessionId;
}

export function canQueueSession(session) {
  return Boolean(session && session.runMode !== "direct" && !session.readonlyNative && (!session.masterSessionId || isPlatformMaster(session)));
}

export function queuePath(sessionId) {
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(sessionId)) throw new Error("无效的 sessionId");
  return join(QUEUE_DIR, `${sessionId}.json`);
}

export function readQueuedMessages(sessionId) {
  return readJsonSafe(queuePath(sessionId), []);
}

export function updateQueue(sessionId, fn) {
  const file = queuePath(sessionId);
  return withDirLock(file, () => {
    const queue = readQueuedMessages(sessionId);
    const result = fn(queue);
    atomicWriteJson(file, queue);
    return result;
  });
}

export function enqueueMessage(sessionId, { prompt, immediate = false, options } = {}) {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 200_000) throw new Error("排队消息不能为空或超过 200000 字");
  return updateQueue(sessionId, (queue) => {
    if (queue.length >= 20) throw new Error("最多可排队 20 条消息");
    const item = { id: randomUUID(), prompt, immediate: immediate === true, ...(options ? { options } : {}), createdAtMs: Date.now() };
    queue.push(item);
    return item;
  });
}

export function removeQueuedMessage(sessionId, id) {
  return updateQueue(sessionId, (queue) => {
    const index = queue.findIndex((item) => item.id === id);
    if (index < 0) return false;
    if (queue[index].dispatchId && Date.now() - queue[index].dispatchAtMs < 30_000) throw new Error("消息正在发送，暂时无法撤回");
    queue.splice(index, 1);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Master-session association tracking (for "当前会话" tab & agent-watch mod)
// ---------------------------------------------------------------------------

function safeMasterFile(masterSessionId) {
  const safe = String(masterSessionId || "").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  return join(MASTERS_DIR, `${safe}.json`);
}

export function trackMasterAssociation(masterSessionId, { sessionId, batchId, cwd, masterTitle } = {}) {
  if (!masterSessionId) return;
  ensureDirs();
  const fp = safeMasterFile(masterSessionId);
  withDirLock(fp, () => {
    const cur = readJsonSafe(fp, { masterSessionId, masterTitle: "", cwd: "", sessionIds: [], batchIds: [], updatedAtMs: 0 });
    if (masterTitle) cur.masterTitle = masterTitle;
    if (cwd) cur.cwd = cwd;
    if (sessionId && !cur.sessionIds.includes(sessionId)) cur.sessionIds.push(sessionId);
    if (batchId && !cur.batchIds.includes(batchId)) cur.batchIds.push(batchId);
    cur.updatedAtMs = Date.now();
    atomicWriteJson(fp, cur);
  });
}

export function readMasterAssociation(masterSessionId) {
  if (!masterSessionId) return null;
  return readJsonSafe(safeMasterFile(masterSessionId), null);
}

export function readHiddenLegacySet() {
  const arr = readJsonSafe(HIDDEN_LEGACY_FILE, []);
  return new Set(Array.isArray(arr) ? arr : []);
}

export function hideLegacySession(id) {
  if (!id) return;
  ensureDirs();
  withDirLock(HIDDEN_LEGACY_FILE, () => {
    const arr = readJsonSafe(HIDDEN_LEGACY_FILE, []);
    const set = new Set(Array.isArray(arr) ? arr : []);
    set.add(id);
    atomicWriteJson(HIDDEN_LEGACY_FILE, [...set]);
  });
}

export function deleteBridgeSession(sessionId) {
  ensureDirs();
  const live = readLiveState(sessionId);
  const meta = getSessionMeta(sessionId);
  if (isTurnActive(live, meta).active || hasPendingWorktree(meta)) return false;
  for (const file of readdirSync(WORKSPACES_DIR).filter((f) => f.endsWith(".json"))) {
    const path = join(WORKSPACES_DIR, file);
    withDirLock(path, () => {
      const ledger = readJsonSafe(path, null);
      if (!ledger) return;
      ledger.active = (ledger.active || []).filter((item) => item.sessionId !== sessionId);
      ledger.queue = (ledger.queue || []).filter((item) => item.sessionId !== sessionId);
      atomicWriteJson(path, ledger, { mode: 0o600 });
    });
  }
  let removed = false;
  withDirLock(SESSIONS_FILE, () => {
    const idx = readSessionsIndex();
    if (idx.sessions && idx.sessions[sessionId]) {
      delete idx.sessions[sessionId];
      atomicWriteJson(SESSIONS_FILE, idx);
      removed = true;
    }
  });
  const nativeSessionId = meta?.nativeSessionId || live?.nativeSessionId;
  try { if ((meta?.provider || live?.provider) === "codex" && nativeSessionId) {
    const home = process.env.CLEF_CODEX_HOME || process.env.BRIDGE_CODEX_HOME || join(BRIDGE_ROOT, "codex-home");
    for (const dir of ["sessions", "archived_sessions"]) {
      const root = join(home, dir);
      if (!existsSync(root)) continue;
      if (configWritePath(root) === configWritePath(join(process.env.CODEX_HOME || join(homedir(), ".codex"), dir))) continue;
      for (const file of readdirSync(root, { recursive: true })) {
        if (basename(file).startsWith("rollout-") && basename(file).endsWith(`-${nativeSessionId}.jsonl`)) {
          try { rmSync(join(root, file)); } catch {}
        }
      }
    }
  } } catch {}
  for (const fp of [join(DIRECT_DIR, `${sessionId}.json`), livePath(sessionId), eventsPath(sessionId), `${eventsPath(sessionId)}.old`, logPath(sessionId), `${logPath(sessionId)}.old`, queuePath(sessionId)]) {
    try { rmSync(fp, { force: true }); } catch {}
  }
  try {
    for (const f of readdirSync(MASTERS_DIR)) {
      if (!f.endsWith(".json")) continue;
      const fp = join(MASTERS_DIR, f);
      const m = readJsonSafe(fp, null);
      if (m && Array.isArray(m.sessionIds) && m.sessionIds.includes(sessionId)) {
        m.sessionIds = m.sessionIds.filter((x) => x !== sessionId);
        atomicWriteJson(fp, m);
      }
    }
  } catch {}
  return removed;
}

export const hasPendingWorktree = (meta) => Boolean(meta?.isolation?.worktree && !meta.isolation.cleanedAtMs &&
  (existsSync(meta.isolation.worktree) || (meta.isolation.repoCwd && existsSync(meta.isolation.repoCwd))));

// ---------------------------------------------------------------------------
// Tightened Two-Tier Question & Risk Classification (Final Message Only)
// ---------------------------------------------------------------------------

const HIGH_RISK_RE = new RegExp(
  [
    "\\brm\\s+-[a-z]*[rf]",
    "\\brm\\b.{0,30}(删除|文件|目录|重要|配置|migration|schema)",
    "删除.{0,16}(重要|核心|目录|文件|数据|表|分支|配置|代码)",
    "\\bdrop\\s+(table|database|schema)\\b",
    "\\btruncate\\s+table\\b",
    "git\\s+reset\\s+--hard",
    "git\\s+push\\s+(--force|-f)\\b",
    "git\\s+clean\\s+-[a-z]*f",
    "清空(数据|库|表|目录)",
    "不可逆|破坏性|生产环境|全局凭据|密钥|覆盖主分支|强制推送",
    "\\bsudo\\b",
  ].join("|"),
  "i"
);

function cleanQuestionBody(body) {
  const text = body.replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
  if (!/^[{\[]/.test(text)) return text;
  return text.replace(/"(?:question|options|impact|risk)"\s*:/g, "")
    .replace(/[{}\[\]"]/g, "").replace(/\\n/g, "\n").replace(/\\"/g, '"')
    .replace(/^[\s,]+|[\s,]+$/g, "").trim();
}

function recoverQuestionBody(body) {
  const decode = (value = "") => {
    try { return JSON.parse(`"${value}"`); }
    catch { return value.replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\\\/g, "\\"); }
  };
  const question = body.match(/"question"\s*:\s*"([\s\S]*?)"\s*(?:,\s*"(?:options|impact|risk)"|\s*})/);
  const options = body.match(/"options"\s*:\s*\[([\s\S]*?)\]/);
  const impact = body.match(/"impact"\s*:\s*"([\s\S]*?)"\s*(?:,\s*"(?:question|options|risk)"|\s*})/);
  return {
    question: question ? decode(question[1]) : cleanQuestionBody(body),
    options: options ? [...options[1].matchAll(/"((?:\\.|[^"\\])*)"/g)].map((match) => decode(match[1])) : [],
    impact: impact ? decode(impact[1]) : "",
    risk: body.match(/"risk"\s*:\s*"([^"]*)"/i)?.[1],
  };
}

/**
 * Inspect ONLY the final message of a completed turn to determine if the worker
 * stopped to ask a question, and classify its risk conservatively:
 *   - Unknown risk defaults to "high"
 *   - High-risk keywords only upgrade to "high", never downgrade "high" to "normal"
 */
export function classifyFinalMessageQuestion(finalText, deniedActions = []) {
  const text = String(finalText || "").trim();
  const hasDenied = Array.isArray(deniedActions) && deniedActions.length > 0;

  // 1. Explicit structured <agent_bridge_question risk="normal|high">...</agent_bridge_question>
  const tagMatch = [...text.matchAll(/<agent_bridge_question(?:\s+[^>]*)?>([\s\S]*?)<\/agent_bridge_question>/gi)].at(-1);
  if (tagMatch) {
    const attributes = tagMatch[0].slice(0, tagMatch[0].indexOf(">"));
    const declaredRisk = attributes.match(/\srisk\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)?.slice(1).find((value) => value !== undefined) || "";
    const rawBody = tagMatch[1].trim();
    let parsed = null;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      parsed = recoverQuestionBody(rawBody);
    }
    const question = String(parsed?.question || cleanQuestionBody(rawBody) || "等待主会话确认").trim();
    const options = Array.isArray(parsed?.options) ? parsed.options.map((x) => String(x)) : [];
    const impact = String(parsed?.impact || "").trim();
    const bodyRisk = parsed?.risk;

    // Conservative monotonic rule: unknown -> high; high-risk keywords only upgrade
    let riskLevel = declaredRisk === "normal" && (bodyRisk === undefined || bodyRisk === "normal") ? "normal" : "high";
    if (HIGH_RISK_RE.test(`${question} ${options.join(" ")} ${impact}`) || hasDenied) {
      riskLevel = "high";
    }
    return {
      waitingInput: true,
      riskLevel,
      question,
      options,
      impact,
      recommendedAction: riskLevel === "normal" ? "auto_answer_by_master" : "ask_user_first",
    };
  }

  // Report prose and permission-denial records are not requests for user input.
  // Only the bridge protocol tag can pause a completed turn for a decision.
  return {
    waitingInput: false,
    riskLevel: null,
    question: "",
    options: [],
    impact: "",
    recommendedAction: null,
  };
}

// ---------------------------------------------------------------------------
// Incremental Byte-Offset Reader for state/events/<sessionId>.jsonl
// ---------------------------------------------------------------------------

const eventsCache = new Map();
const EVENTS_CACHE_MAX = 80;
const READ_CHUNK = 256 * 1024;

function applyBridgeEvent(entry, ev) {
  const ts = typeof ev.ts === "number" ? ev.ts : Date.now();
  const turnId = ev.turnId || `turn-${entry.totalTurns || 1}`;

  const ensureTurn = (id) => {
    let t = entry.turnById.get(id);
    if (!t) {
      entry.totalTurns += 1;
      t = {
        turnId: id,
        index: entry.totalTurns,
        status: "running",
        startedAtMs: ts,
        completedAtMs: null,
        lastActivityAtMs: ts,
        durationMs: null,
        userMessage: "",
        latestMessage: "",
        finalMessage: "",
        deniedActions: [],
        questionInfo: null,
        steps: [],
      };
      entry.turns.push(t);
      entry.turnById.set(id, t);
    }
    t.lastActivityAtMs = ts;
    return t;
  };

  if (ev.type === "turn_start") {
    const t = ensureTurn(turnId);
    t.status = "running";
    t.startedAtMs = ts;
    for (const key of ["provider", "runId", "runTitle", "workflowStage", "label", "roleLabel", "taskTitle", "taskIntent", "masterSessionId", "parentSessionId", "rootSessionId", "modelProfileId", "modelProfileAlias", "modelTier", "model", "effort", "requestedModel", "requestedEffort", "permissionMode", "fast"]) {
      if (Object.hasOwn(ev, key)) t[key] = ev[key];
    }
    if (ev.prompt) t.userMessage = truncateText(ev.prompt, 6000);
    return;
  }

  const t = ensureTurn(turnId);

  if (ev.type === "thinking") {
    const txt = truncateText(ev.text || "", 1500);
    t.steps.push({
      id: ev.id || `r-${t.steps.length}`,
      kind: "reasoning",
      label: "思考分析",
      detail: txt,
      completedAtMs: ts,
      status: ev.status || "completed",
    });
    return;
  }

  if (ev.type === "action") {
    const id = ev.id || `a-${t.steps.length}`;
    const existing = t.steps.find((s) => s.id === id);
    const stepData = {
      id,
      kind: ev.kind || "toolCall",
      label: ev.label || ev.kind || "执行动作",
      detail: truncateText(ev.detail || "", 6000),
      outputPreview: truncateText(ev.output || "", 1500),
      exitCode: ev.exitCode ?? null,
      denied: Boolean(ev.denied),
      durationMs: ev.durationMs ?? null,
      startedAtMs: ev.startedAtMs || existing?.startedAtMs || ts,
      completedAtMs: ev.status === "completed" || ev.status === "error" || ev.denied ? ts : existing?.completedAtMs || null,
      status: ev.status || "completed",
    };
    if (existing) {
      Object.assign(existing, stepData);
    } else {
      t.steps.push(stepData);
      if (stepData.kind === "commandExecution") entry.totalCommands += 1;
      if (stepData.kind === "fileChange") entry.totalFilesChanged += 1;
    }
    if (stepData.denied) {
      t.deniedActions.push({ label: stepData.label, detail: stepData.detail, output: stepData.outputPreview });
    }
    return;
  }

  if (ev.type === "message") {
    const txt = truncateText(ev.text || "", 20000);
    if (!txt) return;
    t.latestMessage = txt;
    if (ev.phase === "final") t.finalMessage = txt;
    t.steps.push({
      id: ev.id || `m-${t.steps.length}`,
      kind: "agentMessage",
      label: ev.phase === "commentary" ? "阶段说明" : "回复内容",
      detail: txt,
      phase: ev.phase === "final" ? "final_answer" : ev.phase || "commentary",
      completedAtMs: ts,
      status: "completed",
    });
    return;
  }

  if (ev.type === "error") {
    t.steps.push({
      id: ev.id || `err-${t.steps.length}`,
      kind: "error",
      label: "执行异常",
      detail: truncateText(ev.message || "", 3000),
      completedAtMs: ts,
      status: "error",
    });
    return;
  }

  if (ev.type === "turn_complete") {
    if (ev.resolved && !t.resolvedAtMs) {
      t.sourceStatus = t.status;
      t.sourceCompletedAtMs = t.completedAtMs;
      t.sourceDurationMs = t.durationMs;
      t.resolvedAtMs = ts;
    }
    t.status = ev.status || "completed";
    t.stopCause = ev.stopCause || null;
    t.completedAtMs = ts;
    t.durationMs = ev.durationMs ?? (t.startedAtMs ? Math.max(0, ts - t.startedAtMs) : null);
    if (ev.finalMessage) {
      t.finalMessage = truncateText(ev.finalMessage, 20000);
      t.latestMessage = t.finalMessage;
    } else if (!t.finalMessage && t.latestMessage) {
      t.finalMessage = t.latestMessage;
    }
    if (Array.isArray(ev.deniedActions) && ev.deniedActions.length) {
      for (const d of ev.deniedActions) {
        const label = d.command || d.tool_input?.command || d.display_name || d.tool_name || d.action || "未知操作";
        t.deniedActions.push(d);
        if (!t.steps.some((s) => s.denied && s.detail === label)) {
          t.steps.push({
            id: `denied-${t.steps.length}`,
            kind: "deniedAction",
            label: `被拒绝的操作: ${truncateText(label, 90)}`,
            detail: label,
            denied: true,
            completedAtMs: ts,
            status: "denied",
          });
        }
      }
    }
    if (ev.resolved) {
      t.questionInfo = null;
    } else if (ev.questionInfo?.waitingInput) {
      t.questionInfo = ev.questionInfo;
    }
    if (ev.usage) {
      const prov = t.provider || ev.provider || entry.provider || "";
      t.usage = prov === "direct" ? ev.usage : getDescriptor(prov)?.normalizeUsage?.(ev.usage) || null;
      t.rawUsage = ev.usage;
      const merged = getDescriptor(prov)?.mergeUsage?.({ usage: entry.usage }, ev.usage);
      if (prov === "direct") { t.usage = ev.usage; entry.usage = addUsage(entry.usage, ev.usage); }
      else if (merged?.usage) entry.usage = merged.usage;
    }
  }
}

export function parseBridgeEventsIncremental(filePath, provider = "", { allTurns = false } = {}) {
  const empty = { turns: [], totalTurns: 0, totalCommands: 0, totalFilesChanged: 0, fileSize: 0, usage: null };
  if (!filePath || !existsSync(filePath)) return empty;

  let st;
  try {
    st = statSync(filePath);
  } catch {
    return empty;
  }

  let entry = eventsCache.get(filePath);
  if (entry && entry.ino === st.ino && entry.offset === st.size && entry.mtimeMs === st.mtimeMs && (!provider || entry.provider === provider)) {
    return {
      turns: allTurns ? entry.turns : entry.turns.slice(-20),
      totalTurns: entry.totalTurns,
      totalCommands: entry.totalCommands,
      totalFilesChanged: entry.totalFilesChanged,
      fileSize: entry.offset,
      usage: entry.usage || null,
    };
  }

  if (!entry || entry.ino !== st.ino || st.size < entry.offset || (provider && entry.provider !== provider)) {
    entry = {
      ino: st.ino,
      offset: 0,
      mtimeMs: 0,
      provider: provider || "",
      remainder: "",
      decoder: new StringDecoder("utf8"),
      turns: [],
      turnById: new Map(),
      totalTurns: 0,
      totalCommands: 0,
      totalFilesChanged: 0,
      usage: null,
    };
  }

  if (st.size > entry.offset) {
    let fd = null;
    try {
      fd = openSync(filePath, "r");
      const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, st.size - entry.offset));
      let pos = entry.offset;
      while (pos < st.size) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, st.size - pos), pos);
        if (n <= 0) break;
        pos += n;
        const text = entry.remainder + entry.decoder.write(buf.subarray(0, n));
        const lastNl = text.lastIndexOf("\n");
        if (lastNl === -1) {
          entry.remainder = text;
          continue;
        }
        const block = text.slice(0, lastNl);
        entry.remainder = text.slice(lastNl + 1);
        for (const line of block.split("\n")) {
          if (!line.trim()) continue;
          try {
            applyBridgeEvent(entry, JSON.parse(line));
          } catch {}
        }
      }
      if (entry.remainder && entry.remainder.trim().endsWith("}")) {
        try {
          applyBridgeEvent(entry, JSON.parse(entry.remainder));
          entry.remainder = "";
        } catch {}
      }
      entry.offset = pos;
      entry.mtimeMs = st.mtimeMs;
    } catch {
      // ignore transient partial reads
    } finally {
      if (fd !== null) {
        try { closeSync(fd); } catch {}
      }
    }
  } else {
    entry.mtimeMs = st.mtimeMs;
  }

  if (eventsCache.has(filePath)) eventsCache.delete(filePath);
  eventsCache.set(filePath, entry);
  if (eventsCache.size > EVENTS_CACHE_MAX) {
    const oldest = eventsCache.keys().next().value;
    if (oldest !== undefined) eventsCache.delete(oldest);
  }

  return {
    turns: allTurns ? entry.turns : entry.turns.slice(-20),
    totalTurns: entry.totalTurns,
    totalCommands: entry.totalCommands,
    totalFilesChanged: entry.totalFilesChanged,
    fileSize: entry.offset,
    usage: entry.usage || null,
  };
}
