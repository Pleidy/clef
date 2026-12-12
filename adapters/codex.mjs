import { contentImages } from "../core/session-content.mjs";
import { CLI_INSTALL } from "../core/cli-install.mjs";
import { readFile } from "node:fs/promises";
/**
 * Codex CLI adapter (`codex exec --json` / `resume` / `fork`) + lossless
 * incremental byte-offset reader for Codex's native rollout JSONL files.
 */

import {
  chmodSync, writeFileSync, copyFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  renameSync,
  readFileSync,
  readSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { parse as parseToml } from "./vendor/smol-toml-1.9.1/parse.js";
import { createHash, randomUUID } from "node:crypto";
import { PERMISSION_MODES, resolvePermissionMode } from "../core/permissions.mjs";
import { APP_ROOT, normalizeProviderBaseUrl, configWritePath, clefMcpEnv } from "../core/store-base.mjs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { BRIDGE_ROOT, truncateText } from "../core/store-base.mjs";
import { quoteShell, resolveCliBin, mcpPathsExist } from "../core/shell.mjs";
import { observeQuota, parseCodexQuota } from "../core/quota-events.mjs";

const userCodexHome = (env = process.env, home = homedir()) => env.CODEX_HOME || join(home, ".codex");
export const BRIDGE_CODEX_HOME = process.env.CLEF_CODEX_HOME || process.env.BRIDGE_CODEX_HOME || join(BRIDGE_ROOT, "codex-home");
export const API_KEY_CODEX_HOME = join(BRIDGE_CODEX_HOME, "api-key");
export function tomlString(value) {
  return JSON.stringify(String(value)).replace(/\u007f/g, "\\u007f").replace(//g, "\\u007f");
}

export function customProviderConfig(provider) {
  const key = `ab_p_${createHash("sha256").update(provider.id).digest("hex").slice(0, 24)}`;
  const field = `model_providers.${key}`;
  const entries = [
    `model_provider=${tomlString(key)}`, `${field}.name=${tomlString(key)}`,
    `${field}.base_url=${tomlString(normalizeProviderBaseUrl(provider.baseUrl, "openai"))}`,
    `${field}.env_key="AGENT_BRIDGE_CUSTOM_API_KEY"`, `${field}.requires_openai_auth=false`, `${field}.wire_api="responses"`,
  ];
  return entries.flatMap((entry) => ["-c", entry]);
}

export const DEFAULT_CODEX_MODEL = "";
export const DEFAULT_CODEX_EFFORT = "";
export const DEFAULT_CODEX_SANDBOX = "workspace-write";

/**
 * Prepare an isolated CODEX_HOME (~/.agent-bridge/codex-home/) that shares ONLY
 * auth.json and config.toml via symlinks, keeping state_5.sqlite, sessions/,
 * hooks, and writer locks completely separate from Codex Desktop (~/.codex/).
 */
export function ensureBridgeCodexHome(env = process.env, home = homedir()) {
  mkdirSync(BRIDGE_CODEX_HOME, { recursive: true });
  const source = userCodexHome(env, home);
  if ([BRIDGE_CODEX_HOME, API_KEY_CODEX_HOME].some((path) => resolve(source) === resolve(path))) return BRIDGE_CODEX_HOME;
  for (const name of ["auth.json", "config.toml"]) {
    const src = resolve(source, name), dst = join(BRIDGE_CODEX_HOME, name);
    try {
      const current = readlinkSync(dst);
      if (resolve(dirname(dst), current) !== src) {
        const temporary = `${dst}.${randomUUID()}`;
        symlinkSync(src, temporary);
        renameSync(temporary, dst);
      }
    } catch (error) {
      if (error.code !== "ENOENT" || !existsSync(src)) continue;
      try { symlinkSync(src, dst); } catch (race) { if (race.code !== "EEXIST") throw race; }
    }
  }
  return BRIDGE_CODEX_HOME;
}

/** API providers inherit portable configuration, MCPs and skills, never ChatGPT
 * credentials or the account's connector cache. Keep the official home intact. */
export function ensureApiKeyCodexHome(nativeSessionId = "", env = process.env) {
  ensureBridgeCodexHome(env);
  const nativeHome = userCodexHome(env);
  mkdirSync(API_KEY_CODEX_HOME, { recursive: true, mode: 0o700 });
  const source = [BRIDGE_CODEX_HOME, nativeHome].find((home) => existsSync(join(home, "config.toml")));
  const config = source ? readFileSync(join(source, "config.toml"), "utf8") : "";
  // Set the flag inside its table; a top-level dotted key would conflict with
  // an existing [features] table. Other features and all user MCPs are retained.
  let inFeatures = false, foundFeatures = false;
  const lines = config.split("\n").filter((line) => {
    if (/^\s*\[/.test(line)) { inFeatures = /^\s*\[features\]\s*(?:#.*)?$/.test(line); foundFeatures ||= inFeatures; }
    return !(inFeatures && /^\s*apps\s*=/.test(line)) && !/^\s*features\.apps\s*=/.test(line);
  });
  if (foundFeatures) lines.splice(lines.findIndex((line) => /^\s*\[features\]\s*(?:#.*)?$/.test(line)) + 1, 0, "apps = false");
  else lines.push("", "[features]", "apps = false");
  const target = join(API_KEY_CODEX_HOME, "config.toml"), text = lines.join("\n");
  if (!existsSync(target) || readFileSync(target, "utf8") !== text) writeFileSync(target, text, { mode: 0o600 });
  for (const name of ["AGENTS.md", "skills", "rules", "plugins"]) {
    const from = [BRIDGE_CODEX_HOME, nativeHome].map((home) => join(home, name)).find(existsSync);
    if (from && !existsSync(join(API_KEY_CODEX_HOME, name))) symlinkSync(from, join(API_KEY_CODEX_HOME, name));
  }
  // Existing proxy threads were created in the shared official home. Copy only
  // this thread's rollout on first use; never copy its account cache/database.
  const rollout = findCodexRolloutPath(nativeSessionId);
  if (rollout && !rollout.startsWith(API_KEY_CODEX_HOME + "/")) {
    const fromHome = [BRIDGE_CODEX_HOME, nativeHome].find((home) => rollout.startsWith(home + "/"));
    for (const file of fromHome ? findCodexRolloutPaths(nativeSessionId, rollout) : []) {
      const destination = join(API_KEY_CODEX_HOME, relative(fromHome, file));
      if (!existsSync(destination)) { mkdirSync(dirname(destination), { recursive: true }); copyFileSync(file, destination); }
    }
    rolloutPathCache.delete(nativeSessionId);
  }
  return API_KEY_CODEX_HOME;
}

export const resolveCodexBin = (context) => resolveCliBin("codex", "CLEF_CODEX_BIN", context);

export function isCodexInternalHook(cmdText) {
  return /\/\.codex\/hooks\//.test(String(cmdText || ""));
}

export function buildCommand({
  mode = "new", // "new" | "resume" | "fork"
  nativeSessionId = "",
  prompt,
  cwd,
  readOnly = undefined,
  permissionMode,
  sandbox = "",
  customProvider,
  model = "",
  effort = "", fast = false, allowMasterOrchestration = true,
  allowMcp = [],
  role = "worker",
  officialOAuth = false, selfContainedMcp = false,
  mcpEnvironment = process.env,
  cliEnv = process.env,
  clefInstructions = "",
}) {
  const bin = resolveCodexBin({ env: cliEnv });
  const permission = resolvePermissionMode({ permissionMode, readOnly, sandbox });
  const sb = readOnly === true ? "read-only" : permission === "full-access" ? "danger-full-access" : "workspace-write";
  const usedModel = model;
  const usedEffort = effort;
  if (customProvider && !usedModel) throw new Error("OpenAI Responses 自定义服务商必须明确指定模型");
  const codexHome = customProvider ? ensureApiKeyCodexHome(nativeSessionId, cliEnv) : ensureBridgeCodexHome(cliEnv);
  const mcpEnvVars = `mcp_servers.clef.env_vars=${JSON.stringify(Object.keys(clefMcpEnv({ ...mcpEnvironment, AGENT_BRIDGE_ROLE: role, CODEX_HOME: codexHome })))}`;

  void allowMcp; // Legacy callers may still supply this; user MCPs are always inherited.
  const isMaster = allowMasterOrchestration && role === "master";
  const isWorkerMcp = allowMasterOrchestration && role === "worker";
  const disableFlags = ["-c", 'mcp_servers.agent-bridge.command="node"', "-c", "mcp_servers.agent-bridge.enabled=false"];
  if (!allowMasterOrchestration) disableFlags.push("-c", 'mcp_servers.clef.command="node"', "-c", "mcp_servers.clef.enabled=false");
  if (isMaster) {
    // Detached execution opts in; keep the legacy command-builder argv contract.
    if (selfContainedMcp) disableFlags.push("-c", "mcp_servers.clef.enabled=true", "-c", `mcp_servers.clef.command=${tomlString(process.execPath)}`,
      "-c", `mcp_servers.clef.args=[${tomlString(join(APP_ROOT, "mcp", "server.mjs"))}]`,
      "-c", 'mcp_servers.clef.env.AGENT_BRIDGE_CALLER="codex"',
      "-c", "mcp_servers.clef.tool_timeout_sec=43200");
    disableFlags.push("-c", mcpEnvVars);
  }

  if (isWorkerMcp) {
    disableFlags.push("-c", "mcp_servers.clef.enabled=true", "-c", `mcp_servers.clef.command=${tomlString(process.execPath)}`,
      "-c", `mcp_servers.clef.args=[${tomlString(join(APP_ROOT, "mcp", "server.mjs"))}]`,
      "-c", 'mcp_servers.clef.env={AGENT_BRIDGE_CALLER="codex",AGENT_BRIDGE_ROLE="worker"}',
      "-c", mcpEnvVars,
      "-c", "mcp_servers.clef.tool_timeout_sec=43200");
  }

  const commonOpts = [
    "--json",
    "--skip-git-repo-check",
    ...(clefInstructions ? ["-c", `developer_instructions=${tomlString(clefInstructions)}`] : []),
    ...(!customProvider ? ["-c", `service_tier=${tomlString(fast ? "fast" : "default")}`] : []),
    ...disableFlags,
    ...(officialOAuth ? ["-c", 'model_provider="openai"', "-c", 'openai_base_url="https://chatgpt.com/backend-api/codex"', "-c", 'chatgpt_base_url="https://chatgpt.com/backend-api/"', "-c", 'forced_login_method="chatgpt"'] : []),
    ...(permission === "full-access" && !readOnly ? ["--dangerously-bypass-approvals-and-sandbox"] : [
      "-c", `sandbox_mode=${tomlString(sb)}`, "-c", 'approval_policy="never"',
      ...(sb === "workspace-write" ? ["-c", `sandbox_workspace_write.network_access=${permission === "auto-review"}`] : []),
    ]),
    ...(customProvider ? ["-c", "features.apps=false", ...customProviderConfig(customProvider)] : []),
    ...(usedModel ? ["-m", usedModel] : []),
    ...(usedEffort ? ["-c", `model_reasoning_effort=${tomlString(usedEffort)}`] : []),
  ];

  let args;
  if (mode === "resume" && nativeSessionId) {
    args = ["exec", "resume", ...commonOpts, nativeSessionId, "-"];
  } else if (mode === "fork" && nativeSessionId) {
    args = ["exec", "fork", ...commonOpts, nativeSessionId, "-"];
  } else {
    args = ["exec", ...commonOpts, "-C", cwd || process.cwd(), "-"];
  }

  return {
    bin,
    args,
    cwd: cwd || process.cwd(),
    env: { CODEX_HOME: codexHome },
    stdinText: prompt,
    model: usedModel,
    effort: usedEffort,
    sandbox: sb,
  };
}

/** Parse one JSONL line from `codex exec --json` into canonical bridge events. */
export function parseStreamLine(raw, ctx) {
  if (raw?.type === "token_count" || raw?.payload?.type === "token_count" || raw?.rate_limits) observeQuota(parseCodexQuota(raw));
  const out = [];
  if (!raw || typeof raw !== "object") return out;

  if (raw.type === "turn.started" && (raw.turn_id || raw.turn?.id)) {
    ctx.nativeTurnId = raw.turn_id || raw.turn.id;
    return [{ type: "turn.native", nativeTurnId: ctx.nativeTurnId }];
  }
  if (raw.type === "thread.started" && raw.thread_id) {
    ctx.nativeSessionId = raw.thread_id;
    return out;
  }

  if (["item.started", "item.updated", "item.completed"].includes(raw.type) && raw.item?.type === "todo_list") {
    return [{ type: "plan", items: raw.item.items.map(({ text, completed }) => ({ text, status: completed ? "completed" : "pending" })) }];
  }

  if (["item.started", "item.completed"].includes(raw.type) && ["imageGeneration", "ImageGeneration", "image_generation"].includes(raw.item?.type)) {
    const it = raw.item, path = cleanImagePath(it.savedPath || it.saved_path || "");
    const result = it.result && !path ? { dataUrl: it.result.startsWith("data:") ? it.result : `data:image/png;base64,${it.result}` } : undefined;
    out.push({ type: "action", id: it.id, kind: "imageGeneration", label: raw.type === "item.started" ? "正在生成图片" : it.failure ? "图片生成失败" : "图片已生成",
      imagePath: path, image: result, revisedPrompt: it.revisedPrompt || it.revised_prompt || "", detail: path || (it.fileId ? "执行端仅返回附件标识，未提供可预览图片" : ""), status: it.failure ? "error" : raw.type === "item.started" ? "running" : "completed" });
    return out;
  }
  if (raw.type === "item.started" && raw.item) {
    const it = raw.item;
    if (it.type === "command_execution") {
      const cmd = String(it.command || "");
      if (isCodexInternalHook(cmd)) return out;
      out.push({
        type: "action",
        id: it.id,
        kind: "commandExecution",
        label: `执行命令: ${truncateText(cmd, 110)}`,
        detail: cmd,
        status: "running",
      });
    } else if (it.type === "file_change") {
      out.push({
        type: "action",
        id: it.id,
        kind: "fileChange",
        label: "正在修改文件…",
        detail: "",
        status: "running",
      });
    } else if (it.type === "reasoning") {
      out.push({ type: "thinking", id: it.id, text: it.text || "", status: "running" });
    }
    return out;
  }

  if (raw.type === "item.completed" && raw.item) {
    const it = raw.item;
    if (it.type === "command_execution") {
      const cmd = String(it.command || "");
      if (isCodexInternalHook(cmd)) return out;
      const denied = it.status === "declined" || it.status === "denied";
      out.push({
        type: "action",
        id: it.id,
        kind: "commandExecution",
        label: `执行命令: ${truncateText(cmd, 110)}`,
        detail: cmd,
        output: it.aggregated_output || "",
        exitCode: it.exit_code ?? null,
        denied,
        durationMs: it.durationMs,
        status: denied ? "denied" : it.status === "failed" || it.exit_code && it.exit_code !== 0 ? "error" : "completed",
      });
    } else if (it.type === "file_change") {
      const changes = Array.isArray(it.changes) ? it.changes : [];
      const files = changes.map((c) => c.path || c.file || "").filter(Boolean);
      const names = files.map((f) => basename(f));
      out.push({
        type: "action",
        id: it.id,
        kind: "fileChange",
        label: `修改文件${names.length ? `: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` 等 ${names.length} 个` : ""}` : ""}`,
        detail: files.join("\n"),
        status: "completed",
      });
    } else if (it.type === "reasoning") {
      out.push({ type: "thinking", id: it.id, text: it.text || "", status: "completed" });
    } else if (it.type === "agent_message") {
      const text = String(it.text || "").trim();
      if (text) {
        ctx.lastMessage = text;
        out.push({ type: "message", id: it.id, text, phase: "commentary" });
      }
    } else if (it.type === "mcp_tool_call") {
      out.push({
        type: "action",
        id: it.id,
        kind: "toolCall",
        label: `调用工具: ${it.server || ""}${it.server && it.tool ? "." : ""}${it.tool || "tool"}`,
        detail: it.arguments ? JSON.stringify(it.arguments) : "",
        output: extractContentText(it.result?.content || it.content) || (it.result?.structuredContent ? JSON.stringify(it.result.structuredContent) : ""),
        images: contentImages(it.result?.content || it.content || []),
        status: it.error ? "error" : "completed",
      });
    } else if (it.type === "web_search") {
      out.push({
        type: "action",
        id: it.id,
        kind: "webSearch",
        label: `搜索: ${truncateText(it.query || "", 100)}`,
        detail: it.query || "",
        status: "completed",
      });
    } else if (it.type === "image_view" || it.type === "ImageView" || it.type === "imageView") {
      const imgPath = cleanImagePath(it.path || it.image_path || it.url || "");
      if (imgPath) {
        out.push({
          type: "action",
          id: it.id,
          kind: "imageView",
          label: `查看图片: ${basename(imgPath)}`,
          detail: imgPath,
          imagePath: imgPath,
          status: "completed",
        });
      }
    }
    return out;
  }

  if (raw.type === "turn.completed") {
    ctx.turnCompleted = true;
    ctx.usage = raw.usage || null;
    return out;
  }

  if (raw.type === "turn.failed" || raw.type === "error") {
    const msg = raw.error?.message || raw.message || JSON.stringify(raw);
    if (raw.type === "error" && /reconnecting[.\s…]*\d+\s*\/\s*\d+/i.test(msg)) { out.push({ type: "reconnecting", message: msg }); return out; }
    ctx.isError = true;
    ctx.errorMessage = msg;
    out.push({ type: "error", message: msg });
  }

  return out;
}

export function takeoverCommand(nativeSessionId, cwd, legacy = false, { desktop = false } = {}) {
  if (!nativeSessionId) return "";
  const rollout = findCodexRolloutPath(nativeSessionId);
  const home = rollout?.startsWith(API_KEY_CODEX_HOME + "/") ? API_KEY_CODEX_HOME : desktop ? join(BRIDGE_ROOT, "codex-home") : BRIDGE_CODEX_HOME;
  const cmd = `${legacy ? "" : `CODEX_HOME=${quoteShell(home)} `}codex resume ${quoteShell(nativeSessionId)}`;
  return cwd ? `cd ${quoteShell(cwd)} && ${cmd}` : cmd;
}

// ---------------------------------------------------------------------------
// Lossless Incremental Byte-Offset Reader for Native Codex Rollout Files
// ---------------------------------------------------------------------------

const rolloutPathCache = new Map();
const rolloutStateCache = new Map();
const ROLLOUT_CACHE_MAX = 60;
const READ_CHUNK = 256 * 1024;

export function findCodexRolloutPath(nativeSessionId) {
  if (!nativeSessionId) return null;
  const cached = rolloutPathCache.get(nativeSessionId);
  if (cached && existsSync(cached)) return cached;

  const stack = [
    join(API_KEY_CODEX_HOME, "sessions"),
    join(API_KEY_CODEX_HOME, "archived_sessions"),
    join(BRIDGE_CODEX_HOME, "sessions"),
    join(BRIDGE_CODEX_HOME, "archived_sessions"),
    join(userCodexHome(), "sessions"),
    join(userCodexHome(), "archived_sessions"),
  ];
  while (stack.length) {
    const dir = stack.shift();
    let names;
    try {
      names = readdirSync(dir).sort().reverse();
    } catch {
      continue;
    }
    for (const n of names) {
      if (n.endsWith(".jsonl") && n.includes(nativeSessionId)) {
        const p = join(dir, n);
        rolloutPathCache.set(nativeSessionId, p);
        return p;
      }
    }
    for (const n of names) {
      const p = join(dir, n);
      try {
        if (statSync(p).isDirectory()) stack.push(p);
      } catch {}
    }
  }
  return null;
}

function parseTsMs(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val > 1e12 ? val : val * 1000;
  if (typeof val === "string" && val) {
    const ms = Date.parse(val);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function cleanImagePath(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\//i, "");
    try {
      s = decodeURIComponent(s);
    } catch {}
  }
  return s;
}

function extractContentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (typeof c === "string" ? c : c?.text || c?.output_text || ""))
    .filter(Boolean)
    .join("\n");
}

function extractContentImages(content) {
  if (!Array.isArray(content)) return [];
  const imgs = [];
  for (const c of content) {
    if (!c || typeof c !== "object") continue;
    const t = String(c.type || "").toLowerCase();
    if (t === "local_image" || t === "image_file" || t === "image") {
      const p = cleanImagePath(c.path || c.file_path || c.image_path || c.url || "");
      if (p) imgs.push({ path: p, name: basename(p) });
    } else if (t === "input_image" || t === "image_url") {
      const u = typeof c.image_url === "string" ? c.image_url : c.image_url?.url || c.url || c.path || "";
      if (u.startsWith("data:image/") && u.length <= 600_000) {
        imgs.push({ dataUrl: u, name: c.name || "附图" });
      } else if (u && !u.startsWith("data:")) {
        const p = cleanImagePath(u);
        if (p) imgs.push({ path: p, name: basename(p) });
      }
    }
  }
  return imgs.slice(0, 12);
}

function applyRolloutRecord(entry, rec) {
  if (rec.payload?.type === "token_count") observeQuota(parseCodexQuota(rec, parseTsMs(rec.timestamp) || Date.now()));
  const recTs = parseTsMs(rec.timestamp);
  const content = (text, limit) => entry.allTurns ? text : truncateText(text, limit);

  if (rec.type === "session_meta") {
    if (rec.payload?.forked_from_id) entry.forkedFromId = rec.payload.forked_from_id;
    return;
  }

  const ensureTurn = (turnId, startedMs) => {
    const key = turnId || `turn-${entry.totalTurns + 1}`;
    let t = entry.turnById.get(key);
    if (!t) {
      entry.totalTurns += 1;
      t = {
        turnId: key,
        index: entry.totalTurns,
        status: "running",
        startedAtMs: startedMs || recTs || null,
        completedAtMs: null,
        lastActivityAtMs: startedMs || recTs || null,
        durationMs: null,
        userMessage: "",
        userImages: [],
        latestMessage: "",
        finalMessage: "",
        deniedActions: [],
        questionInfo: null,
        steps: [],
      };
      entry.turns.push(t);
      entry.turnById.set(key, t);
      if (!entry.allTurns && entry.turns.length > 50) {
        const dropped = entry.turns.splice(0, entry.turns.length - 30);
        for (const old of dropped) entry.turnById.delete(old.turnId);
      }
    } else if (startedMs && !t.startedAtMs) {
      t.startedAtMs = startedMs;
    }
    entry.currentTurn = t;
    return t;
  };

  if (rec.type === "event_msg" && rec.payload) {
    const p = rec.payload;
    if (p.type === "token_count") {
      if (p.info?.total_token_usage) entry.usage = p.info.total_token_usage;
      return;
    }
    if (p.type === "task_started") {
      const startedMs = parseTsMs(p.started_at_ms ?? p.started_at) || recTs;
      const t = ensureTurn(p.turn_id, startedMs);
      t.status = "running";
      if (startedMs) t.lastActivityAtMs = startedMs;
      return;
    }
    if (p.type === "task_complete") {
      const completedMs = parseTsMs(p.completed_at_ms ?? p.completed_at) || recTs || Date.now();
      const t = ensureTurn(p.turn_id, parseTsMs(p.started_at_ms ?? p.started_at));
      t.status = "completed";
      t.completedAtMs = completedMs;
      t.lastActivityAtMs = completedMs;
      t.durationMs = p.duration_ms ?? (t.startedAtMs ? Math.max(0, completedMs - t.startedAtMs) : null);
      if (p.last_agent_message) {
        t.finalMessage = content(p.last_agent_message, 20000);
        t.latestMessage = t.finalMessage;
      } else if (!t.finalMessage && t.latestMessage) {
        t.finalMessage = t.latestMessage;
      }
      return;
    }
    if (p.type === "item_completed" && p.item) {
      const completedMs = parseTsMs(p.completed_at_ms ?? p.completed_at) || recTs;
      const t = ensureTurn(p.turn_id, parseTsMs(p.started_at_ms ?? p.started_at) || recTs);
      if (completedMs) t.lastActivityAtMs = completedMs;
      const item = p.item;
      const dur =
        typeof p.completed_at_ms === "number" && typeof p.started_at_ms === "number"
          ? Math.max(0, p.completed_at_ms - p.started_at_ms)
          : null;

      if (item.type === "UserMessage" || item.type === "userMessage") {
        if (!t.clientUserMessageId) t.clientUserMessageId = item.client_id || item.clientId;
        const text = extractContentText(item.content);
        const imgs = extractContentImages(item.content);
        for (const im of imgs) {
          if (im.path && !/^https?:\/\//i.test(im.path)) entry.referencedImages.add(im.path);
        }
        if (imgs.length && (!t.userImages || !t.userImages.length)) {
          t.userImages = imgs;
        }
        if (text) {
          if (!t.userMessage) t.userMessage = content(text, 6000);
          else t.steps.push({ id: item.id || `ur-${t.steps.length}`, kind: "userReply", detail: content(text, 6000), images: imgs.length ? imgs : undefined, completedAtMs: completedMs, status: "completed" });
        }
      } else if (["imageGeneration", "ImageGeneration", "image_generation"].includes(item.type)) {
        const generated = parseStreamLine({ type: "item.completed", item }, {}).find(event => event.kind === "imageGeneration");
        if (generated) { t.steps.push({ ...generated, completedAtMs: completedMs, durationMs: dur }); if (generated.imagePath) entry.referencedImages.add(generated.imagePath); }
      } else if (item.type === "ImageView" || item.type === "imageView") {
        const imgPath = cleanImagePath(item.path || item.image_path || item.url || "");
        if (imgPath) {
          if (!/^https?:\/\//i.test(imgPath)) entry.referencedImages.add(imgPath);
          t.steps.push({
            id: item.id || `img-${t.steps.length}`,
            kind: "imageView",
            label: `查看图片: ${basename(imgPath)}`,
            detail: imgPath,
            imagePath: imgPath,
            durationMs: dur,
            completedAtMs: completedMs,
            status: "completed",
          });
        }
      } else if (item.type === "Reasoning" || item.type === "reasoning") {
        const summary = Array.isArray(item.summary_text)
          ? item.summary_text.join(" ")
          : Array.isArray(item.summary)
            ? item.summary.map((s) => s?.text || "").join(" ")
            : "";
        t.steps.push({
          id: item.id || `r-${t.steps.length}`,
          kind: "reasoning",
          label: "思考分析",
          detail: truncateText(summary, 1200),
          durationMs: dur,
          completedAtMs: completedMs,
          status: "completed",
        });
      } else if (item.type === "CommandExecution" || item.type === "commandExecution") {
        const cmd = Array.isArray(item.command) ? item.command.join(" ") : String(item.command || "");
        if (isCodexInternalHook(cmd)) return;
        entry.totalCommands += 1;
        t.steps.push({
          id: item.id || `c-${t.steps.length}`,
          kind: "commandExecution",
          label: `执行命令: ${truncateText(cmd, 110)}`,
          detail: cmd,
          exitCode: item.exit_code ?? item.exitCode ?? null,
          durationMs: item.duration_ms ?? item.durationMs ?? dur,
          completedAtMs: completedMs,
          outputPreview: content(item.aggregated_output || item.aggregatedOutput || "", 1500),
          status: item.exit_code && item.exit_code !== 0 ? "error" : "completed",
        });
      } else if (item.type === "FileChange" || item.type === "fileChange" || item.type === "PatchApply") {
        const rawChanges = item.changes || [];
        const fileList = Array.isArray(rawChanges)
          ? rawChanges.map((c) => (typeof c === "string" ? c : c?.path || c?.file || c?.filePath || "")).filter(Boolean)
          : typeof rawChanges === "object"
            ? Object.keys(rawChanges)
            : [];
        entry.totalFilesChanged += fileList.length || 1;
        const names = fileList.map((fp) => basename(fp));
        t.steps.push({
          id: item.id || `f-${t.steps.length}`,
          kind: "fileChange",
          label: `修改文件${names.length ? `: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` 等 ${names.length} 个` : ""}` : ""}`,
          detail: fileList.join("\n"),
          durationMs: dur,
          completedAtMs: completedMs,
          status: "completed",
        });
      } else if (item.type === "McpToolCall" || item.type === "mcpToolCall" || item.type === "DynamicToolCall") {
        const toolName = item.tool || item.name || item.tool_name || "工具调用";
        t.steps.push({
          id: item.id || `t-${t.steps.length}`,
          kind: "toolCall",
          label: `调用工具: ${toolName}`,
          ...(entry.allTurns ? { detail: typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments || {}),
            outputPreview: extractContentText(item.result?.content || item.content) || (item.result?.structuredContent ? JSON.stringify(item.result.structuredContent) : "") } : {}),
          durationMs: dur,
          completedAtMs: completedMs,
          status: "completed",
        });
      } else if (item.type === "AgentMessage" || item.type === "agentMessage") {
        const text = item.text || extractContentText(item.content);
        if (text) {
          const message = content(text, 20000);
          t.latestMessage = message;
          if (item.phase === "final_answer" || t.status === "completed") t.finalMessage = message;
          t.steps.push({
            id: item.id || `m-${t.steps.length}`,
            kind: "agentMessage",
            label: item.phase === "commentary" ? "阶段说明" : "回复内容",
            detail: message,
            phase: item.phase || null,
            durationMs: dur,
            completedAtMs: completedMs,
            status: "completed",
          });
        }
      }
    }
    return;
  }

  if (rec.type === "response_item" && rec.payload && entry.currentTurn) {
    const p = rec.payload;
    if (p.type === "function_call" || p.type === "custom_tool_call") {
      const name = p.name || "tool";
      if (["exec", "shell_command", "exec_command", "code_mode"].includes(name)) return;
      const callId = p.call_id || `fc-${entry.currentTurn.steps.length}`;
      if (!entry.currentTurn.steps.some((s) => s.id === callId)) {
        if (name === "apply_patch") entry.totalFilesChanged += 1;
        if (recTs) entry.currentTurn.lastActivityAtMs = recTs;
        entry.currentTurn.steps.push({
          id: callId,
          kind: name === "apply_patch" ? "fileChange" : "toolCall",
          label: name === "apply_patch" ? "应用代码补丁 (apply_patch)" : `调用: ${name}`,
          detail: typeof p.arguments === "string" ? content(p.arguments, 260) : "",
          completedAtMs: recTs,
          status: "completed",
        });
      }
    } else if (entry.allTurns && ["function_call_output", "custom_tool_call_output"].includes(p.type)) {
      const step = entry.currentTurn.steps.find(s => s.id === p.call_id);
      if (step) step.outputPreview = extractContentText(p.output) || (p.output ? JSON.stringify(p.output) : "");
    }
  }
}

/** Collect all uncompressed pagination segments next to the DB's rollout_path. */
export function findCodexRolloutPaths(nativeSessionId, rolloutPath = null) {
  if (!nativeSessionId) return [];
  const anchor = rolloutPath || findCodexRolloutPath(nativeSessionId);
  if (!anchor) return [];
  try {
    return readdirSync(dirname(anchor))
      .filter((name) => name.endsWith(".jsonl") && name.includes(nativeSessionId))
      .sort()
      .map((name) => join(dirname(anchor), name))
      .filter((file) => statSync(file).isFile());
  } catch {
    return [];
  }
}

export function parseCodexRolloutIncremental(nativeSessionId, options) {
  return parseCodexRolloutsIncremental(nativeSessionId, findCodexRolloutPaths(nativeSessionId), options);
}

/** One shared turn state across ordered segments, with byte offsets per file. */
export function parseCodexRolloutsIncremental(nativeSessionId, rolloutPaths = [], { allTurns = false } = {}) {
  const paths = [...new Set(rolloutPaths)].filter((p) => p.endsWith(".jsonl")).sort();
  const empty = { turns: [], totalTurns: 0, totalCommands: 0, totalFilesChanged: 0, fileSize: 0, rolloutPath: null, rolloutPaths: [], usage: null };
  if (!paths.length) return empty;
  let stats;
  try { stats = paths.map((p) => statSync(p)); } catch { return empty; }
  const key = `${nativeSessionId}\0${allTurns}\0${paths.join("\0")}`;
  let entry = rolloutStateCache.get(key);
  const reset = !entry || stats.some((st, i) => {
    const prev = entry.files[i];
    return !prev || prev.ino !== st.ino || st.size < prev.offset ||
      (st.size === prev.offset && st.mtimeMs !== prev.mtimeMs) ||
      (i < paths.length - 1 && (st.size !== prev.offset || st.mtimeMs !== prev.mtimeMs));
  });
  if (reset) {
    entry = {
      allTurns,
      files: stats.map((st) => ({ ino: st.ino, offset: 0, mtimeMs: 0, remainder: "", decoder: new StringDecoder("utf8") })),
      turns: [], turnById: new Map(), currentTurn: null, totalTurns: 0,
      forkedFromId: null, totalCommands: 0, totalFilesChanged: 0, referencedImages: new Set(),
      usage: null,
    };
  }
  for (let i = 0; i < paths.length; i++) {
    const file = entry.files[i], st = stats[i];
    let fd = null;
    try {
      if (st.size > file.offset) {
        fd = openSync(paths[i], "r");
        const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, st.size - file.offset));
        while (file.offset < st.size) {
          const n = readSync(fd, buf, 0, Math.min(buf.length, st.size - file.offset), file.offset);
          if (n <= 0) break;
          file.offset += n;
          const text = file.remainder + file.decoder.write(buf.subarray(0, n));
          const lines = text.split("\n");
          file.remainder = lines.pop();
          for (const line of lines) {
            if (!line.trim()) continue;
            try { applyRolloutRecord(entry, JSON.parse(line)); } catch {}
          }
        }
        // Complete JSON without a trailing newline is also a valid final record.
        if (file.remainder.trim().endsWith("}")) {
          try { applyRolloutRecord(entry, JSON.parse(file.remainder)); file.remainder = ""; } catch {}
        }
      }
      file.mtimeMs = st.mtimeMs;
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }
  rolloutStateCache.delete(key);
  rolloutStateCache.set(key, entry);
  if (rolloutStateCache.size > ROLLOUT_CACHE_MAX) rolloutStateCache.delete(rolloutStateCache.keys().next().value);
  return {
    turns: allTurns ? entry.turns : entry.turns.slice(-20), totalTurns: entry.totalTurns,
    totalCommands: entry.totalCommands, totalFilesChanged: entry.totalFilesChanged,
    fileSize: entry.files.reduce((n, f) => n + f.offset, 0),
    rolloutPath: paths[0], rolloutPaths: paths, referencedImages: [...entry.referencedImages],
    usage: normalizeUsage(entry.usage),
  };
}

export async function preflight({ isResume, targetNativeId, waitLockSec }) {
  if (isResume && targetNativeId) {
    const { inspectCodexLock, waitForCodexUnlock, formatLockAdvice } = await import("../core/codex-lock.mjs");
    const lockInfo = waitLockSec > 0 ? await waitForCodexUnlock(targetNativeId, Number(waitLockSec)) : inspectCodexLock(targetNativeId);
    if (lockInfo.locked) return { ok: false, locked: true, lockInfo, error: formatLockAdvice(targetNativeId, lockInfo) };
  }
  return { ok: true };
}

export function prepareEnv({ custom, childEnv, native }) {
  if (native?.mode === "oauth") {
    for (const key of ["OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY"]) delete childEnv[key];
    return { commandOptions: { officialOAuth: true } };
  }
  if (custom) for (const key of ["OPENAI_API_KEY", "OPENAI_BASE_URL"]) delete childEnv[key];
}

const validTokenCount = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const tokenCount = (value) => validTokenCount(value) ? value : 0;
export function normalizeUsage(raw) {
  if (validTokenCount(raw)) return { total: raw, estimatedOnly: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (!["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"].some((key) => validTokenCount(raw[key]))) return null;
  const input = tokenCount(raw.input_tokens), output = tokenCount(raw.output_tokens);
  return { input, cacheRead: tokenCount(raw.cached_input_tokens), cacheWrite: tokenCount(raw.cache_write_input_tokens),
    output, reasoning: tokenCount(raw.reasoning_output_tokens), total: tokenCount(raw.total_tokens) || input + output };
}

function codexRoute(directory, env) {
  let config = {};
  try { config = parseToml(readFileSync(join(directory, "config.toml"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") return { invalid: true }; }
  const selected = config.profiles?.[config.profile]?.model_provider || config.model_provider || "openai";
  const provider = config.model_providers?.[selected];
  const address = provider?.base_url || (selected === "openai" && (env.OPENAI_BASE_URL || config.openai_base_url));
  if (!address) return {};
  try {
    const url = new URL(address);
    if (!["http:", "https:"].includes(url.protocol)) return { invalid: true };
    if (selected === "openai" && url.hostname === "api.openai.com") return {};
    return { relay: true, needsLogin: provider?.requires_openai_auth === true,
      missingKey: Boolean(provider?.env_key && !env[provider.env_key]) };
  } catch { return { invalid: true }; }
}

export async function authProbe({ run, env, home, ensureCodexHome = ensureBridgeCodexHome }) {
  const bin = resolveCodexBin({ env, home });
  const directory = ensureCodexHome(env, home) || userCodexHome(env, home);
  const base = { provider: "codex", installed: true, loggedIn: false, method: "none",
    loginCommand: descriptor.loginCommand(), loginLabel: "发起授权", canAuthorize: true };
  const route = codexRoute(directory, env);
  let text, success = true;
  try {
    const result = await run(bin, ["login", "status"], { env: { ...env, CODEX_HOME: directory },
      timeout: 10_000, maxBuffer: 64 * 1024, encoding: "utf8" });
    text = `${result.stdout || ""}\n${result.stderr || ""}`;
  } catch (error) {
    if (error.code === "ENOENT") return { ...base, installed: false, canAuthorize: false, status: "missing", summary: "未安装 Codex CLI" };
    success = false;
    text = `${error.stdout || ""}\n${error.stderr || ""}`;
  }
  const loggedIn = success && /^\s*logged in\b/im.test(text);
  base.oauthLoggedIn = loggedIn && /chatgpt/i.test(text);
  const keyConfigured = success && /^\s*api[ -]key configured\b/im.test(text);
  if (route.invalid || route.missingKey) return { ...base, status: "warn",
    summary: route.missingKey ? "中转所需的环境变量未设置" : "Codex 配置暂无法解析", detail: "请检查当前 Codex 配置后重新检测。" };
  const signedOut = /not (?:logged|signed) in|no credentials|login required/i.test(text);
  if (route.relay && (success || signedOut) && (!route.needsLogin || loggedIn || keyConfigured)) return { ...base, status: "ok", method: "relay",
    summary: "已配置中转", detail: "沿用 Codex 当前选择的模型服务商，连接由实际请求验证。" };
  if (keyConfigured || (loggedIn && /api[ _-]*key/i.test(text))) return { ...base, status: "ok", method: "api_key",
    summary: "已配置 API Key", detail: "Codex 已识别本机凭据，连接由实际请求验证。" };
  if (loggedIn) return { ...base, loggedIn: true, status: "ok", method: /chatgpt/i.test(text) ? "chatgpt" : "account",
    summary: /chatgpt/i.test(text) ? "已授权（ChatGPT 账号）" : "已授权", loginLabel: "重新授权", detail: "Codex 使用本机登录凭据。" };
  return { ...base, status: signedOut ? "unauthenticated" : "warn",
    summary: signedOut ? "尚未授权 Codex CLI" : "Codex 认证状态暂未确认", detail: "检查本机 Codex 配置或在终端运行 codex login status。" };
}

export async function listModels({ home, codexHome, item, validModel }) {
  for (const dir of [...new Set([codexHome, join(home, ".codex")])]) {
    try {
      const data = JSON.parse(await readFile(join(dir, "models_cache.json"), "utf8"));
      const models = (Array.isArray(data) ? data : data.models || []).filter((m) => m.visibility === "list" && validModel(m.slug))
        .map((m) => item(m.slug, m.display_name || m.slug,
          (m.supported_reasoning_levels || []).map((x) => x.effort).filter((x) => typeof x === "string")));
      if (models.length) return models;
    } catch {}
  }
  throw new Error("未找到可用的 Codex 本机模型目录");
}

const integration = {
  files: (home) => ({ codex: join(home, ".codex", "config.toml") }),
  state({ files, errors }) {
    let text = "";
    try { text = readFileSync(files.codex, "utf8"); } catch (e) { if (e.code !== "ENOENT") errors.codex = e.message; }
    const section = text.match(/^\s*\[mcp_servers\.(?:clef|"clef"|'clef')\]\s*(?:#.*)?\r?\n?([\s\S]*?)(?=^\s*\[|$(?![\s\S]))/m);
    const value = (field, array = "") => {
      const raw = section?.[1].match(new RegExp(`^\\s*${field}\\s*=\\s*${array}("(?:[^"\\\\]|\\\\.)*"|'[^']*')`, "m"))?.[1];
      try { return raw?.startsWith("'") ? raw.slice(1, -1) : JSON.parse(raw); } catch { return ""; }
    };
    return { mcp: Boolean(section), enabled: Boolean(section) && !/^\s*enabled\s*=\s*false\b/m.test(section?.[1] || ""),
      needsRepair: Boolean(section) && !mcpPathsExist(value("command"), [value("args", "\\[\\s*")]) };
  },
  async change({ files, enabled, before, cli, nodePath, serverPath, commandRunner, cliEnvironment }) {
    if (!cli.path) throw new Error(`未找到 ${cli.name} CLI，请安装后重试`);
    if (enabled || before.targets.codex.mcp) {
      const args = enabled ? ["mcp", "add", "clef", "--env", "AGENT_BRIDGE_CALLER=codex", "--", nodePath, serverPath] : ["mcp", "remove", "clef"];
      await commandRunner(cli.path, args, { encoding: "utf8", timeout: 20_000, maxBuffer: 64 * 1024, env: cliEnvironment() });
    }
    if (existsSync(files.codex)) {
      const file = configWritePath(files.codex);
      if (enabled) {
        try {
          const raw = readFileSync(file, "utf8");
          if (/^\[mcp_servers\.clef\]\s*$/m.test(raw) && !/^\[mcp_servers\.clef\][\s\S]*?^tool_timeout_sec\s*=/m.test(raw)) {
            writeFileSync(file, raw.replace(/^(\[mcp_servers\.clef\]\s*\n)/m, "$1tool_timeout_sec = 43200.0\n"), "utf8");
          }
        } catch {}
      }
      chmodSync(file, 0o600);
    }
  },
};

export const descriptor = {
  install: CLI_INSTALL.codex, resolveBin: resolveCodexBin,
  id: "codex", order: 10, aliases: [], label: "Codex", color: "#2563eb", binEnv: "CLEF_CODEX_BIN", binName: "codex",
  catalog: { models: ["", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6-astra"],
    efforts: ["", "low", "medium", "high", "xhigh", "ultra", "max"], defaultModel: DEFAULT_CODEX_MODEL, defaultEffort: DEFAULT_CODEX_EFFORT },
  defaults: { permissionMode: "ask", guardrails: { enabled: true, text: "1. 严格按需求与方案最小化实现，禁止擅自添加需求外的防御校验、兜底回退、多余门禁、抽象层或未要求的配置项。\n2. 仓库已有 Git 管理，严禁创建 .bak/.orig/_backup 等手工备份文件或副本目录。\n3. 编码期间不反复跑全量测试；待全部改动完成后集中运行一次与本次改动直接相关的测试，通过即收口汇报，禁止重复重跑同一套测试或为假想极端边界扩写无关用例。" }, extraProfileFields: {} },
  customProtocols: ["openai-responses"],
  residentTransport: "app-server",
  capabilities: { transport: "exec", steering: "queue", interrupt: "signal", resume: "replay", approvals: "launch-flags", rewind: false, compact: false, contextUsage: false, imagePrompts: false, fastMode: true, fork: true, master: true, takeover: "tui", nativeSessions: true, quota: "passive", streaming: "block",
    permissionModes: PERMISSION_MODES },
  liveTimeline: (nativeSessionId, options) => ({ ...parseCodexRolloutIncremental(nativeSessionId, options), source: "codex-rollout" }),
  preflight, prepareEnv,
  normalizeUsage,
  mergeUsage: (previous, raw) => ({ usage: normalizeUsage(raw) || previous?.usage || null }),
  quota: ({ homes, recentFiles, scanFile }) => {
    for (const home of new Set(homes)) for (const dir of ["sessions", "archived_sessions"]) {
      for (const file of recentFiles(join(home, dir), /^rollout-.*\.jsonl$/, true)) scanFile(file, parseCodexQuota);
    }
  },
  integration, listModels,
  authProbe, loginCommand: () => "codex login", takeoverCommand,
  successRule: "exitCode", interruptSignal: "SIGTERM", callerWaitStrategy: "blocking",
};
