/**
 * Codex CLI adapter (`codex exec --json` / `resume` / `fork`) + lossless
 * incremental byte-offset reader for Codex's native rollout JSONL files.
 */

import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { resolvePermissionMode } from "../core/permissions.mjs";
import { normalizeProviderBaseUrl } from "../core/store.mjs";
import { basename, dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { BRIDGE_ROOT, truncateText } from "../core/store.mjs";
import { quoteShell } from "../core/shell.mjs";
import { normalizeUsage } from "../core/usage.mjs";

const USER_CODEX_HOME = process.env.CODEX_HOME || join(homedir(), ".codex");
export const BRIDGE_CODEX_HOME = process.env.CLEF_CODEX_HOME || process.env.BRIDGE_CODEX_HOME || join(BRIDGE_ROOT, "codex-home");
const CODEX_CONFIG = join(USER_CODEX_HOME, "config.toml");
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

export const DEFAULT_CODEX_MODEL = "gpt-6.1-sol";
export const DEFAULT_CODEX_EFFORT = "max";
export const DEFAULT_CODEX_SANDBOX = "workspace-write";

/**
 * Prepare an isolated CODEX_HOME (~/.agent-bridge/codex-home/) that shares ONLY
 * auth.json and config.toml via symlinks, keeping state_5.sqlite, sessions/,
 * hooks, and writer locks completely separate from Codex Desktop (~/.codex/).
 */
export function ensureBridgeCodexHome() {
  mkdirSync(BRIDGE_CODEX_HOME, { recursive: true });
  for (const name of ["auth.json", "config.toml"]) {
    const src = join(USER_CODEX_HOME, name);
    const dst = join(BRIDGE_CODEX_HOME, name);
    if (!existsSync(src)) continue;
    try {
      lstatSync(dst);
    } catch {
      try {
        symlinkSync(src, dst);
      } catch {}
    }
  }
  return BRIDGE_CODEX_HOME;
}

export function resolveCodexBin() {
  const candidates = [
    join(dirname(process.execPath), "codex"),
    "/usr/local/bin/codex",
    "/opt/homebrew/bin/codex",
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return "codex";
}

/**
 * Parse [mcp_servers.<name>] section names defined in ~/.codex/config.toml.
 * Note: Stage 0 verified that passing `-c mcp_servers.<name>.enabled=false` for
 * a name NOT in config.toml fails bootstrap, while `--disable plugins` cleanly
 * disables all plugin-provided MCPs (cowart_mcp, cua_repl, gitbar, codex_app).
 */
export function listConfigTomlMcps() {
  const names = new Set();
  try {
    const raw = readFileSync(CODEX_CONFIG, "utf8");
    for (const line of raw.split("\n")) {
      const m = line.match(/^\s*\[mcp_servers\.([A-Za-z0-9_-]+)\]\s*$/);
      if (m) names.add(m[1]);
    }
  } catch {}
  return [...names];
}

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
  effort = "",
  allowMcp = [],
  role = "worker",
}) {
  const bin = resolveCodexBin();
  const permission = resolvePermissionMode({ permissionMode, readOnly, sandbox });
  const sb = permission === "read-only" ? "read-only" : permission === "turbo" ? "danger-full-access" : "workspace-write";
  const usedModel = model;
  const usedEffort = effort;
  if (customProvider && !usedModel) throw new Error("OpenAI Responses 自定义服务商必须明确指定模型");

  // Disable plugins + all user-configured MCPs (except explicitly allowed ones).
  // Only a writable Platform Master session (`role === "master"`) may enable `clef`.
  const allowSet = new Set(Array.isArray(allowMcp) ? allowMcp : []);
  const isMaster = role === "master" && permission !== "read-only";
  if (isMaster) {
    allowSet.add("clef");
  } else {
    allowSet.delete("clef"); // never allow recursive clef in worker
    allowSet.delete("agent-bridge");
  }
  const disableFlags = ["--disable", "plugins"];
  for (const name of listConfigTomlMcps()) {
    if (!allowSet.has(name)) {
      disableFlags.push("-c", `mcp_servers.${name}.enabled=false`);
    }
  }
  if (isMaster) {
    disableFlags.push("-c", 'mcp_servers.clef.env_vars=["AGENT_BRIDGE_ROLE","AGENT_BRIDGE_MASTER_SESSION"]');
  }

  const commonOpts = [
    "--json",
    "--skip-git-repo-check",
    ...disableFlags,
    ...(permission === "turbo" ? ["--dangerously-bypass-approvals-and-sandbox"] : [
      "-c", `sandbox_mode=${tomlString(sb)}`, "-c", 'approval_policy="never"',
      ...(sb === "workspace-write" ? ["-c", "sandbox_workspace_write.network_access=true"] : []),
    ]),
    ...(customProvider ? customProviderConfig(customProvider) : []),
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

  const codexHome = ensureBridgeCodexHome();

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
  const out = [];
  if (!raw || typeof raw !== "object") return out;

  if (raw.type === "thread.started" && raw.thread_id) {
    ctx.nativeSessionId = raw.thread_id;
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
      out.push({
        type: "action",
        id: it.id,
        kind: "commandExecution",
        label: `执行命令: ${truncateText(cmd, 110)}`,
        detail: cmd,
        output: truncateText(it.aggregated_output || "", 1500),
        exitCode: it.exit_code ?? null,
        status: it.exit_code && it.exit_code !== 0 ? "error" : "completed",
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
    } else if (it.type === "image_view" || it.type === "ImageView") {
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
    ctx.errorMessage = msg;
    out.push({ type: "error", message: msg });
  }

  return out;
}

export function takeoverCommand(nativeSessionId, cwd, legacy = false) {
  if (!nativeSessionId) return "";
  const cmd = `${legacy ? "" : `CODEX_HOME=${quoteShell(BRIDGE_CODEX_HOME)} `}codex resume ${quoteShell(nativeSessionId)}`;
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
    join(BRIDGE_CODEX_HOME, "sessions"),
    join(BRIDGE_CODEX_HOME, "archived_sessions"),
    join(USER_CODEX_HOME, "sessions"),
    join(USER_CODEX_HOME, "archived_sessions"),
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
  const recTs = parseTsMs(rec.timestamp);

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
      if (entry.turns.length > 50) {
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
        t.finalMessage = truncateText(p.last_agent_message, 20000);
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
        const text = extractContentText(item.content);
        const imgs = extractContentImages(item.content);
        for (const im of imgs) {
          if (im.path && !/^https?:\/\//i.test(im.path)) entry.referencedImages.add(im.path);
        }
        if (imgs.length && (!t.userImages || !t.userImages.length)) {
          t.userImages = imgs;
        }
        if (text) {
          if (!t.userMessage) t.userMessage = truncateText(text, 6000);
          else t.steps.push({ id: item.id || `ur-${t.steps.length}`, kind: "userReply", detail: truncateText(text, 6000), images: imgs.length ? imgs : undefined, completedAtMs: completedMs, status: "completed" });
        }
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
          outputPreview: truncateText(item.aggregated_output || item.aggregatedOutput || "", 1500),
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
          durationMs: dur,
          completedAtMs: completedMs,
          status: "completed",
        });
      } else if (item.type === "AgentMessage" || item.type === "agentMessage") {
        const text = item.text || extractContentText(item.content);
        if (text) {
          const truncated = truncateText(text, 20000);
          t.latestMessage = truncated;
          if (item.phase === "final_answer" || t.status === "completed") t.finalMessage = truncated;
          t.steps.push({
            id: item.id || `m-${t.steps.length}`,
            kind: "agentMessage",
            label: item.phase === "commentary" ? "阶段说明" : "回复内容",
            detail: truncated,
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
          detail: typeof p.arguments === "string" ? truncateText(p.arguments, 260) : "",
          completedAtMs: recTs,
          status: "completed",
        });
      }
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

export function parseCodexRolloutIncremental(nativeSessionId) {
  return parseCodexRolloutsIncremental(nativeSessionId, findCodexRolloutPaths(nativeSessionId));
}

/** One shared turn state across ordered segments, with byte offsets per file. */
export function parseCodexRolloutsIncremental(nativeSessionId, rolloutPaths = []) {
  const paths = [...new Set(rolloutPaths)].filter((p) => p.endsWith(".jsonl")).sort();
  const empty = { turns: [], totalTurns: 0, totalCommands: 0, totalFilesChanged: 0, fileSize: 0, rolloutPath: null, rolloutPaths: [], usage: null };
  if (!paths.length) return empty;
  let stats;
  try { stats = paths.map((p) => statSync(p)); } catch { return empty; }
  const key = `${nativeSessionId}\0${paths.join("\0")}`;
  let entry = rolloutStateCache.get(key);
  const reset = !entry || stats.some((st, i) => {
    const prev = entry.files[i];
    return !prev || prev.ino !== st.ino || st.size < prev.offset ||
      (st.size === prev.offset && st.mtimeMs !== prev.mtimeMs) ||
      (i < paths.length - 1 && (st.size !== prev.offset || st.mtimeMs !== prev.mtimeMs));
  });
  if (reset) {
    entry = {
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
    turns: entry.turns.slice(-20), totalTurns: entry.totalTurns,
    totalCommands: entry.totalCommands, totalFilesChanged: entry.totalFilesChanged,
    fileSize: entry.files.reduce((n, f) => n + f.offset, 0),
    rolloutPath: paths[0], rolloutPaths: paths, referencedImages: [...entry.referencedImages],
    usage: normalizeUsage("codex", entry.usage),
  };
}
