import { contentImages } from "../core/session-content.mjs";
import { CLI_INSTALL } from "../core/cli-install.mjs";
import { readFile, readdir, stat } from "node:fs/promises";
/**
 * Claude Code CLI adapter (`claude -p --output-format stream-json --verbose`).
 *
 * Stage 0 verified:
 *  - `--strict-mcp-config --mcp-config <empty-mcp.json>` yields `mcp_servers: []`
 *  - `-n <title>` natively sets the Claude session title
 *  - `--permission-mode plan` for read-only; `--permission-mode acceptEdits` +
 *    `--disallowed-tools` destructive blocklist for writable (captures denials in `result.permission_denials`)
 */

import { existsSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { AGENT_SKILL_MARKER, APP_ROOT, STATE_DIR, atomicWriteJson, readJsonSafe, workerMcpConfig, ensureDirs, ensureMasterMcpFile, truncateText } from "../core/store-base.mjs";
import { execGit } from "../core/git.mjs";
import { validateProxyGuard } from "../core/proxy-guard.mjs";
import { PERMISSION_MODES, resolvePermissionMode } from "../core/permissions.mjs";
import { claudeProxyEnv } from "../core/proxy-guard.mjs";
import { addUsage } from "../core/usage-math.mjs";
import { quoteShell, resolveCliBin, mcpPathsExist } from "../core/shell.mjs";
import { observeQuota, parseClaudeQuota } from "../core/quota-events.mjs";

import { CLAUDE_READONLY_ALLOWED_TOOLS } from "../core/policy.mjs";
export { CLAUDE_READONLY_ALLOWED_TOOLS } from "../core/policy.mjs";

export const CLAUDE_OAUTH_SETTINGS = JSON.stringify({
  apiKeyHelper: "",
  env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com", ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_API_KEY: "" },
});

export const resolveClaudeBin = (context) => resolveCliBin("claude", "CLEF_CLAUDE_BIN", context);

export function mergedWorkerMcpFile(cwd, writable, repoCwd = "") {
  const object = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const read = (file) => object(readJsonSafe(file, {}));
  let project = cwd;
  try { project = execGit(["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim(); } catch {}
  if (!repoCwd) {
    try { repoCwd = dirname(realpathSync(resolve(cwd, execGit(["-C", cwd, "rev-parse", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim()))); } catch { repoCwd = project; }
  }
  const roots = [...new Set([repoCwd, project])];
  const user = read(join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json"));
  const approvals = roots.map((root) => object(object(user.projects)[root]));
  const scopes = [...approvals, ...roots.flatMap((root) => [read(join(root, ".claude/settings.json")), read(join(root, ".claude/settings.local.json"))])];
  const enabled = new Set(approvals.flatMap((scope) => scope.enabledMcpjsonServers || []));
  const disabled = new Set(scopes.flatMap((scope) => scope.disabledMcpjsonServers || []));
  const enableAll = approvals.reduce((value, scope) => scope.enableAllProjectMcpServers ?? value, false) === true;
  const projectServers = Object.assign({}, ...roots.map((root) => object(read(join(root, ".mcp.json")).mcpServers)));
  const approved = Object.fromEntries(Object.entries(projectServers).filter(([name]) => (enableAll || enabled.has(name)) && !disabled.has(name)));
  const mcpServers = Object.assign({}, object(user.mcpServers), ...approvals.map((scope) => object(scope.mcpServers)), approved);
  for (const name of new Set(scopes.flatMap((scope) => scope.disabledMcpServers || []))) delete mcpServers[name];
  delete mcpServers.clef;
  delete mcpServers["agent-bridge"];
  if (writable) mcpServers.clef = workerMcpConfig("claude");
  const key = createHash("sha1").update(`${cwd}:${writable}`).digest("hex").slice(0, 12);
  const file = join(STATE_DIR, `worker-claude-${key}-mcp.json`);
  atomicWriteJson(file, { mcpServers }, { mode: 0o600 });
  return file;
}

export function buildCommand({
  mode = "new",
  nativeSessionId = "",
  forkNativeMessageId = "",
  prompt,
  cwd,
  title = "",
  readOnly = undefined,
  permissionMode,
  authMode = "native_env",
  customProvider,
  proxyEnv = {},
  cliEnv = process.env,
  model = "",
  effort = "", fast = false, allowMasterOrchestration = true,
  role = "worker",
  isolation = null,
  clefInstructions = "",
}) {
  ensureDirs();
  const bin = resolveClaudeBin({ env: cliEnv });
  const permission = resolvePermissionMode({ permissionMode, readOnly });
  const isMaster = allowMasterOrchestration && role === "master";
  const isWorkerMcp = allowMasterOrchestration && role === "worker";
  const mcpConfigPath = isMaster ? ensureMasterMcpFile() : mergedWorkerMcpFile(cwd || process.cwd(), isWorkerMcp, isolation?.repoCwd);
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--strict-mcp-config",
    "--mcp-config",
    mcpConfigPath,
  ];

  if (mode === "resume" && nativeSessionId) {
    args.push("--resume", nativeSessionId);
  } else if (mode === "fork" && nativeSessionId) {
    args.push("--resume", nativeSessionId, "--fork-session", ...(forkNativeMessageId ? ["--resume-session-at", forkNativeMessageId] : []));
  } else if (title) {
    args.push("-n", title);
  }

  const cliMode = readOnly === true ? "plan" : permission === "full-access" ? "bypassPermissions" : "default";
  args.push("--permission-mode", cliMode);
  if (clefInstructions) args.push("--append-system-prompt", clefInstructions);
  if (isMaster || isWorkerMcp || readOnly) args.push("--allowed-tools", [...(readOnly ? CLAUDE_READONLY_ALLOWED_TOOLS : []), ...(isMaster || isWorkerMcp ? ["mcp__clef__*"] : [])].join(","));
  if (customProvider?.credentialType) {
    const unused = customProvider.credentialType === "bearer" ? "ANTHROPIC_API_KEY" : "ANTHROPIC_AUTH_TOKEN";
    args.push("--settings", JSON.stringify({ env: { ANTHROPIC_BASE_URL: customProvider.baseUrl, [unused]: "", ...proxyEnv }, apiKeyHelper: "" }));
  } else if (customProvider) {
    // Keep credentials in childEnv. A fixed helper reads the key from that environment;
    // high-priority empty values override stale user-level API credentials.
    args.push("--settings", JSON.stringify({
      env: { ANTHROPIC_BASE_URL: customProvider.baseUrl, ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_API_KEY: "", ...proxyEnv },
      apiKeyHelper: "/usr/bin/printenv AGENT_BRIDGE_CUSTOM_API_KEY",
    }));
  } else if (authMode === "oauth") {
    args.push("--settings", oauthSettings(proxyEnv));
  }
  else if (Object.keys(proxyEnv).length) args.push("--settings", JSON.stringify({ env: proxyEnv }));

  const settingsIndex = args.indexOf("--settings");
  const settings = settingsIndex < 0 ? {} : JSON.parse(args[settingsIndex + 1]);
  settings.fastMode = fast;
  if (permission !== "full-access" || readOnly) settings.hooks = { PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: `${quoteShell(process.execPath)} ${quoteShell(join(APP_ROOT, "core/exec-permission-hook.mjs"))}` }] }] };
  if (settingsIndex < 0) args.push("--settings", JSON.stringify(settings));
  else args[settingsIndex + 1] = JSON.stringify(settings);

  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);

  return {
    bin,
    args,
    cwd: cwd || process.cwd(),
    stdinText: String(prompt || ""),
    model: model || null,
    effort: effort || null,
    sandbox: readOnly === true ? "read-only" : cliMode,
    env: { CLEF_PERMISSION_MODE: permission, CLEF_TASK_READ_ONLY: readOnly ? "1" : "0" },
  };
}

// Some CLI versions put the upstream status only in the human-readable result.
// Return allowlisted diagnostics without copying a gateway's response body.
function providerErrorSummary(raw, description) {
  const status = Number(raw.apiErrorStatus ?? raw.error?.status ?? /\b(?:HTTP(?:\/\d(?:\.\d)?)?|API error)\s*[: ]\s*([45]\d\d)\b/i.exec(description)?.[1]);
  const code = typeof raw.error === "string" ? raw.error : raw.error?.type;
  const messages = { model_not_found: "模型或接口未找到", authentication_failed: "认证失败", rate_limit: "请求限流",
    permission_denied: "服务商拒绝访问", invalid_request: "请求参数无效" };
  let detail = Object.hasOwn(messages, code) ? messages[code] : "";
  if (!detail && /selected model|unknown model|model.{0,60}(?:not found|does not exist|not supported|not available)/i.test(description)) detail = "请检查模型 ID、访问权限与服务地址";
  if (Number.isInteger(status) && status >= 400 && status <= 599) {
    const byStatus = { 400: "请求参数无效，请检查模型与协议", 401: "认证失败", 403: "服务商拒绝访问", 404: "模型或接口未找到", 429: "请求限流或额度不足" };
    return `HTTP ${status} · ${detail || byStatus[status] || "模型请求失败"}`;
  }
  return detail;
}

/** Parse one NDJSON line from `claude -p --output-format stream-json --verbose`. */
export function parseStreamLine(raw, ctx) {
  const out = [];
  if (!raw || typeof raw !== "object") return out;
  if (raw.type === "rate_limit_event") observeQuota(parseClaudeQuota(raw));

  if (raw.session_id && !ctx.nativeSessionId) {
    ctx.nativeSessionId = raw.session_id;
  }

  if (raw.type === "system" && raw.subtype === "init") {
    if (raw.model) ctx.model = raw.model;
    return out;
  }

  if (raw.type === "system" && raw.subtype === "thinking_tokens") {
    const tokens = Number(raw.estimated_tokens || 0);
    if (Number.isFinite(tokens) && tokens > 0) {
      out.push({ type: "stream_delta", thinkingTokens: tokens });
    }
    return out;
  }

  if (raw.type === "stream_event" && raw.event && typeof raw.event === "object") {
    // Ignore subagent stream events so nested Task output never interleaves with main reply.
    if (raw.parent_tool_use_id != null) return out;
    const ev = raw.event;
    if (ev.type === "message_start") {
      ctx.thinkingMessageId = ev.message?.id || `claude-${(ctx.thinkingSequence = (ctx.thinkingSequence || 0) + 1)}`;
      out.push({ type: "stream_delta", reset: ["text", "thinking", "thinkingTokens", "activeTool"] });
      return out;
    }
    if (ev.type === "content_block_start" && ev.content_block) {
      if (ev.content_block.type === "thinking") ctx.thinkingBlockId = `${ctx.thinkingMessageId}:${ev.index}`;
      const cb = ev.content_block;
      if (cb.type === "tool_use" && cb.name === "TodoWrite") {
        out.push({ type: "stream_delta", reset: ["thinking", "thinkingTokens", "activeTool"] });
      } else if (cb.type === "tool_use") {
        out.push({ type: "stream_delta", activeTool: String(cb.name || "tool"), reset: ["thinking", "thinkingTokens"] });
      } else if (cb.type === "text") {
        out.push({ type: "stream_delta", reset: ["thinking", "thinkingTokens", "activeTool"] });
      } else if (cb.type === "thinking") {
        out.push({ type: "stream_delta", reset: ["activeTool"] });
      }
      return out;
    }
    if (ev.type === "content_block_delta" && ev.delta) {
      const d = ev.delta;
      if (d.type === "text_delta" && typeof d.text === "string" && d.text) {
        out.push({ type: "stream_delta", textDelta: d.text });
      } else if (d.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking) {
        out.push({ type: "stream_delta", thinkingDelta: d.thinking, thinkingId: ctx.thinkingBlockId });
      }
      return out;
    }
    return out;
  }

  if (raw.type === "assistant" && (raw.isApiErrorMessage || raw.error)) {
    const description = Array.isArray(raw.message?.content) ? raw.message.content.find(block => block.type === "text")?.text : "";
    ctx.providerError = providerErrorSummary(raw, description || "") || ctx.providerError;
  }
  if (raw.type === "assistant" && Array.isArray(raw.message?.content)) {
    for (const [index, block] of raw.message.content.entries()) {
      if (block.type === "thinking") {
        out.push({ type: "stream_delta", reset: ["thinking", "thinkingTokens"] });
        if (block.thinking) {
          out.push({ type: "thinking", id: raw.message.id ? `${raw.message.id}:${index}` : ctx.thinkingBlockId, text: block.thinking, status: "completed" });
        }
      } else if (block.type === "text") {
        out.push({ type: "stream_delta", reset: ["text"] });
        const txt = String(block.text || "").trim();
        if (txt) {
          ctx.lastMessage = txt;
          out.push({ type: "message", text: txt, phase: "commentary" });
        }
      } else if (block.type === "tool_use") {
        out.push({ type: "stream_delta", reset: ["activeTool"] });
        const name = block.name || "tool";
        const input = block.input || {};
        ctx.toolMap ||= new Map();
        if (name === "TodoWrite") {
          ctx.toolMap.set(block.id, { kind: "plan" });
          if (raw.parent_tool_use_id == null && Array.isArray(input.todos)) {
            out.push({ type: "plan", items: input.todos.map(({ content, status }) => ({ text: content, status })) });
          }
          continue;
        }
        let kind = "toolCall";
        let label = `调用工具: ${name}`;
        let detail = "";
        if (name === "Bash") {
          kind = "commandExecution";
          const cmd = String(input.command || "");
          label = `执行命令: ${truncateText(cmd, 110)}`;
          detail = cmd;
        } else if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name)) {
          kind = "fileChange";
          const fp = String(input.file_path || input.path || "");
          label = `修改文件${fp ? `: ${basename(fp)}` : ""}`;
          detail = fp;
        } else if (name === "Read") {
          const fp = String(input.file_path || input.path || "");
          label = fp ? `读取文件: ${basename(fp)}` : "读取文件";
          detail = fp ? `${fp}${input.offset ? ` (L${input.offset}${input.limit ? `+${input.limit}` : ""})` : ""}` : truncateText(JSON.stringify(input), 500);
        } else if (name === "Grep") {
          const pat = String(input.pattern || "");
          label = pat ? `搜索代码: ${truncateText(pat, 60)}` : "搜索代码";
          detail = truncateText(JSON.stringify(input), 500);
        } else if (name === "Glob") {
          const pat = String(input.pattern || "");
          label = pat ? `查找文件: ${truncateText(pat, 60)}` : "查找文件";
          detail = truncateText(JSON.stringify(input), 500);
        } else if (name === "WebSearch" || name === "WebFetch") {
          kind = "webSearch";
          label = `检索: ${truncateText(input.query || input.url || "", 100)}`;
          detail = String(input.query || input.url || "");
        } else {
          detail = truncateText(JSON.stringify(input), 500);
        }
        ctx.toolMap.set(block.id, { kind, label, detail });
        out.push({ type: "action", id: block.id, kind, label, detail, status: "running" });
      }
    }
    return out;
  }

  if (raw.type === "user" && Array.isArray(raw.message?.content)) {
    for (const block of raw.message.content) {
      if (block.type === "tool_result" && block.tool_use_id) {
        const prev = ctx.toolMap?.get(block.tool_use_id);
        if (prev?.kind === "plan") continue;
        const content =
          typeof block.content === "string"
            ? block.content
            : Array.isArray(block.content)
              ? block.content.map((c) => c.text || "").join("\n")
              : "";
        const isDenied = Boolean(block.is_error && /permission.*denied|has been denied/i.test(content));
        out.push({
          type: "action",
          id: block.tool_use_id,
          kind: isDenied ? "deniedAction" : prev?.kind || "toolCall",
          label: isDenied ? `被拒绝的操作: ${prev?.detail || prev?.label || "tool"}` : prev?.label || "工具完成",
          detail: prev?.detail || "",
          images: contentImages(Array.isArray(block.content) ? block.content : []),
          output: content,
          denied: isDenied,
          status: isDenied ? "denied" : block.is_error ? "error" : "completed",
        });
      }
    }
    return out;
  }

  if (raw.type === "result") {
    ctx.turnCompleted = true;
    ctx.isError = Boolean(raw.is_error || raw.subtype !== "success");
    if (typeof raw.result === "string" && raw.result.trim()) {
      ctx.finalMessage = raw.result.trim();
    }
    if (Array.isArray(raw.permission_denials) && raw.permission_denials.length) {
      ctx.deniedActions = raw.permission_denials;
    }
    ctx.usage = raw.usage || null;
    if (ctx.isError) {
      ctx.providerError ||= providerErrorSummary(raw, raw.result || "");
      ctx.errorMessage = ctx.providerError || String(raw.result || "Claude 请求失败");
    } else {
      // A recovered transient error should not invalidate a successful turn.
      delete ctx.providerError;
    }
    return out;
  }

  return out;
}

