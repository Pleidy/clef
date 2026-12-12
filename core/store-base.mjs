/** Registry-independent files and paths shared by adapters and settings. */
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync, readFileSync, realpathSync, lstatSync, readlinkSync
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { isWorkerExecPid } from "./process-tree.mjs";

export const APP_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_ROOT = process.env.CLEF_HOME || join(homedir(), ".clef");
export const BRIDGE_ROOT = DATA_ROOT;
export const STATE_DIR = join(BRIDGE_ROOT, "state");
export const SESSIONS_FILE = join(STATE_DIR, "sessions.json");
export const RUNS_FILE = join(STATE_DIR, "runs.json");
export const LIVE_DIR = join(STATE_DIR, "live");
export const EVENTS_DIR = join(STATE_DIR, "events");
export const DIRECT_DIR = join(STATE_DIR, "direct");
export const LOGS_DIR = join(STATE_DIR, "logs");
export const QUEUE_DIR = join(STATE_DIR, "queue");
export const JOBS_DIR = join(STATE_DIR, "jobs");
export const ROTATE_BYTES = 10 * 1024 * 1024;
export const BATCHES_DIR = join(STATE_DIR, "batches");
export const WORKTREES_DIR = join(STATE_DIR, "worktrees");
export const WORKSPACES_DIR = join(STATE_DIR, "workspaces");
export const workspaceLedgerPath = (worktreeRoot) => join(WORKSPACES_DIR, `${createHash("sha256").update(worktreeRoot).digest("hex").slice(0, 24)}.json`);
export const MASTERS_DIR = join(STATE_DIR, "masters");
export const EMPTY_MCP_FILE = join(STATE_DIR, "empty-mcp.json");
export const MASTER_MCP_FILE = join(STATE_DIR, "master-mcp.json");
export const SETTINGS_FILE = join(STATE_DIR, "settings.json");
export const HIDDEN_LEGACY_FILE = join(STATE_DIR, "hidden-legacy.json");
export const UPDATE_LOCK_FILE = join(STATE_DIR, "update.lock");

// MCP launchers may replace, rather than inherit, their parent's environment.
// Keep routing/ownership and explicitly configured CLI locations; never keys.
export const CLEF_MCP_ENV_VARS = [
  "CLEF_HOME", "AGENT_BRIDGE_PORT", "AGENT_BRIDGE_CALLER", "AGENT_BRIDGE_ROLE", "AGENT_BRIDGE_MASTER", "AGENT_BRIDGE_MASTER_SESSION", "AGENT_BRIDGE_SESSION",
  "CLEF_SESSION_ID", "CLEF_ROOT_ID", "CLEF_TURN_ID", "CLEF_SESSION_HOST", "CLEF_HOST_GENERATION", "CLEF_READ_ONLY", "CLEF_WORKTREE_PATH", "CLEF_REPO_PATH",
  "CLEF_PS_BIN", "CLEF_NODE_PATH", "CLEF_CODEX_BIN", "CLEF_CLAUDE_BIN", "CLEF_OPENCODE_BIN", "CLEF_AGY_BIN", "CLEF_PI_BIN", "CLEF_DSH_BIN",
  "CLEF_CODEX_HOME", "BRIDGE_CODEX_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR", "DSH_HOME",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "TMPDIR", "CLEF_UPDATER_DISABLED",
];
export const clefMcpEnv = (env = process.env) => Object.fromEntries(CLEF_MCP_ENV_VARS.filter((key) => typeof env[key] === "string" && env[key] !== "").map((key) => [key, env[key]]));


export const CUSTOM_PROVIDER_TEMPLATES = [{
  id: "deepseek", name: "DeepSeek", protocol: "anthropic", baseUrl: "https://api.deepseek.com/anthropic",
  models: ["deepseek-v4-pro", "deepseek-flash"], defaultDriver: "claude", apiKey: "",
  deep: { model: "deepseek-v4-pro", effort: "" }, standard: { model: "deepseek-flash", effort: "" },
}];

export const CUSTOM_PROTOCOLS = ["anthropic", "openai-responses", "openai-chat"];
export const normalizeCustomProtocol = (protocol) => protocol === "openai" ? "openai-responses" : protocol;
export const legacyDefaultDriver = (protocol) => protocol === "anthropic" ? "claude" : normalizeCustomProtocol(protocol) === "openai-responses" ? "codex" : "";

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

export function anthropicHeaders(config) {
  const auth = config.credentialType === "bearer" ? { Authorization: "Bearer " + config.apiKey } : { "x-api-key": config.apiKey };
  return { ...auth, "anthropic-version": "2023-06-01" };
}

export function normalizeProviderBaseUrl(value, protocol = "") {
  const base = validateProviderBaseUrl(value);
  // Claude Code appends /v1/messages itself. Keep the gateway's path prefix.
  if (protocol === "anthropic") {
    const url = new URL(base);
    url.pathname = url.pathname.replace(/\/v1(?:\/(?:messages|models))?$/i, "");
    return url.href.replace(/\/+$/, "");
  }
  if (["openai-responses", "openai-chat"].includes(normalizeCustomProtocol(protocol)) && !/\/v1$/i.test(base)) return `${base}/v1`;
  return base;
}


