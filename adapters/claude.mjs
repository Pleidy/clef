import { contentImages } from "../core/session-content.mjs";
import { CLI_INSTALL } from "../core/cli-install.mjs";
import { open, readFile, readdir, stat } from "node:fs/promises";
/**
 * Claude Code CLI adapter (`claude -p --output-format stream-json --verbose`).
 *
 * Stage 0 verified:
 *  - `--strict-mcp-config --mcp-config <empty-mcp.json>` yields `mcp_servers: []`
 *  - `-n <title>` natively sets the Claude session title
 *  - `--permission-mode plan` for read-only; `--permission-mode acceptEdits` +
 *    `--disallowed-tools` destructive blocklist for writable (captures denials in `result.permission_denials`)
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { APP_ROOT, STATE_DIR, atomicWriteJson, readJsonSafe, workerMcpConfig, ensureDirs, ensureMasterMcpFile, truncateText } from "../core/store-base.mjs";
import { execGit } from "../core/git.mjs";
import { validateProxyGuard } from "../core/proxy-guard.mjs";
import { PERMISSION_MODES, resolvePermissionMode } from "../core/permissions.mjs";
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
  model = "",
  effort = "", fast = false, allowMasterOrchestration = true,
  role = "worker",
  isolation = null,
  clefInstructions = "",
}) {
  ensureDirs();
  const bin = resolveClaudeBin();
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
  if (customProvider) {
    // Keep credentials in childEnv. A fixed helper reads the key from that environment;
    // high-priority empty values override stale user-level API credentials.
    args.push("--settings", JSON.stringify({
      env: { ANTHROPIC_BASE_URL: customProvider.baseUrl, ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_API_KEY: "", ...proxyEnv },
      apiKeyHelper: "/usr/bin/printenv AGENT_BRIDGE_CUSTOM_API_KEY",
    }));
  } else if (authMode === "oauth") {
    const oauthBase = JSON.parse(CLAUDE_OAUTH_SETTINGS);
    args.push("--settings", JSON.stringify({ ...oauthBase, env: { ...oauthBase.env, ...proxyEnv } }));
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
      if (cb.type === "tool_use") {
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
        ctx.toolMap = ctx.toolMap || new Map();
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
          output: truncateText(content, 1500),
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
    if (ctx.isError && raw.result) {
      ctx.errorMessage = String(raw.result);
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

export async function prepareEnv({ job, custom, childEnv, profile, proxyCheck, run }) {
  if ((job.role === "worker" || job.headless) && resolvePermissionMode(job) !== "read-only") childEnv.MCP_TOOL_TIMEOUT = "43200000";
  let proxyEnv = {};
  const oauth = !custom && profile.authMode === "oauth";
  {
    if (custom || oauth) for (const key of AUTH_ENV) delete childEnv[key];
    if (custom) {
      childEnv.ANTHROPIC_BASE_URL = custom.baseUrl;
      childEnv.ANTHROPIC_AUTH_TOKEN = custom.apiKey;
      childEnv.ANTHROPIC_API_KEY = "";
    } else if (oauth) childEnv.ANTHROPIC_BASE_URL = "https://api.anthropic.com";
    const guard = await proxyCheck(profile.proxyGuard);
    proxyEnv = guard.env;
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
    const validOAuthMethod = !status?.authMethod || ["claude.ai", "oauth_token", "oauth"].includes(status.authMethod);
    if (status?.loggedIn !== true || status?.apiKeySource || !validOAuthMethod) {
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
    return new URL(rawUrl.trim()).host || "";
  } catch {
    return "";
  }
}

function readClaudeRelayHint(home) {
  try {
    const file = join(home, ".claude", "settings.json");
    if (!existsSync(file)) return { relayHost: "", hasRelayCreds: false };
    const cfg = JSON.parse(readFileSync(file, "utf8"));
    const env = cfg?.env && typeof cfg.env === "object" ? cfg.env : {};
    const baseUrl = typeof env.ANTHROPIC_BASE_URL === "string" ? env.ANTHROPIC_BASE_URL.trim() : "";
    const host = extractHost(baseUrl);
    const isThirdPartyHost = Boolean(host && host !== "api.anthropic.com");
    const hasRelayCreds = Boolean(
      (typeof env.ANTHROPIC_AUTH_TOKEN === "string" && env.ANTHROPIC_AUTH_TOKEN.trim()) ||
      (typeof env.ANTHROPIC_API_KEY === "string" && env.ANTHROPIC_API_KEY.trim())
    );
    return { relayHost: isThirdPartyHost ? host : "", hasRelayCreds };
  } catch {
    return { relayHost: "", hasRelayCreds: false };
  }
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
  const bin = resolveClaudeBin({ env, home });
  const settings = settingsReader();
  const claudeCfg = settings.providers?.claude || {};
  const { relayHost, hasRelayCreds } = readClaudeRelayHint(home);
  const loginCommand = buildClaudeOAuthLoginCommand(claudeCfg.proxyGuard);

  const cleanEnv = { ...env };
  for (const key of CLAUDE_STRIP_ENV) delete cleanEnv[key];
  cleanEnv.ANTHROPIC_BASE_URL = "https://api.anthropic.com";

  let oauthStatus = null;
  let missing = false;
  let probeUnknown = false;
  try {
    const { stdout = "" } = await run(bin, ["--settings", CLAUDE_OAUTH_SETTINGS, "auth", "status"], {
      env: cleanEnv,
      timeout: 10_000,
      maxBuffer: 128 * 1024,
      encoding: "utf8",
    });
    oauthStatus = JSON.parse(stdout);
  } catch (err) {
    if (err?.code === "ENOENT") missing = true;
    else if (err?.stdout) {
      try { oauthStatus = JSON.parse(err.stdout); } catch {}
    }
    probeUnknown = !missing && !oauthStatus;
  }

  if (missing) {
    return {
      provider: "claude",
      installed: false,
      loggedIn: false,
      oauthLoggedIn: false,
      relayHost,
      status: "missing",
      method: "none",
      summary: "未安装 Claude Code CLI",
      detail: "请先安装 claude CLI 后再刷新检测。",
      loginCommand,
      loginLabel: "发起官方 OAuth 授权",
      canAuthorize: false,
    };
  }

  const validOAuthMethod = !oauthStatus?.authMethod || ["claude.ai", "oauth_token", "oauth"].includes(oauthStatus.authMethod);
  const oauthLoggedIn = oauthStatus?.loggedIn === true && !oauthStatus?.apiKeySource && validOAuthMethod;
  const authMode = claudeCfg.authMode === "oauth" ? "oauth" : "native_env";

  if (oauthLoggedIn) {
    const usingRelay = authMode !== "oauth" && (relayHost || hasRelayCreds);
    return {
      provider: "claude",
      installed: true,
      loggedIn: true,
      oauthLoggedIn: true,
      relayHost,
      status: usingRelay ? "warn" : "ok",
      method: "oauth",
      summary: usingRelay ? "官方 OAuth 已就绪（当前仍为环境配置模式）" : "已授权（官方 OAuth 订阅）",
      detail: usingRelay
        ? `已检测到本机官方 OAuth 登录态，但当前模式沿用 ~/.claude/settings.json（${relayHost || "中转凭据"}）。建议在下方切换为「官方 OAuth 订阅」。`
        : "使用官方订阅 OAuth 凭据，启动时自动屏蔽中转环境变量。",
      loginCommand,
      loginLabel: "重新授权",
      canAuthorize: true,
    };
  }

  if (authMode !== "oauth" && (relayHost || hasRelayCreds)) {
    return {
      provider: "claude",
      installed: true,
      loggedIn: false,
      oauthLoggedIn: false,
      relayHost,
      status: "warn",
      method: "relay_env",
      summary: "检测到中转环境变量覆盖，官方 OAuth 尚未授权",
      detail: `当前 ~/.claude/settings.json 指向 ${relayHost || "第三方 API 凭据"}。点击右侧按钮将自动隔离中转并拉起官方浏览器授权，不修改你的原配置文件。`,
      loginCommand,
      loginLabel: "发起官方 OAuth 授权",
      canAuthorize: true,
    };
  }

  if (authMode !== "oauth" && ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"].some((key) => env[key])) {
    return { provider: "claude", installed: true, loggedIn: true, status: "ok", method: "native_env", summary: "本机环境认证已配置", detail: "CLI 将使用本机环境中的认证配置；未远端校验密钥。", canAuthorize: true, loginCommand, loginLabel: "发起官方 OAuth 授权" };
  }
  return {
    provider: "claude",
    installed: true,
    loggedIn: false,
    oauthLoggedIn: false,
    relayHost: "",
    status: probeUnknown ? "warn" : "unauthenticated",
    method: "none",
    summary: probeUnknown ? "Claude Code 授权暂未确认" : "尚未授权 Claude Code CLI",
    detail: probeUnknown ? "授权探测失败或超时，请重新检测。" : "无需安装 Claude 桌面版，点击右侧按钮将拉起浏览器完成官方 OAuth 登录。",
    loginCommand,
    loginLabel: "发起官方 OAuth 授权",
    canAuthorize: true,
  };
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
  const files = [];
  const root = join(home, ".claude/projects");
  for (const dir of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!dir.isDirectory()) continue;
    const folder = join(root, dir.name);
    for (const file of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
      const path = join(folder, file.name);
      const info = await stat(path).catch(() => null);
      if (info) files.push({ path, ...info });
    }
  }
  for (const file of files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 30)) {
    let handle;
    try {
      handle = await open(file.path, "r");
      const length = Math.min(file.size, 128 * 1024), buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, file.size - length);
      for (const line of buffer.toString("utf8").split("\n")) {
        try {
          const rec = JSON.parse(line), id = rec.message?.model || rec.requestedModel || rec.model;
          if (validModel(id) && id && id !== "<synthetic>" && !byId.has(id)) {
            byId.set(id, item(id, id, descriptor.catalog.efforts));
          }
        } catch {}
      }
    } catch {} finally { await handle?.close(); }
  }
  return [...byId.values()];
}

const integration = {
  files: (home) => ({ claude: join(home, ".claude.json"), settings: join(home, ".claude", "settings.json"), skill: join(home, ".claude", "skills", "agent", "SKILL.md") }),
  state({ files, read, pluginDir }) {
    const claude = read("claude"), settings = read("settings");
    const dirs = typeof settings.env?.CLAUDE_CODE_PLUGIN_DIRS === "string" ? settings.env.CLAUDE_CODE_PLUGIN_DIRS.split(":") : [];
    const mcp = Boolean(claude.mcpServers?.clef), clefWatch = dirs.includes(pluginDir);
    return { mcp, skill: existsSync(files.skill), clefWatch, agentWatch: clefWatch, enabled: mcp && clefWatch, partial: mcp !== clefWatch,
      needsRepair: mcp && !mcpPathsExist(claude.mcpServers.clef.command, claude.mcpServers.clef.args) };
  },
  async change({ files, enabled, before, cli, nodePath, serverPath, commandRunner, cliEnvironment, readObject, atomicJson, updatePluginDirs, pluginDir }) {
    if (!cli.path) throw new Error(`未找到 ${cli.name} CLI，请安装后重试`);
    const check = (settings) => {
      if (settings.env !== undefined && (!settings.env || typeof settings.env !== "object" || Array.isArray(settings.env))) throw new Error("Claude env 配置无效");
      if (settings.env?.CLAUDE_CODE_PLUGIN_DIRS !== undefined && typeof settings.env.CLAUDE_CODE_PLUGIN_DIRS !== "string") throw new Error("Claude 插件目录配置必须是字符串");
    };
    check(readObject(files.settings));
    const alreadyMcp = before.targets.claude.mcp;
    const repair = enabled && before.targets.claude.needsRepair;
    if (repair) await commandRunner(cli.path, ["mcp", "remove", "-s", "user", "clef"], { encoding: "utf8", timeout: 20_000, env: cliEnvironment() });
    if ((enabled || alreadyMcp) && (!(enabled && alreadyMcp) || repair)) {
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
  },
};

export const descriptor = {
  install: CLI_INSTALL.claude, resolveBin: resolveClaudeBin,
  id: "claude", order: 20, aliases: [], label: "Claude Code", color: "#c66d40", binEnv: "CLEF_CLAUDE_BIN", binName: "claude",
  catalog: { models: ["", "opus", "sonnet", "haiku", "claude-opus-5-5"], efforts: ["", "low", "medium", "high", "xhigh", "max"], defaultModel: "", defaultEffort: "" },
  defaults: { permissionMode: "ask", guardrails: { enabled: true, text: "1. 仅改动本次目标直接涉及的代码，严禁顺手重构无关旧逻辑、批量调整代码风格或增删无关注释。\n2. 直接给出改动与验证结论，避免冗长铺垫。" },
    extraProfileFields: { authMode: "native_env", proxyGuard: { enabled: false, proxyUrl: "http://127.0.0.1:7897", allowedRegions: [], blockedRegions: [] } } },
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