export function takeoverCommand(nativeSessionId, cwd) {
  if (!nativeSessionId) return "";
  const cmd = `claude --resume ${quoteShell(nativeSessionId)}`;
  return cwd ? `cd ${quoteShell(cwd)} && ${cmd}` : cmd;
}

const AUTH_ENV = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR", "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

function oauthSettings(proxyEnv) {
  const settings = JSON.parse(CLAUDE_OAUTH_SETTINGS);
  return JSON.stringify({ ...settings, env: { ...settings.env, ...proxyEnv } });
}

function isolateClaudeAuth(env, oauth) {
  for (const key of AUTH_ENV) delete env[key];
  if (oauth) env.ANTHROPIC_BASE_URL = "https://api.anthropic.com";
}

function isClaudeOAuth(status) {
  return status?.loggedIn === true && !status.apiKeySource &&
    (!status.authMethod || ["claude.ai", "oauth_token", "oauth"].includes(status.authMethod));
}

export async function prepareEnv({ job, custom, childEnv, native, profile, proxyCheck, run, networkEnv = {} }) {
  if ((job.role === "worker" || job.headless) && resolvePermissionMode(job) !== "read-only") childEnv.MCP_TOOL_TIMEOUT = "43200000";
  let proxyEnv = {};
  const oauth = !custom && profile.authMode === "oauth";
  {
    if (custom || oauth) isolateClaudeAuth(childEnv, oauth);
    if (custom) {
      childEnv.ANTHROPIC_BASE_URL = custom.baseUrl;
      childEnv.ANTHROPIC_AUTH_TOKEN = custom.credentialType === "api-key" ? "" : custom.apiKey;
      childEnv.ANTHROPIC_API_KEY = custom.credentialType === "api-key" ? custom.apiKey : "";
      const model = job.model || custom.modelProfiles?.find((p) => p.id === "default")?.model || "";
      if (job.customProviderId) Object.assign(childEnv, {
        ANTHROPIC_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model,
        ...Object.fromEntries(["haiku", "sonnet", "opus"].map((tier) => [`ANTHROPIC_DEFAULT_${tier.toUpperCase()}_MODEL`, custom.modelMap?.[tier] || model])),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      });
    }
    proxyEnv = job.customProviderId ? { ...networkEnv, ...Object.fromEntries(Object.entries(childEnv).filter(([key]) => /^ANTHROPIC_(?:MODEL|DEFAULT_.*_MODEL)$|^CLAUDE_CODE_(?:SUBAGENT_MODEL|DISABLE_NONESSENTIAL_TRAFFIC)$/.test(key))) } : (await proxyCheck(profile.proxyGuard)).env;
    if (native?.delegated) {
      const host = new URL(native.baseUrl).hostname;
      const noProxy = [...new Set([host, ...(proxyEnv.NO_PROXY || childEnv.NO_PROXY || childEnv.no_proxy || "").split(",").filter(Boolean)])].join(",");
      proxyEnv = { ...proxyEnv, NO_PROXY: noProxy, no_proxy: noProxy };
    }
    Object.assign(childEnv, proxyEnv);
  }
  return { commandOptions: { proxyEnv, authMode: oauth ? "oauth" : "native_env" }, validate: async (cmdSpec) => {
  if (oauth) {
    let status;
    try {
      const { stdout } = await run(cmdSpec.bin, ["--settings", cmdSpec.args[cmdSpec.args.indexOf("--settings") + 1] || CLAUDE_OAUTH_SETTINGS, "auth", "status"],
        { cwd: cmdSpec.cwd, env: childEnv, timeout: 10_000, maxBuffer: 128 * 1024, encoding: "utf8" });
      status = JSON.parse(stdout);
    } catch {}
    if (!isClaudeOAuth(status)) {
      throw new Error("本机尚未登录官方 Claude OAuth，请先在终端运行 claude auth login 后重试");
    }
  }
  } };
}

