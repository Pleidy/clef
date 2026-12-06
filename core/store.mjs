/**
 * Unified storage, title counter (lock-compatible with legacy codex-bridge),
 * master-session tracking, tightened two-tier question classification,
 * and incremental byte-offset JSONL event reader.
 */

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolvePermissionMode } from "./permissions.mjs";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";
import { addUsage, normalizeUsage } from "./usage.mjs";

export const APP_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_ROOT = process.env.CLEF_HOME || join(homedir(), ".clef");
export const BRIDGE_ROOT = DATA_ROOT;
export const STATE_DIR = join(BRIDGE_ROOT, "state");
export const SESSIONS_FILE = join(STATE_DIR, "sessions.json");
export const LIVE_DIR = join(STATE_DIR, "live");
export const EVENTS_DIR = join(STATE_DIR, "events");
export const LOGS_DIR = join(STATE_DIR, "logs");
export const BATCHES_DIR = join(STATE_DIR, "batches");
export const WORKTREES_DIR = join(STATE_DIR, "worktrees");
export const MASTERS_DIR = join(STATE_DIR, "masters");
export const EMPTY_MCP_FILE = join(STATE_DIR, "empty-mcp.json");
export const MASTER_MCP_FILE = join(STATE_DIR, "master-mcp.json");
export const SETTINGS_FILE = join(STATE_DIR, "settings.json");
export const HIDDEN_LEGACY_FILE = join(STATE_DIR, "hidden-legacy.json");
export const UPDATE_LOCK_FILE = join(STATE_DIR, "update.lock");

export const DEFAULT_SETTINGS = {
  defaultProvider: "codex",
  customProviders: [],
  updater: {
    autoCheck: true,
    autoInstall: false,
  },
  providers: Object.fromEntries(["codex", "claude", "antigravity"].map((key) => [key, {
    plan: { model: key === "codex" ? "gpt-6.1-sol" : "", effort: key === "codex" ? "max" : "" },
    build: { model: key === "codex" ? "gpt-6.1-sol" : "", effort: key === "codex" ? "max" : "" },
    permissionMode: "auto",
    defaultCwd: "",
    allowMasterOrchestration: true,
    ...(key === "claude" ? {
      authMode: "native_env",
      proxyGuard: { enabled: false, proxyUrl: "http://127.0.0.1:7897", allowedRegions: [], blockedRegions: [] },
    } : {}),
  }])),
};

export const CUSTOM_PROVIDER_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export function validateProviderBaseUrl(value) {
  if (typeof value !== "string" || value.length > 2048) throw new Error("baseUrl 必须是 HTTP(S) URL");
  let url;
  try { url = new URL(value); } catch { throw new Error("baseUrl 必须是 HTTP(S) URL"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("baseUrl 仅接受不含凭据、查询参数或片段的 HTTP(S) URL");
  }
  return url.href.replace(/\/+$/, "");
}

export function normalizeProviderBaseUrl(value, protocol = "") {
  const base = validateProviderBaseUrl(value);
  if (protocol === "openai" && !/\/v1$/i.test(base)) return `${base}/v1`;
  return base;
}

function normalizeProfile(src = {}, def = {}) {
  const preset = (mode) => ({
    model: typeof src[mode]?.model === "string" ? src[mode].model : typeof src.model === "string" ? src.model : def[mode]?.model ?? "",
    effort: typeof src[mode]?.effort === "string" ? src[mode].effort : typeof src.effort === "string" ? src.effort : def[mode]?.effort ?? "",
  });
  return {
    plan: preset("plan"), build: preset("build"),
    permissionMode: resolvePermissionMode({ permissionMode: src.permissionMode, readOnly: src.readOnly }, def.permissionMode),
    defaultCwd: typeof src.defaultCwd === "string" ? src.defaultCwd : def.defaultCwd ?? "",
    allowMasterOrchestration: typeof src.allowMasterOrchestration === "boolean" ? src.allowMasterOrchestration : def.allowMasterOrchestration !== false,
  };
}

// Title counters stored in Clef state directory (migrated from legacy codex-bridge).
export const COUNTERS_FILE = join(STATE_DIR, "title-counters.json");
export const NO_PROJECT = "无";

export const CALLER_PREFIX = {
  claude: "cc",
  codex: "cx",
  antigravity: "ag",
  cli: "ab",
  desktop: "dt",
};

export function ensureDirs() {
  for (const d of [STATE_DIR, LIVE_DIR, EVENTS_DIR, LOGS_DIR, BATCHES_DIR, WORKTREES_DIR, MASTERS_DIR]) {
    mkdirSync(d, { recursive: true });
  }
  if (!existsSync(EMPTY_MCP_FILE)) {
    writeFileSync(EMPTY_MCP_FILE, '{"mcpServers":{}}\n', "utf8");
  }
}

/** Cross-process directory lock identical to legacy ~/.claude/mcp/codex-mcp/set-title.mjs. */
export function withDirLock(targetFile, fn) {
  const lock = `${targetFile}.lock`;
  mkdirSync(dirname(targetFile), { recursive: true });
  for (let i = 0; i < 200; i++) {
    try {
      mkdirSync(lock);
      try {
        return fn();
      } finally {
        try { rmdirSync(lock); } catch {}
      }
    } catch (e) {
      if (e.code !== "EEXIST") return fn();
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10000) rmdirSync(lock);
      } catch {}
      const until = Date.now() + 25;
      while (Date.now() < until) {}
    }
  }
  return fn();
}

