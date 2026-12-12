import { subscriptionProviders } from "./native-profile.mjs";
/**
 * Unified storage, title counter (lock-compatible with legacy codex-bridge),
 * master-session tracking, tightened two-tier question classification,
 * and incremental byte-offset JSONL event reader.
 */

import { execGit } from "./git.mjs";
import { collectTurnImages, finishThinking, projectThinking } from "./session-content.mjs";
import { addUsage } from "./usage-math.mjs";
import { EDITOR_IDS } from "./editors.mjs";
import { deleteCheckpoints } from "./checkpoints.mjs";
import { deleteSessionAttachments } from "./attachments.mjs";
import { randomUUID } from "node:crypto";
import { normalizeSessionPermissions, resolvePermissionMode } from "./permissions.mjs";
import { EventEmitter } from "node:events";
export const sessionChanges = new EventEmitter();
import { normalizeModelProfiles, normalizeProviderModels, validateModelProfiles } from "./model-profiles.mjs";
import { validateProviderNetwork } from "./provider-network.mjs";
import {
  appendFileSync, closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { getDescriptor, PROVIDER_IDS, driversForProtocol } from "../adapters/index.mjs";
import { DISPATCH_DEFAULTS, migrateLineage } from "./dispatch-tree.mjs";
import {
  CUSTOM_PROTOCOLS, normalizeCustomProtocol, legacyDefaultDriver, DATA_ROOT, BRIDGE_ROOT, DIRECT_DIR, STATE_DIR, SESSIONS_FILE, LIVE_DIR, EVENTS_DIR, LOGS_DIR, QUEUE_DIR, ROTATE_BYTES, BATCHES_DIR, WORKSPACES_DIR, MASTERS_DIR, SETTINGS_FILE, HIDDEN_LEGACY_FILE, CUSTOM_PROVIDER_ID_RE, ensureDirs, withDirLock, atomicWriteJson, readJsonSafe, truncateText, isWorkerAlive, configWritePath
} from "./store-base.mjs";
export * from "./store-base.mjs";

export const DEFAULT_SETTINGS = {
  permissionVersion: 3,
  workspaceConflictPolicy: "queue",
  dispatch: { ...DISPATCH_DEFAULTS },
  customProviders: [],
  notificationsEnabled: true,
  residentSessions: { enabled: true, idleMinutes: 10, maxSessions: 8 },
  updater: {
    autoCheck: true,
    autoInstall: false,
  },
  providers: Object.fromEntries(PROVIDER_IDS.map((key) => {
    const { catalog, defaults } = getDescriptor(key);
    return [key, {
      enabled: false,
      modelProfiles: [{ id: "default", alias: "默认", model: catalog.defaultModel, effort: catalog.defaultEffort,
        fast: false, guardrails: structuredClone(defaults.guardrails), permissionMode: resolvePermissionMode({ permissionMode: defaults.permissionMode }) }],
      authMode: "native_env", allowMasterOrchestration: true, ...structuredClone(defaults.extraProfileFields),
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
  "claude-desktop": "cc",
  "claude-cli": "cc",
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
  if (raw && (raw.permissionVersion !== 3 || !PROVIDER_IDS.some((id) => Object.hasOwn(raw.providers?.[id] || {}, "enabled")))) atomicWriteJson(settingsPath, settings, { mode: 0o600 });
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
    providers[key].authMode = subscriptionProviders.includes(key) && src.authMode === "oauth" ? "oauth" : "native_env";
    if (key === "claude") providers[key].environmentSource = ["cli", "cc-switch-desktop"].includes(src.environmentSource) ? src.environmentSource : "auto";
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
        id: p.id, name: String(p.name || ""), enabled: p.enabled !== false, residentSession: p.residentSession !== false,
        runMode: p.runMode === "direct" ? "direct" : "cli", protocol, defaultDriver, baseUrl: String(p.baseUrl || ""),
        ...(protocol === "anthropic" && ["bearer", "api-key"].includes(p.credentialType) ? { credentialType: p.credentialType } : {}),
        apiKey: typeof p.apiKey === "string" ? p.apiKey : "",
        network: validateProviderNetwork(p.network),
        ...(protocol === "anthropic" ? { modelMap: Object.fromEntries(["haiku", "sonnet", "opus"].map((tier) => [tier, p.modelMap?.[tier] || ""])) } : {}),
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
  const residentSessions = { enabled: raw?.residentSessions?.enabled !== false, idleMinutes: Number(raw?.residentSessions?.idleMinutes) > 0 ? Number(raw.residentSessions.idleMinutes) : 10,
    maxSessions: Number.isInteger(raw?.residentSessions?.maxSessions) && raw.residentSessions.maxSessions > 0 ? raw.residentSessions.maxSessions : 8 };
  const onboarding = raw?.onboarding ? { completedAt: raw.onboarding.completedAt ?? null, integrationSkippedAt: raw.onboarding.integrationSkippedAt ?? null,
    promptedTargets: raw.onboarding.promptedTargets || [] } : raw ? undefined : { completedAt: null, integrationSkippedAt: null, promptedTargets: [] };
  const settings = { permissionVersion: 3, onboarding, workspaceConflictPolicy: raw?.workspaceConflictPolicy === "worktree" ? "worktree" : "queue", dispatch: { ...DISPATCH_DEFAULTS, ...raw?.dispatch }, providers, customProviders, updater, residentSessions, notificationsEnabled: raw?.notificationsEnabled !== false };
  if (EDITOR_IDS.includes(raw?.defaultEditor)) settings.defaultEditor = raw.defaultEditor;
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
  if (next?.onboarding) merged.onboarding = { ...merged.onboarding, ...next.onboarding };
  if (EDITOR_IDS.includes(next?.defaultEditor)) merged.defaultEditor = next.defaultEditor;
  if (typeof next?.notificationsEnabled === "boolean") merged.notificationsEnabled = next.notificationsEnabled;
  if (next?.residentSessions) merged.residentSessions = { ...merged.residentSessions, ...next.residentSessions };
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
      item.network = validateProviderNetwork(item.network);
      if (item.protocol !== "anthropic") delete item.modelMap;
      if (item.protocol !== "anthropic" || !item.credentialType) delete item.credentialType;
      else if (!["bearer", "api-key"].includes(item.credentialType)) throw new Error("无效的认证方式");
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

export function sessionProject({ cwd, repoCwd, noProject, projectName: explicitName }, info = projectInfo(repoCwd || cwd)) {
  const root = info.root;
  if (noProject || !root || root.split("/").includes(".agent-bridge") || (!explicitName && (!info.git && (!info.exists || info.name === NO_PROJECT) || isScratchProject(root)))) {
    return { projectKey: "", projectLabel: "" };
  }
  return { projectKey: root.toLowerCase(), projectLabel: info.git ? info.name : explicitName || info.name };
}

function resolveProjectInfo(dir) {
  try {
    const [top, common] = execGit(["-C", dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim().split("\n");
    if (common) {
      const root = realpathSync.native(basename(common) === ".git" ? dirname(common) : top);
      const name = basename(root);
      const actualName = process.platform === "darwin" ? readdirSync(dirname(root)).find((entry) => entry.toLowerCase() === name.toLowerCase()) : name;
      return { name: actualName || name, root, exists: true, git: true };
    }
  } catch {}
  return { name: fallbackProjectName(dir), root: dir, exists: true };
}
function isScratchProject(dir) {
  const scratch = join(DATA_ROOT, "scratch");
  return dir === scratch || dir.startsWith(scratch + "/") ||
    dir.includes("/Library/Application Support/Claude/scratch-workspaces/") ||
    dir.includes("/.gemini/antigravity/scratch") ||
    dir.startsWith(join(homedir(), "Documents", "Codex"));
}

function fallbackProjectName(dir) {
  const noProject = dir === homedir() || dir === "/" || isScratchProject(dir) ||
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

export function formatWorkerTitle(label, prompt) {
  return String(label || "").trim() || [...String(prompt || "").replace(/\s+/g, " ").trim()].slice(0, 20).join("") || "会话";
}

// ---------------------------------------------------------------------------
// Sessions Index & Live State
// ---------------------------------------------------------------------------

export function readSessionsIndex() {
  const index = readJsonSafe(SESSIONS_FILE, { sessions: {} });
  return { ...index, permissionVersion: 3, sessions: Object.fromEntries(Object.entries(index.sessions || {}).map(([id, session]) => [id, normalizeSessionPermissions(migrateLineage(session, index.sessions))])) };
}

export function getSessionMeta(sessionId) {
  const idx = readSessionsIndex();
  return Object.hasOwn(idx.sessions || {}, sessionId) ? idx.sessions[sessionId] : null;
}

export function findSessionByNativeId(nativeId) {
  if (!nativeId) return null;
  const idx = readSessionsIndex();
  let external = null;
  for (const s of Object.values(idx.sessions || {})) {
    if (s.sessionId !== nativeId && s.nativeSessionId !== nativeId) continue;
    if (!s.external) return s;
    external ||= s;
  }
  return external;
}

export function upsertSessionMeta(sessionId, patch, { expectedTurnId, externalMaster } = {}) {
  ensureDirs();
  return withDirLock(SESSIONS_FILE, () => {
    const idx = readSessionsIndex();
    if (!idx.sessions) idx.sessions = {};
    const prev = idx.sessions[sessionId] || { sessionId, createdAtMs: Date.now() };
    if (expectedTurnId && ((prev.activeTurnId && prev.activeTurnId !== expectedTurnId) ||
        (readLiveState(sessionId)?.turnId && readLiveState(sessionId).turnId !== expectedTurnId))) return prev;
    const live = readLiveState(sessionId);
    const next = normalizeSessionPermissions({ ...prev, ...patch, permissionVersion: 3, sessionId, updatedAtMs: Date.now() });
    if (expectedTurnId && live?.turnId === expectedTurnId && live.status === "interrupting" && ["starting", "running"].includes(next.status)) next.status = "interrupting";
    if (next.manualTitle) next.title = next.manualTitle;
    else if (next.autoTitle) next.title = next.autoTitle;
    if (isPlatformMaster(next) && (next.manualTitle || next.autoTitle)) next.masterTitle = next.title;
    if (externalMaster && !Object.hasOwn(idx.sessions, externalMaster.sessionId)) {
      idx.sessions[externalMaster.sessionId] = { ...externalMaster, createdAtMs: next.createdAtMs, updatedAtMs: next.updatedAtMs };
    }
    idx.sessions[sessionId] = next;
    atomicWriteJson(SESSIONS_FILE, idx);
    return next;
  });
}

export function renameSession(sessionId, title) {
  if (typeof title !== "string" || title.length > 200) throw Error("标题必须是 200 字符以内的文本");
  const meta = getSessionMeta(sessionId);
  if (!meta) throw Error("会话不存在");
  const autoTitle = meta.autoTitle || (!meta.manualTitle ? meta.title : "") || "新聊天";
  return upsertSessionMeta(sessionId, { autoTitle, manualTitle: title.trim() || null, title: title.trim() || autoTitle });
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
  return normalizeSessionPermissions(readJsonSafe(livePath(sessionId), null));
}

export function isTurnActive(live, meta) {
  if (live?.status === "queued") return { active: true, status: "queued", pid: null };
  const now = Date.now();
  if (["starting", "running", "interrupting"].includes(live?.status) || live?.status === "waiting_input" && live.questionInfo?.nativeInteraction) {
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

const commandJournals = new Set();
function appendRotating(file, text, { events = false } = {}) {
  withDirLock(file, () => {
    let size = 0;
    try { size = statSync(file).size; } catch {}
    if (size && size + Buffer.byteLength(text) > ROTATE_BYTES) {
      // v2 is the durable command journal. A cold worker must also recognize a
      // command accepted by another process before applying legacy rotation.
      if (events && !commandJournals.has(file) && readFileSync(file, "utf8").includes('"type":"command.')) commandJournals.add(file);
      if (!commandJournals.has(file)) renameSync(file, `${file}.old`);
    }
    appendFileSync(file, text, "utf8");
  });
}

export function appendLog(sessionId, text) {
  ensureDirs();
  const safe = stripTerminalOsc(text);
  const timestamp = new Date().toISOString();
  // Split abnormally long output so a single write cannot bypass the size cap.
  for (let i = 0; i < safe.length; i += ROTATE_BYTES / 4) {
    const chunk = safe.slice(i, i + ROTATE_BYTES / 4);
    appendRotating(logPath(sessionId), `[${timestamp}] ${chunk}${chunk.endsWith("\n") ? "" : "\n"}`);
  }
}

export function appendEvent(sessionId, evt) {
  ensureDirs();
  const file = eventsPath(sessionId);
  if (evt.type?.startsWith("command.")) commandJournals.add(file);
  const record = { ts: Date.now(), ...evt };
  const attention = (evt.type === "turn_complete" && ["completed", "waiting_input"].includes(evt.status) || evt.type === "approval.requested" && !evt.automatic) &&
    !isWorkerSession(getSessionMeta(sessionId));
  const records = attention ? [record, { ts: record.ts, type: "session.attention", turnId: evt.turnId, reason: evt.type === "approval.requested" ? evt.interaction ? "waiting_input" : "approval" : evt.status }] : [record];
  appendRotating(file, records.map((item) => JSON.stringify(sanitizeTerminalValue(item))).join("\n") + "\n", { events: true });
  sessionChanges.emit("change", sessionId);
}

export function isPlatformMaster(session) {
  return session?.sessionRole === "master" && session?.masterSessionId === session?.sessionId;
}

export function isWorkerSession(session) {
  return Boolean(session && session.sessionRole !== "master" && session.masterSessionId !== session.sessionId &&
    (session.sessionRole === "worker" || session.masterSessionId));
}

export function canQueueSession(session) {
  return Boolean(session && !session.external && !session.readonlyNative && !session.legacy);
}

export function readSessionCommands(sessionId) {
  return parseBridgeEventsIncremental(eventsPath(sessionId), "", { allTurns: true });
}

/** A durable claim precedes transport IO. A claimed command is never automatically retried. */
export function claimSessionCommand(sessionId, clientMessageId) {
  return withDirLock(`${eventsPath(sessionId)}.commands`, () => {
    const command = readSessionCommands(sessionId).commands?.find((c) => c.clientMessageId === clientMessageId);
    if (command?.status !== "accepted") return null;
    appendEvent(sessionId, { type: "command.dispatching", clientMessageId, ownerPid: process.pid });
    return command;
  });
}

export function queuePath(sessionId) {
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(sessionId)) throw new Error("无效的 sessionId");
  return join(QUEUE_DIR, `${sessionId}.json`);
}

export function readQueuedMessages(sessionId) {
  const journal = readSessionCommands(sessionId);
  const commands = (journal.commands || []).filter((c) => c.commandType === "send" && c.status === "accepted" && !c.content.inject)
    .map((c) => ({ id: c.clientMessageId, clientMessageId: c.clientMessageId, prompt: c.content.prompt, attachments: c.content.attachments || [], options: c.content.sessionOptions, queued: c.content.queued, immediate: c.immediate, createdAtMs: c.ts, priority: c.priority || 0 }));
  return [...readJsonSafe(queuePath(sessionId), []), ...commands].sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.createdAtMs - b.createdAtMs);
}

export function updateQueue(sessionId, fn) {
  const file = queuePath(sessionId);
  return withDirLock(file, () => {
    const queue = readJsonSafe(file, []);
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
  if (meta && !meta.external) {
    try { deleteSessionAttachments(meta); } catch { return false; }
  }
  if (!meta?.external) {
    deleteCheckpoints(sessionId);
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
  }
  let removed = false;
  withDirLock(SESSIONS_FILE, () => {
    const idx = readSessionsIndex();
    if (idx.sessions && idx.sessions[sessionId]) {
      if (meta?.external && Object.values(idx.sessions).some((s) => s.sessionId !== sessionId && s.masterSessionId === sessionId)) return;
      delete idx.sessions[sessionId];
      atomicWriteJson(SESSIONS_FILE, idx);
      removed = true;
    }
  });
  if (meta?.external && !removed) return false;
  const nativeSessionId = meta?.nativeSessionId || live?.nativeSessionId;
  try { if (!meta?.external && (meta?.provider || live?.provider) === "codex" && nativeSessionId) {
    const home = process.env.CLEF_CODEX_HOME || process.env.BRIDGE_CODEX_HOME || join(BRIDGE_ROOT, "codex-home");
    for (const dir of ["sessions", "archived_sessions", "api-key/sessions", "api-key/archived_sessions"]) {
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
  const content = (value, limit) => entry.fullContent ? String(value || "") : truncateText(value || "", limit);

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

  if (ev.type === "session.attention") { entry.attention = { turnId, reason: ev.reason, atMs: ts }; return; }
  if (ev.type === "turn.result_delivered") {
    const turn = entry.turnById.get(turnId);
    if (turn) turn.resultDeliveredAtMs ||= ts;
    (entry.resultDeliveries ||= new Map()).set(turnId, ts);
    return;
  }
  if (ev.type === "project.converted") return;
  if (ev.type === "turn.snapshot") { Object.assign(ensureTurn(turnId), ev.turn); return; }
  if (ev.type === "turn.git") { const turn = entry.turnById.get(turnId); if (turn) turn.gitReceipt = ev.receipt; return; }
  if (ev.type === "view.rewound") { for (const id of ev.hiddenTurnIds || []) { const turn = entry.turnById.get(id); if (turn && !turn.hidden) { turn.hidden = true; entry.totalTurns--; } } return; }
  if (ev.type === "checkpoint.restored") { for (const id of ev.turnIds || []) { const turn = entry.turnById.get(id); if (turn) turn.changesRestored = true; } return; }
  if (ev.type === "context.compacted") { entry.compactions ||= []; entry.compactions.push({ afterTurnId: ev.afterTurnId, ts }); return; }
  if (ev.type.startsWith("context.") || ev.type === "session.forked") return;
  if (ev.type === "queue.paused" || ev.type === "queue.resumed") {
    entry.queuePaused = ev.type === "queue.paused";
    return;
  }
  if (ev.type.startsWith("command.")) {
    const id = ev.clientMessageId;
    if (!id) return;
    if (ev.type === "command.accepted") {
      if (entry.commands.has(id)) return;
      const command = { clientMessageId: id, commandType: ev.commandType, content: ev.content || {}, ts, status: "accepted" };
      if (command.content.immediate) command.priority = ts;
      entry.commands.set(id, command);
      if (["send", "resume"].includes(command.commandType)) {
        entry.queuePaused = false;
        if (command.content.resumeQueue) return;
        if (command.content.retryOf) {
          const previous = entry.turns.find((turn) => turn.clientMessageId === command.content.retryOf) || entry.turns.flatMap((turn) => turn.injections || []).find((item) => item.clientMessageId === command.content.retryOf);
          if (previous) previous.supersededBy = id;
        }
        if (command.content.inject) {
          const active = entry.turns.find((turn) => turn.turnId === command.content.injectTurnId);
          if (active) { active.injections ||= []; active.injections.push({ clientMessageId: id, text: command.content.prompt || "", attachments: command.content.attachments || [], status: "accepted", ts }); }
          return;
        }
        const t = ensureTurn(`command-${id}`);
        Object.assign(t, { clientMessageId: id, commandType: command.commandType, status: "pending", deliveryStatus: "accepted", userMessage: command.content.prompt || "", attachments: command.content.attachments || [], queued: command.content.queued === true,
          permissionOverrideOnce: command.content.permissionOverrideOnce === true, retryTurnId: command.content.retryTurnId });
      } else if (command.commandType === "stop") entry.queuePaused = true;
      return;
    }
    const command = entry.commands.get(id);
    if (!command) return;
    command.status = ev.type.slice("command.".length);
    if (ev.ownerPid) command.ownerPid = ev.ownerPid;
    command.error = ev.error || "";
    if (ev.result) command.result = ev.result;
    if (command.content.inject) {
      const injection = entry.turns.flatMap((turn) => turn.injections || []).find((item) => item.clientMessageId === id);
      if (injection) { injection.status = command.status; injection.error = command.error; }
    }
    const t = entry.turns.find((turn) => turn.clientMessageId === id);
    if (t) {
      t.deliveryStatus = command.status;
      if (command.status === "dispatching") { t.status = "starting"; t.queued = false; }
      if (command.status === "delivered" && ["pending", "starting"].includes(t.status)) t.status = ev.result?.forkSessionId ? "completed" : "running";
      if (["rejected", "unknown"].includes(command.status)) { t.status = ev.result?.stopped ? "interrupted" : command.status; t.stoppedBeforeDelivery = ev.result?.stopped === true; t.error = command.error; t.queued = false; }
    }
    if (command.status === "delivered") {
      const target = entry.commands.get(command.content.targetId);
      const targetTurn = entry.turns.find((turn) => turn.clientMessageId === command.content.targetId);
      if (command.commandType === "queue-edit" && target) {
        target.content.prompt = command.content.prompt;
        if (targetTurn) targetTurn.userMessage = command.content.prompt;
      }
      if (command.commandType === "queue-remove" && target) {
        target.status = "removed";
        if (targetTurn) targetTurn.status = "removed";
      }
      if (command.commandType === "queue-send-now" && target) { target.priority = ts; target.immediate = true; entry.queuePaused = false; }
      if (command.commandType === "stop") {
        const last = [...entry.turns].reverse().find((turn) => !["pending", "rejected", "removed"].includes(turn.status));
        if (last) last.stoppedDescendants = ev.result?.cascadedCount || 0;
      }
    }
    return;
  }

  if (ev.type === "turn_start") {
    ev = { ...ev, permissionMode: resolvePermissionMode({ permissionMode: ev.permissionMode === "chat" ? undefined : ev.permissionMode }) };
    if (ev.clientMessageId) {
      const pending = entry.turns.find((turn) => turn.clientMessageId === ev.clientMessageId);
      if (pending && pending.turnId !== turnId) { entry.turnById.delete(pending.turnId); pending.turnId = turnId; entry.turnById.set(turnId, pending); }
    }
    const t = ensureTurn(turnId);
    t.status = ev.clientMessageId ? "starting" : "running";
    if (ev.clientMessageId) { t.clientMessageId = ev.clientMessageId; t.queued = false; }
    t.startedAtMs = ts;
    for (const key of ["attachments", "provider", "runId", "runTitle", "workflowStage", "label", "roleLabel", "taskTitle", "taskIntent", "masterSessionId", "parentSessionId", "rootSessionId", "modelProfileId", "modelProfileAlias", "modelTier", "model", "effort", "requestedModel", "requestedEffort", "permissionMode", "permissionOverrideOnce", "fast"]) {
      if (Object.hasOwn(ev, key)) t[key] = ev[key];
    }
    if (ev.prompt) { t.userMessage = content(ev.prompt, 6000); t.originalPrompt = ev.prompt; }
    return;
  }

  if (ev.type.startsWith("host.")) return;
  const t = ensureTurn(turnId);

  if (ev.type === "turn.first_output") { t.firstOutputMs = ev.durationMs; return; }
  if (ev.type === "turn.reconnecting") { t.reconnecting = ev.attempt == null ? null : { attempt: ev.attempt, total: ev.total }; return; }
  if (ev.type === "turn.notice") {
    const { kind, message, fromModel, toModel } = ev;
    const notices = t.notices ||= [], last = notices.at(-1);
    if (!last || last.kind !== kind || last.message !== message || last.fromModel !== fromModel || last.toModel !== toModel) {
      notices.push({ kind, message, ...(fromModel && { fromModel }), ...(toModel && { toModel }) });
    }
    return;
  }

  if (ev.type === "turn.permission") { t.permissionEscalated = ev.permissionEscalated; return; }
  if (ev.type === "turn.native") {
    if (ev.nativeTurnId) {
      t.nativeTurnId = ev.nativeTurnId;
      t.nativeTurnIds ||= [];
      if (!t.nativeTurnIds.includes(ev.nativeTurnId)) t.nativeTurnIds.push(ev.nativeTurnId);
    }
    if (ev.nativeMessageId) t.nativeMessageId = ev.nativeMessageId;
    if (ev.nativeUserMessageId) t.nativeUserMessageId = ev.nativeUserMessageId;
    return;
  }
  if (ev.type === "turn.changes") { t.changes = ev.changes; return; }
  if (ev.type === "approval.requested") {
    t.approvals ||= [];
    if (!t.approvals.some((a) => a.approvalId === ev.approvalId)) t.approvals.push({ ...ev, status: "pending" });
    if (["question", "form"].includes(ev.interaction?.kind)) { t.status = "waiting_input"; t.questionInfo = { nativeInteraction: true, riskLevel: "normal", question: ev.interaction.message }; }
    return;
  }
  if (ev.type === "approval.resolved") {
    t.approvals ||= [];
    const approval = t.approvals.find((a) => a.approvalId === ev.approvalId);
    if (approval) Object.assign(approval, { status: "resolved", decision: ev.decision, answers: ev.answers, reason: ev.reason || approval.reason });
    else if (ev.automatic) t.approvals.push({ ...ev, status: "resolved" });
    if (t.questionInfo?.nativeInteraction && !t.approvals.some((a) => a.status === "pending" && ["question", "form"].includes(a.interaction?.kind))) { t.status = "running"; t.questionInfo = null; }
    return;
  }
  if (ev.type === "interaction.notice") { (t.interactionNotices ||= []).push({ method: ev.method, reason: ev.reason, url: ev.url || "" }); return; }

  if (ev.type === "process.started") { t.status = "running"; t.processStartedAtMs = ts; return; }

  if (ev.type === "thinking.end") { finishThinking(t, ts); return; }
  if (ev.type === "thinking") { projectThinking(t, ev, ts); return; }
  if (ev.type === "action.output" || ev.type === "action.progress") {
    const step = t.steps.find((item) => item.id === ev.id);
    if (!step) return;
    if (ev.type === "action.output") step.liveOutput = ((step.liveOutput || "") + ev.delta).slice(-4000);
    else step.progressMessage = ev.message;
    return;
  }
  if (["action", "action.updated", "message", "plan", "error", "turn_complete"].includes(ev.type)) finishThinking(t, ts, ev.type === "turn_complete");

  if (ev.type === "plan") { t.plan = ev.items; return; }

  if (ev.type === "action" || ev.type === "action.updated") {
    const id = ev.id || `a-${t.steps.length}`;
    const existing = t.steps.find((s) => s.id === id);
    let toolInput = existing?.toolInput;
    try { const parsed = JSON.parse(ev.detail); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) toolInput = parsed; } catch {}
    const output = ev.output || (entry.fullContent && toolInput?.output) || existing?.outputPreview;
    const stepData = {
      toolInput,
      imagePath: ev.imagePath || existing?.imagePath,
      image: ev.image || existing?.image,
      images: ev.images || existing?.images,
      revisedPrompt: ev.revisedPrompt || existing?.revisedPrompt,
      id,
      kind: ev.kind || existing?.kind || "toolCall",
      label: ev.label || existing?.label || ev.kind || "执行动作",
      detail: content(ev.detail ?? existing?.detail, 6000),
      ...(ev.changes && { changes: ev.changes }),
      outputPreview: content(entry.fullContent && output && typeof output !== "string" ? JSON.stringify(output) : output, 1500),
      exitCode: ev.exitCode ?? null,
      denied: Boolean(ev.denied),
      durationMs: ev.durationMs ?? null,
      startedAtMs: existing?.startedAtMs ?? ev.startedAtMs ?? ts,
      completedAtMs: ev.status === "completed" || ev.status === "error" || ev.denied ? ts : existing?.completedAtMs || null,
      status: ev.status || existing?.status || "completed",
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
    const txt = content(ev.text, 20000);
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
      t.finalMessage = content(ev.finalMessage, 20000);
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

function readBridgeEvents(entry, filePath, size, offset) {
  let fd;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, size - offset));
    while (offset < size) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, size - offset), offset);
      if (!n) break;
      offset += n;
      const lines = (entry.remainder + entry.decoder.write(buf.subarray(0, n))).split("\n");
      entry.remainder = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        try { applyBridgeEvent(entry, JSON.parse(line)); } catch {}
      }
    }
    if (entry.remainder.trim().endsWith("}")) {
      try { applyBridgeEvent(entry, JSON.parse(entry.remainder)); entry.remainder = ""; } catch {}
    }
  } catch {
    // A rotation can replace the file between stat and open.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return offset;
}

export function parseBridgeEventsIncremental(filePath, provider = "", { allTurns = false, fullContent = false } = {}) {
  const empty = { commands: [], queuePaused: false, turns: [], totalTurns: 0, totalCommands: 0, totalFilesChanged: 0, fileSize: 0, usage: null };
  if (!filePath) return empty;

  let st, archive;
  try {
    st = statSync(filePath, { throwIfNoEntry: false });
    if (fullContent) archive = statSync(`${filePath}.old`, { throwIfNoEntry: false });
  } catch {
    return empty;
  }
  if (!st && !archive) return empty;
  const ino = st?.ino, size = st?.size || 0, mtimeMs = st?.mtimeMs || 0;
  const archived = archive ? `${archive.ino}:${archive.size}:${archive.mtimeMs}` : "";
  const cacheKey = fullContent ? `${filePath}\0full` : filePath;

  let entry = eventsCache.get(cacheKey);
  if (!entry || entry.ino !== ino || size < entry.offset || (size === entry.offset && mtimeMs !== entry.mtimeMs) || entry.archived !== archived || (provider && entry.provider !== provider)) {
    entry = {
      ino, archived, fullContent,
      offset: 0,
      provider: provider || "",
      remainder: "",
      decoder: new StringDecoder("utf8"),
      turns: [],
      turnById: new Map(), commands: new Map(), queuePaused: false,
      totalTurns: 0,
      totalCommands: 0,
      totalFilesChanged: 0,
      usage: null,
    };
    if (archive?.size) {
      readBridgeEvents(entry, `${filePath}.old`, archive.size, 0);
      entry.remainder = "";
      entry.decoder = new StringDecoder("utf8");
    }
  }
  if (size > entry.offset) entry.offset = readBridgeEvents(entry, filePath, size, entry.offset);
  entry.mtimeMs = mtimeMs;

  eventsCache.delete(cacheKey);
  eventsCache.set(cacheKey, entry);
  if (eventsCache.size > EVENTS_CACHE_MAX) {
    const oldest = eventsCache.keys().next().value;
    if (oldest !== undefined) eventsCache.delete(oldest);
  }

  // Queue intents must not evict the active turn from the recent-history window.
  const turns = allTurns ? entry.turns : [...entry.turns.filter(t => !t.hidden && !t.queued).slice(-20), ...entry.turns.filter(t => !t.hidden && t.queued)].sort((a, b) => a.index - b.index);
  for (const turn of turns) turn.images = collectTurnImages(turn);
  return {
    commands: [...entry.commands.values()], queuePaused: entry.queuePaused, compactions: entry.compactions || [], attention: entry.attention || null, resultDeliveries: entry.resultDeliveries,
    turns,
    totalTurns: entry.totalTurns,
    totalCommands: entry.totalCommands,
    totalFilesChanged: entry.totalFilesChanged,
    fileSize: entry.offset + (archive?.size || 0),
    usage: entry.usage || null,
  };
}