const validTokenCount = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const tokenCount = (value) => validTokenCount(value) ? value : 0;
export function normalizeUsage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (!["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"].some((key) => validTokenCount(raw[key]))) return null;
  const cacheRead = tokenCount(raw.cache_read_input_tokens), cacheWrite = tokenCount(raw.cache_creation_input_tokens);
  const input = tokenCount(raw.input_tokens) + cacheRead + cacheWrite, output = tokenCount(raw.output_tokens);
  return { input, cacheRead, cacheWrite, output, reasoning: tokenCount(raw.output_tokens_details?.thinking_tokens), total: input + output };
}

function extractHost(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  try {
    const url = new URL(rawUrl.trim());
    return ["http:", "https:"].includes(url.protocol) ? url.host : "";
  } catch {
    return "";
  }
}

function nativeClaudeConfig(home, env) {
  let settings = {};
  try { settings = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") return { invalid: true }; }
  const effective = { ...env, ...settings?.env };
  const host = extractHost(effective.ANTHROPIC_BASE_URL);
  const credentials = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
    "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR", "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR"]
    .some((key) => typeof effective[key] === "string" && effective[key].trim());
  const cloud = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]
    .some((key) => /^(?:1|true)$/i.test(effective[key] || ""));
  return { relayHost: host && host !== "api.anthropic.com" ? host : "", credentials: credentials || Boolean(settings?.apiKeyHelper?.trim?.()) || cloud };
}