export function atomicWriteJson(filePath, obj, { mode } = {}) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const data = JSON.stringify(obj, null, 2) + "\n";
  try {
    if (typeof mode === "number") {
      writeFileSync(tmp, data, { encoding: "utf8", mode, flag: "wx" });
      chmodSync(tmp, mode);
    } else {
      writeFileSync(tmp, data, "utf8");
    }
    renameSync(tmp, filePath);
    if (typeof mode === "number") chmodSync(filePath, mode);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

export function readSettings(settingsPath = SETTINGS_FILE) {
  const raw = readJsonSafe(settingsPath, null);
  const providers = {};
  for (const key of ["codex", "claude", "antigravity"]) {
    const def = DEFAULT_SETTINGS.providers[key];
    const src = raw?.providers?.[key] || {};
    providers[key] = normalizeProfile(src, def);
    if (key === "claude") {
      providers[key].authMode = src.authMode === "oauth" ? "oauth" : "native_env";
      const guard = src.proxyGuard || {};
      providers[key].proxyGuard = {
        enabled: guard.enabled === true,
        proxyUrl: typeof guard.proxyUrl === "string" ? guard.proxyUrl : def.proxyGuard.proxyUrl,
        allowedRegions: Array.isArray(guard.allowedRegions) ? guard.allowedRegions : [],
        blockedRegions: Array.isArray(guard.blockedRegions) ? guard.blockedRegions : [],
      };
    }
  }
  const customProviders = (Array.isArray(raw?.customProviders) ? raw.customProviders : [])
    .filter((p) => p && CUSTOM_PROVIDER_ID_RE.test(p.id) && ["anthropic", "openai"].includes(p.protocol))
    .map((p) => ({
      id: p.id, name: String(p.name || ""), protocol: p.protocol, baseUrl: String(p.baseUrl || ""),
      apiKey: typeof p.apiKey === "string" ? p.apiKey : "",
      plan: { model: p.plan?.model ?? p.model ?? "", effort: p.plan?.effort ?? p.effort ?? "" },
      build: { model: p.build?.model ?? p.model ?? "", effort: p.build?.effort ?? p.effort ?? "" },
      ...(p.permissionMode || p.readOnly === true ? { permissionMode: resolvePermissionMode(p) } : {}),
      ...(typeof p.defaultCwd === "string" && p.defaultCwd ? { defaultCwd: p.defaultCwd } : {}),
      ...(typeof p.allowMasterOrchestration === "boolean" ? { allowMasterOrchestration: p.allowMasterOrchestration } : {}),
      models: Array.isArray(p.models) ? p.models.filter((m) => typeof m === "string") : [],
    }));
  const dp = ["codex", "claude", "antigravity"].includes(raw?.defaultProvider) ? raw.defaultProvider : DEFAULT_SETTINGS.defaultProvider;
  const rawUpdater = raw?.updater && typeof raw.updater === "object" ? raw.updater : {};
  const updater = {
    autoCheck: typeof rawUpdater.autoCheck === "boolean" ? rawUpdater.autoCheck : DEFAULT_SETTINGS.updater.autoCheck,
    autoInstall: typeof rawUpdater.autoInstall === "boolean" ? rawUpdater.autoInstall : DEFAULT_SETTINGS.updater.autoInstall,
  };
  return { defaultProvider: dp, providers, customProviders, updater };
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
  for (const mode of ["plan", "build"]) {
    next[mode] = { ...previous[mode], ...patch[mode] };
    for (const field of ["model", "effort"]) {
      if (typeof patch[field] === "string" && patch[mode]?.[field] === undefined) next[mode][field] = patch[field];
    }
  }
  next.permissionMode = resolvePermissionMode(patch, previous.permissionMode);
  delete next.model; delete next.effort; delete next.readOnly;
  if (patch.proxyGuard) next.proxyGuard = { ...previous.proxyGuard, ...patch.proxyGuard };
  return next;
}

export function writeSettings(next, settingsPath = SETTINGS_FILE) {
  const merged = readSettings(settingsPath);
  if (["codex", "claude", "antigravity"].includes(next?.defaultProvider)) merged.defaultProvider = next.defaultProvider;
  for (const key of ["codex", "claude", "antigravity"]) {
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
      const base = previous || { plan: { model: "", effort: "" }, build: { model: "", effort: "" } };
      const item = mergeProfile(base, { ...patch, id, permissionMode: patch.permissionMode || previous?.permissionMode });
      if (patch.permissionMode === "" || (!patch.permissionMode && !previous?.permissionMode && patch.readOnly !== true)) delete item.permissionMode;
      if (!item.defaultCwd) delete item.defaultCwd;
      if (patch.allowMasterOrchestration === null) delete item.allowMasterOrchestration;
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
  atomicWriteJson(settingsPath, merged, { mode: 0o600 });
  return readSettings(settingsPath);
}

export function ensureMasterMcpFile(nodePath = process.execPath, targetPath = MASTER_MCP_FILE) {
  ensureDirs();
  const mcpServerPath = join(APP_ROOT, "mcp", "server.mjs");
  const cfg = {
    mcpServers: {
      clef: {
        command: nodePath,
        args: [mcpServerPath],
        env: {
          AGENT_BRIDGE_CALLER: "claude",
        },
      },
    },
  };
  atomicWriteJson(targetPath, cfg, { mode: 0o600 });
  return targetPath;
}

export function readJsonSafe(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function truncateText(text, maxChars = 600) {
  if (typeof text !== "string") return "";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…`;
}

export function isPidAlive(pid) {
  if (!pid || typeof pid !== "number" || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Git repo name (worktree-aware) or folder name; "无" for scratch/temp/home. */
export function projectName(cwd) {
  if (!cwd) return NO_PROJECT;
  const dir = resolvePath(cwd);
  try {
    const common = execFileSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    if (common) return basename(basename(common) === ".git" ? dirname(common) : common);
  } catch {}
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
  return readJsonSafe(SESSIONS_FILE, { sessions: {} });
}

export function getSessionMeta(sessionId) {
  const idx = readSessionsIndex();
  return idx.sessions?.[sessionId] || null;
}

export function findSessionByNativeId(nativeId) {
  if (!nativeId) return null;
  const idx = readSessionsIndex();
  for (const s of Object.values(idx.sessions || {})) {
    if (s.sessionId === nativeId || s.nativeSessionId === nativeId) return s;
  }
  return null;
}

export function upsertSessionMeta(sessionId, patch) {
  ensureDirs();
  return withDirLock(SESSIONS_FILE, () => {
    const idx = readSessionsIndex();
    if (!idx.sessions) idx.sessions = {};
    const prev = idx.sessions[sessionId] || { sessionId, createdAtMs: Date.now() };
    const next = { ...prev, ...patch, sessionId, updatedAtMs: Date.now() };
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

export function writeLiveState(sessionId, data) {
  ensureDirs();
  atomicWriteJson(livePath(sessionId), { ...data, updatedAtMs: Date.now() });
}

export function appendEvent(sessionId, evt) {
  ensureDirs();
  appendFileSync(eventsPath(sessionId), JSON.stringify({ ts: Date.now(), ...evt }) + "\n", "utf8");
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
  let removed = false;
  withDirLock(SESSIONS_FILE, () => {
    const idx = readSessionsIndex();
    if (idx.sessions && idx.sessions[sessionId]) {
      delete idx.sessions[sessionId];
      atomicWriteJson(SESSIONS_FILE, idx);
      removed = true;
    }
  });
  for (const fp of [livePath(sessionId), eventsPath(sessionId), logPath(sessionId)]) {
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

const QUESTION_TAIL_RE = /(请确认|请选择|请决定|请指示|是否继续|是否允许|要不要|需要你确认|等待你确认|待确认|which option|please confirm|how would you like|would you like me to|should i proceed|do you want me to)/i;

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
  const tagMatch = text.match(/<agent_bridge_question(?:\s+risk=["']?(normal|high)["']?)?\s*>([\s\S]*?)<\/agent_bridge_question>/i);
  if (tagMatch) {
    const declaredRisk = (tagMatch[1] || "").toLowerCase();
    const rawBody = tagMatch[2].trim();
    let parsed = null;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      parsed = { question: rawBody };
    }
    const question = String(parsed?.question || rawBody || "").trim();
    const options = Array.isArray(parsed?.options) ? parsed.options.map((x) => String(x)) : [];
    const impact = String(parsed?.impact || "").trim();
    const bodyRisk = String(parsed?.risk || declaredRisk || "").toLowerCase();

    // Conservative monotonic rule: unknown -> high; high-risk keywords only upgrade
    let riskLevel = bodyRisk === "normal" ? "normal" : "high";
    if (HIGH_RISK_RE.test(`${question} ${impact} ${text}`) || hasDenied) {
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

  // 2. Denied operations without completing the task -> always high risk
  if (hasDenied && (!text || QUESTION_TAIL_RE.test(text.slice(-600)))) {
    const deniedSummary = deniedActions
      .map((d) => d.command || d.display_name || d.tool_name || d.action || JSON.stringify(d))
      .join("; ");
    return {
      waitingInput: true,
      riskLevel: "high",
      question: text || `子会话有操作被权限模式拒绝：${deniedSummary}`,
      options: [],
      impact: `被拒绝的操作：${deniedSummary}`,
      recommendedAction: "ask_user_first",
    };
  }

  // 3. Unstructured question at the tail of the final message -> conservative default "high"
  const tail = text.slice(-500);
  if (text && QUESTION_TAIL_RE.test(tail) && (tail.includes("？") || tail.includes("?") || /^\s*([1-9][.)、]|[-*]\s)/m.test(tail))) {
    return {
      waitingInput: true,
      riskLevel: "high",
      question: truncateText(tail, 800),
      options: [],
      impact: HIGH_RISK_RE.test(text) ? "涉及潜在高风险或不可逆操作" : "未明确标注风险等级，按保守策略升级为用户确认",
      recommendedAction: "ask_user_first",
    };
  }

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
      if (entry.turns.length > 50) {
        const dropped = entry.turns.splice(0, entry.turns.length - 30);
        for (const old of dropped) entry.turnById.delete(old.turnId);
      }
    }
    t.lastActivityAtMs = ts;
    return t;
  };

  if (ev.type === "turn_start") {
    const t = ensureTurn(turnId);
    t.status = "running";
    t.startedAtMs = ts;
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
    t.status = ev.status || "completed";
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
    if (ev.questionInfo?.waitingInput) {
      t.questionInfo = ev.questionInfo;
    }
    if (ev.usage) {
      const prov = entry.provider || ev.provider || "";
      if (prov === "codex") {
        entry.usage = normalizeUsage("codex", ev.usage) || entry.usage;
      } else if (prov === "claude") {
        entry.usage = addUsage(entry.usage, normalizeUsage("claude", ev.usage));
      }
    }
  }
}

export function parseBridgeEventsIncremental(filePath, provider = "") {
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
      turns: entry.turns.slice(-20),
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
    turns: entry.turns.slice(-20),
    totalTurns: entry.totalTurns,
    totalCommands: entry.totalCommands,
    totalFilesChanged: entry.totalFilesChanged,
    fileSize: entry.offset,
    usage: entry.usage || null,
  };
}