export function ensureDirs() {
  for (const d of [STATE_DIR, LIVE_DIR, EVENTS_DIR, DIRECT_DIR, LOGS_DIR, QUEUE_DIR, JOBS_DIR, BATCHES_DIR, WORKSPACES_DIR, MASTERS_DIR]) {
    mkdirSync(d, { recursive: true });
  }
  if (!existsSync(EMPTY_MCP_FILE)) {
    writeFileSync(EMPTY_MCP_FILE, '{"mcpServers":{}}\n', "utf8");
  }
}

/** Cross-process directory lock; age alone cannot evict a live writer. */
export function withDirLock(targetFile, fn) {
  const lock = `${targetFile}.lock`;
  const ownerFile = join(lock, "owner");
  mkdirSync(dirname(targetFile), { recursive: true });
  for (let i = 0; i < 480; i++) {
    try {
      mkdirSync(lock);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10000) {
          const owner = readJsonSafe(ownerFile, null);
          if (!owner || !isPidAlive(owner)) {
            if (owner !== null) unlinkSync(ownerFile);
            rmdirSync(lock);
          }
        }
      } catch {}
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      continue;
    }
    try { writeFileSync(ownerFile, String(process.pid), { flag: "wx" }); return fn(); }
    finally { try { if (readJsonSafe(ownerFile, null) === process.pid) unlinkSync(ownerFile); rmdirSync(lock); } catch {} }
  }
  throw new Error(`等待文件锁超时：${targetFile}`);
}

export function atomicWriteJson(filePath, obj, { mode } = {}) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`;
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

/** Resolve existing configuration links before replacing their target. */
export function configWritePath(file) {
  try { return realpathSync(file); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  try {
    if (lstatSync(file).isSymbolicLink()) {
      const target = configWritePath(resolvePath(dirname(file), readlinkSync(file)));
      mkdirSync(dirname(target), { recursive: true });
      return target;
    }
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const parent = configWritePath(dirname(file));
  return join(parent, basename(file));
}


export function ensureMasterMcpFile(caller = "claude", nodePath = process.execPath, targetPath = MASTER_MCP_FILE) {
  ensureDirs();
  const mcpServerPath = join(APP_ROOT, "mcp", "server.mjs");
  const cfg = {
    mcpServers: {
      clef: {
        command: nodePath,
        args: [mcpServerPath],
        env: {
          ...clefMcpEnv({ CLEF_HOME: process.env.CLEF_HOME, AGENT_BRIDGE_PORT: process.env.AGENT_BRIDGE_PORT }),
          AGENT_BRIDGE_CALLER: caller,
        },
      },
    },
  };
  atomicWriteJson(targetPath, cfg, { mode: 0o600 });
  return targetPath;
}

/** Worker MCP config contains only provider/role; identity is inherited from its CLI process. */
export function workerMcpConfig(caller) {
  return { command: process.execPath, args: [join(APP_ROOT, "mcp", "server.mjs")], env: { ...clefMcpEnv({ CLEF_HOME: process.env.CLEF_HOME, AGENT_BRIDGE_PORT: process.env.AGENT_BRIDGE_PORT }), AGENT_BRIDGE_CALLER: caller, AGENT_BRIDGE_ROLE: "worker" } };
}
export function ensureWorkerMcpFile(caller) {
  ensureDirs();
  const target = join(STATE_DIR, `worker-${caller}-mcp.json`);
  atomicWriteJson(target, { mcpServers: { clef: workerMcpConfig(caller) } }, { mode: 0o600 });
  return target;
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
  } catch (e) {
    return e?.code === "EPERM";
  }
}

const workerAliveCache = new Map();
export function isWorkerAlive(pid, sessionId) {
  if (!isPidAlive(pid)) { workerAliveCache.delete(pid); return false; }
  const cached = workerAliveCache.get(pid), now = Date.now();
  if (cached && cached.sessionId === sessionId && now - cached.at < 5000) return cached.alive;
  const alive = isWorkerExecPid(pid, undefined, sessionId);
  if (workerAliveCache.size >= 1024) workerAliveCache.delete(workerAliveCache.keys().next().value);
  workerAliveCache.set(pid, { sessionId, at: now, alive });
  return alive;
}

export function workerSilenceNotice(live, now = Date.now()) {
  const minutes = Math.floor((now - (live?.updatedAtMs || live?.turnStartedAtMs || now)) / 60_000);
  return ["running", "starting", "interrupting"].includes(live?.status) && minutes >= 10 ? `已 ${minutes} 分钟无输出` : "";
}

/** Marks a Claude skill file written by Clef; files without it are the user's own. */
export const AGENT_SKILL_MARKER = "<!-- clef:generated -->";