function sanitizeHttpProxyUrl(raw, desktop = false) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const u = new URL(raw.trim());
    if ((u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password && u.hostname) {
      return (desktop ? raw.trim() : u.href).replace(/\/+$/, "");
    }
  } catch {}
  return "";
}

export function buildClaudeOAuthLoginCommand(proxyGuard = null, { desktop = false } = {}) {
  const parts = ["env"];
  // Preserve the desktop's original five unsets and literal proxy URL spelling.
  for (const key of desktop ? CLAUDE_STRIP_ENV.slice(0, 5) : CLAUDE_STRIP_ENV) parts.push("-u", key);
  const proxyUrl = proxyGuard?.enabled ? sanitizeHttpProxyUrl(proxyGuard.proxyUrl, desktop) : "";
  if (proxyUrl) {
    for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
      parts.push(`${k}=${quoteShell(proxyUrl)}`);
    }
    parts.push(`NO_PROXY=${quoteShell("127.0.0.1,localhost,::1")}`);
    parts.push(`no_proxy=${quoteShell("127.0.0.1,localhost,::1")}`);
  }
  parts.push("claude", "--settings", quoteShell(CLAUDE_OAUTH_SETTINGS), "auth", "login");
  return parts.join(" ");
}

const CLAUDE_STRIP_ENV = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
  "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];

export async function authProbe({ home, run, settingsReader, env }) {
  const profile = settingsReader().providers?.claude || {};
  const oauthOnly = profile.authMode === "oauth";
  const bin = resolveClaudeBin({ env, home });
  const base = { provider: "claude", installed: true, loggedIn: false, oauthLoggedIn: false, method: "none",
    canAuthorize: true, loginCommand: buildClaudeOAuthLoginCommand(profile.proxyGuard), loginLabel: "发起官方 OAuth 授权" };
  const childEnv = { ...env };
  const proxyEnv = claudeProxyEnv(profile.proxyGuard);
  const args = [];
  if (oauthOnly) {
    isolateClaudeAuth(childEnv, true);
    args.push("--settings", oauthSettings(proxyEnv));
  } else if (Object.keys(proxyEnv).length) args.push("--settings", JSON.stringify({ env: proxyEnv }));
  Object.assign(childEnv, proxyEnv);
  let result;
  try {
    result = await run(bin, [...args, "auth", "status"], { env: childEnv, cwd: home, timeout: 10_000, maxBuffer: 128 * 1024, encoding: "utf8" });
  } catch (error) {
    if (error.code === "ENOENT") return { ...base, status: "missing", installed: false, canAuthorize: false, summary: "未安装 Claude Code CLI" };
    result = error;
  }
  let status;
  try { status = JSON.parse(result.stdout); } catch {}
  const oauth = isClaudeOAuth(status);
  if (!oauthOnly) {
    const local = nativeClaudeConfig(home, childEnv);
    if (local.relayHost) return { ...base, method: "relay", relayHost: local.relayHost, status: "ok",
      summary: "已配置中转", detail: "沿用 Claude Code 的本机中转，连接由实际请求验证。" };
    if (!oauth && (local.credentials || status?.loggedIn === true)) return { ...base, method: "native_env", status: "ok",
      summary: "已配置本机认证", detail: "Claude Code 将使用当前环境、凭据助手或云服务商配置。" };
    if (local.invalid && !oauth) return { ...base, status: "warn", summary: "Claude Code 本机配置暂无法解析" };
  }
  if (oauth) return { ...base, status: "ok", loggedIn: true, oauthLoggedIn: true, method: "oauth",
    summary: "已授权（官方 OAuth 订阅）", detail: "Claude Code 已确认本机账号登录。", loginLabel: "重新授权" };
  return { ...base, status: status ? "unauthenticated" : "warn",
    summary: status ? "尚未授权 Claude Code CLI" : "Claude Code 认证状态暂未确认",
    detail: oauthOnly ? "当前选择了官方 OAuth 订阅。" : "当前使用本机 CLI 配置，可在终端运行 claude auth status 核对。" };
}

async function readClaudeModelCatalogCache(home, item, validModel) {
  const dir = join(home, ".claude/cache/model-catalog");
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const filePath = join(dir, entry.name);
    try {
      const [raw, info] = await Promise.all([readFile(filePath, "utf8"), stat(filePath)]);
      const data = JSON.parse(raw);
      const rawModels = data?.catalog?.config?.models;
      if (!Array.isArray(rawModels) || rawModels.length === 0) continue;
      candidates.push({
        fetchedAt: Number(data?.fetchedAt) || info.mtimeMs || 0,
        models: rawModels,
      });
    } catch {}
  }
  if (!candidates.length) return [];
  candidates.sort((a, b) => b.fetchedAt - a.fetchedAt);
  const rawModels = candidates[0].models;
  const ordered = [
    ...rawModels.filter((m) => m?.section === "main"),
    ...rawModels.filter((m) => m?.section !== "main"),
  ];
  const out = [];
  const seen = new Set();
  for (const m of ordered) {
    const id = typeof m?.id === "string" ? m.id.trim() : "";
    if (!id || !validModel(id) || seen.has(id)) continue;
    seen.add(id);
    const rawEfforts = Array.isArray(m?.runtime?.effort_levels)
      ? m.runtime.effort_levels
      : Array.isArray(m?.thinking?.effort_options)
        ? m.thinking.effort_options.map((x) => x?.id)
        : [];
    const efforts = [...new Set(rawEfforts.filter((x) => typeof x === "string" && x.trim()))];
    const label = typeof m?.name === "string" && m.name.trim() ? m.name.trim() : id;
    out.push(item(id, label, efforts));
  }
  return out;
}
export async function listModels({ home, item, validModel }) {
  const byId = new Map();
  byId.set("", item("", "跟随 CLI 默认", descriptor.catalog.efforts));
  const officialModels = await readClaudeModelCatalogCache(home, item, validModel);
  for (const m of officialModels) {
    if (!byId.has(m.id)) byId.set(m.id, m);
  }
  for (const alias of ["opus", "sonnet", "haiku"]) {
    if (!byId.has(alias)) byId.set(alias, item(alias, alias, descriptor.catalog.efforts));
  }
  return [...byId.values()];
}

const integration = {
  files: (home) => ({ claude: join(home, ".claude.json"), settings: join(home, ".claude", "settings.json"), skill: join(home, ".claude", "skills", "agent", "SKILL.md") }),
  state({ files, read, pluginDir, expectedSkill }) {
    const claude = read("claude"), settings = read("settings");
    const dirs = typeof settings.env?.CLAUDE_CODE_PLUGIN_DIRS === "string" ? settings.env.CLAUDE_CODE_PLUGIN_DIRS.split(":") : [];
    const mcp = Boolean(claude.mcpServers?.clef), clefWatch = dirs.includes(pluginDir);
    // A skill without Clef's marker belongs to the user: report it as present and never rewrite it.
    const skill = existsSync(files.skill), text = skill ? readFileSync(files.skill, "utf8") : "";
    const targetsSynced = skill && (text === expectedSkill || !text.includes(AGENT_SKILL_MARKER));
    return { mcp, skill, targetsSynced, clefWatch, agentWatch: clefWatch, enabled: mcp && clefWatch, partial: mcp !== clefWatch,
      needsRepair: mcp && (!clefWatch || !targetsSynced || !mcpPathsExist(claude.mcpServers.clef.command, claude.mcpServers.clef.args)) };
  },
  async change({ files, enabled, before, cli, nodePath, serverPath, commandRunner, cliEnvironment, readObject, atomicJson, atomicText, expectedSkill, updatePluginDirs, pluginDir }) {
    const check = (settings) => {
      if (settings.env !== undefined && (!settings.env || typeof settings.env !== "object" || Array.isArray(settings.env))) throw new Error("Claude env 配置无效");
      if (settings.env?.CLAUDE_CODE_PLUGIN_DIRS !== undefined && typeof settings.env.CLAUDE_CODE_PLUGIN_DIRS !== "string") throw new Error("Claude 插件目录配置必须是字符串");
    };
    check(readObject(files.settings));
    const alreadyMcp = before.targets.claude.mcp;
    const repair = enabled && before.targets.claude.needsRepair;
    if (!cli.path) {
      const config = readObject(files.claude);
      config.mcpServers ||= {};
      if (enabled) config.mcpServers.clef = { type: "stdio", command: nodePath, args: [serverPath], env: { AGENT_BRIDGE_CALLER: "claude" } };
      else delete config.mcpServers.clef;
      atomicJson(files.claude, config);
    } else if ((enabled || alreadyMcp) && (!(enabled && alreadyMcp) || repair)) {
      if (repair) await commandRunner(cli.path, ["mcp", "remove", "-s", "user", "clef"], { encoding: "utf8", timeout: 20_000, env: cliEnvironment() });
      const args = enabled ? ["mcp", "add", "-s", "user", "clef", "-e", "AGENT_BRIDGE_CALLER=claude", "--", nodePath, serverPath] : ["mcp", "remove", "-s", "user", "clef"];
      await commandRunner(cli.path, args, { encoding: "utf8", timeout: 20_000, maxBuffer: 64 * 1024, env: cliEnvironment() });
    }
    const settings = readObject(files.settings);
    if (settings.env !== undefined && (!settings.env || typeof settings.env !== "object" || Array.isArray(settings.env))) throw new Error("Claude env 配置无效");
    settings.env ||= {};
    const next = updatePluginDirs(settings.env.CLAUDE_CODE_PLUGIN_DIRS, pluginDir, enabled);
    if (next) settings.env.CLAUDE_CODE_PLUGIN_DIRS = next;
    else delete settings.env.CLAUDE_CODE_PLUGIN_DIRS;
    atomicJson(files.settings, settings);
    const userSkill = existsSync(files.skill) && !readFileSync(files.skill, "utf8").includes(AGENT_SKILL_MARKER);
    if (enabled && !userSkill) atomicText(files.skill, expectedSkill);
    else if (!enabled && existsSync(files.skill) && !userSkill) unlinkSync(files.skill);
  },
};

export const descriptor = {
  install: CLI_INSTALL.claude, resolveBin: resolveClaudeBin,
  id: "claude", order: 20, aliases: [], label: "Claude Code", color: "#c66d40", binEnv: "CLEF_CLAUDE_BIN", binName: "claude",
  catalog: { models: ["", "opus", "sonnet", "haiku", "claude-opus-5-5"], efforts: ["", "low", "medium", "high", "xhigh", "max"], defaultModel: "", defaultEffort: "" },
  defaults: { permissionMode: "ask", guardrails: { enabled: true, text: "1. 仅改动本次目标直接涉及的代码，严禁顺手重构无关旧逻辑、批量调整代码风格或增删无关注释。\n2. 直接给出改动与验证结论，避免冗长铺垫。" },
    extraProfileFields: { authMode: "native_env", environmentSource: "auto", proxyGuard: { enabled: false, proxyUrl: "http://127.0.0.1:7897", allowedRegions: [], blockedRegions: [] } } },
  customProtocols: ["anthropic"],
  residentTransport: "stream-json",
  capabilities: { transport: "exec", steering: "queue", interrupt: "signal", resume: "replay", approvals: "launch-flags", rewind: false, compact: false, contextUsage: false, imagePrompts: false, fastMode: true, fork: false, master: true, takeover: "tui", nativeSessions: true, quota: "passive", streaming: "token",
    permissionModes: PERMISSION_MODES },
  normalizeProfile: (src, defaults) => {
    const guard = src.proxyGuard || {};
    return { authMode: src.authMode === "oauth" ? "oauth" : "native_env", proxyGuard: {
      enabled: guard.enabled === true,
      proxyUrl: typeof guard.proxyUrl === "string" ? guard.proxyUrl : defaults.proxyGuard.proxyUrl,
      allowedRegions: Array.isArray(guard.allowedRegions) ? guard.allowedRegions : [],
      blockedRegions: Array.isArray(guard.blockedRegions) ? guard.blockedRegions : [],
    } };
  },
  validateProfile: (cfg) => {
    const next = {};
    if (cfg.authMode !== undefined) {
      if (!["native_env", "oauth"].includes(cfg.authMode)) throw new Error("无效的 Claude authMode");
      next.authMode = cfg.authMode;
    }
    if (cfg.proxyGuard !== undefined) next.proxyGuard = validateProxyGuard(cfg.proxyGuard);
    return next;
  },
  prepareEnv,
  normalizeUsage,
  mergeUsage: (previous, raw) => ({ usage: addUsage(previous?.usage, normalizeUsage(raw)) }),
  quota: ({ logsDir, recentFiles, scanFile }) => {
    for (const file of recentFiles(logsDir, /\.log(?:\.old)?$/, false).slice(0, 12)) scanFile(file, parseClaudeQuota);
  },
  integration, listModels,
  authProbe, loginCommand: buildClaudeOAuthLoginCommand, loginTitle: "Claude Code 官方 OAuth 授权", takeoverCommand,
  successRule: "exitCode", interruptSignal: "SIGTERM", callerWaitStrategy: "background-bash",
};
