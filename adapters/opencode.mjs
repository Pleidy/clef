import { CLI_INSTALL } from "../core/cli-install.mjs";
import { join } from "node:path";
import { resolvePermissionMode, PERMISSION_MODES } from "../core/permissions.mjs";
import { APP_ROOT, clefMcpEnv } from "../core/store-base.mjs";
import { quoteShell, resolveCliBin, mcpPathsExist } from "../core/shell.mjs";
import { CLAUDE_WORKER_DISALLOWED_TOOLS, bashPatterns } from "../core/policy.mjs";
import { addUsage } from "../core/usage-math.mjs";

export const resolveOpenCodeBin = (context) => resolveCliBin("opencode", "CLEF_OPENCODE_BIN", context);
export function permissionConfig(mode = "ask", version = "1.2.9") {
  const full = mode === "full-access" || mode === "turbo", readonly = mode === "read-only", review = mode === "auto-review";
  const rules = full ? { "*": "allow" } : { "*": "allow", read: "allow", glob: "allow", grep: "allow", edit: readonly ? "deny" : "allow",
    external_directory: review ? "allow" : "ask", webfetch: review ? "allow" : "ask", websearch: review ? "allow" : "ask",
    bash: { "*": readonly ? "ask" : "allow", ...Object.fromEntries(bashPatterns(CLAUDE_WORKER_DISALLOWED_TOOLS).map((p) => [p,"ask"])),
      ...(!review ? Object.fromEntries(["curl *","wget *","git fetch*","git pull*","git push*","git clone*","npm install*","npm ci*","pip install*"].map((p) => [p,"ask"])) : {}) } };
  if (Number(version.split(".")[0]) < 2) return rules;
  return Object.entries(rules).flatMap(([action,value]) => typeof value === "string" ? [{ action: action === "bash" ? "shell" : action, resource: "*", effect: value }]
    : Object.entries(value).map(([resource,effect]) => ({ action: action === "bash" ? "shell" : action, resource,effect })));
}

export function buildCommand({ cliEnv = process.env, prompt, cwd = process.cwd(), mode = "new", nativeSessionId, title, model = "", effort = "", permissionMode, readOnly, role = "worker", allowMasterOrchestration = true, customProvider, officialProviders, cliVersion = "1.2.9", mcpEnvironment = process.env }) {
  const permission = resolvePermissionMode({ permissionMode, readOnly }), v2 = Number(cliVersion.split(".")[0]) >= 2;
  const rules = permissionConfig(readOnly ? "read-only" : permission, cliVersion), agent = readOnly === true ? "plan" : "build";
  const clef = { type: "local", command: [process.execPath, join(APP_ROOT, "mcp/server.mjs")],
    environment: { ...clefMcpEnv(mcpEnvironment), AGENT_BRIDGE_CALLER: "opencode", AGENT_BRIDGE_ROLE: role },
    ...(v2 ? { disabled: !allowMasterOrchestration, protocol: "legacy", timeout: { execution: 43_200_000 } } : { enabled: allowMasterOrchestration, timeout: 43_200_000 }) };
  const config = v2 ? { permissions: rules, agents: { [agent]: { permissions: rules } }, mcp: { servers: { clef } } }
    : { permission: rules, agent: { [agent]: { permission: rules } }, mcp: { clef } };
  if (!customProvider && cliEnv.OPENCODE_CONFIG_CONTENT) {
    const inherited = JSON.parse(cliEnv.OPENCODE_CONFIG_CONTENT);
    for (const [name, value] of Object.entries(inherited)) {
      if (!(name in config)) config[name] = value;
      else if (name === "mcp" && value) config.mcp = v2 ? { ...value, servers: { ...value.servers, ...config.mcp.servers } } : { ...value, ...config.mcp };
    }
  }
  if (officialProviders) config.enabled_providers = officialProviders;
  let selectedModel = model;
  if (customProvider) {
    const providerId = `clef-${customProvider.id}`;
    const transport = { anthropic: "anthropic", "openai-responses": "openai", "openai-chat": "openai-compatible" }[customProvider.protocol];
    const baseURL = /\/v1\/?$/.test(customProvider.baseUrl) ? customProvider.baseUrl : `${customProvider.baseUrl.replace(/\/$/, "")}/v1`;
    const settings = { baseURL, apiKey: "{env:AGENT_BRIDGE_CUSTOM_API_KEY}" };
    if (customProvider.protocol === "anthropic" && customProvider.credentialType === "bearer") {
      settings.headers = { Authorization: "Bearer {env:AGENT_BRIDGE_CUSTOM_API_KEY}" };
    }
    const provider = { name: customProvider.id, env: ["AGENT_BRIDGE_CUSTOM_API_KEY"], models: { [model]: { name: model } },
      ...(v2 ? { package: `@opencode/ai/providers/${transport}`, settings } : { npm: `@ai-sdk/${transport}`, options: settings }) };
    config[v2 ? "providers" : "provider"] = { [providerId]: provider };
    selectedModel = `${providerId}/${model}`;
  }
  const args = ["run", "--format", "json", "--dir", cwd, "--agent", agent];
  if (title) args.push("--title", title);
  if (selectedModel) args.push("-m", selectedModel);
  if (effort) args.push("--variant", effort);
  if (mode !== "new" && nativeSessionId) { args.push("-s", nativeSessionId); if (mode === "fork") args.push("--fork"); }
  return { bin: resolveOpenCodeBin({ env: cliEnv }), args, cwd, stdinText: String(prompt || ""), model: selectedModel || null, effort: effort || null, sandbox: permission,
    env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(config), OPENCODE_PERMISSION: JSON.stringify(rules) } };
}

export function normalizeUsage(raw) {
  if (!raw) return null;
  const input = Number(raw.input || 0), output = Number(raw.output || 0), cacheRead = Number(raw.cache?.read || 0), cacheWrite = Number(raw.cache?.write || 0), reasoning = Number(raw.reasoning || 0);
  return { input: input + cacheRead + cacheWrite, cacheRead, cacheWrite, output, reasoning, total: Number(raw.total) || Number(input + cacheRead + cacheWrite + output + reasoning), ...(raw.costUsd !== undefined ? { costUsd: raw.costUsd } : {}) };
}
export function parseStreamLine(raw, ctx) {
  const out = [], part = raw.part || {};
  if (raw.sessionID) ctx.nativeSessionId = raw.sessionID;
  if (raw.type === "text") { ctx.lastMessage = part.text || ""; ctx.finalMessage = part.text || ctx.finalMessage; out.push({ type: "message", text: part.text || "", phase: "final" }); }
  if (raw.type === "reasoning") out.push({ type: "thinking", text: part.text || "", status: "completed" });
  if (raw.type === "tool_use") {
    const error = part.state?.error || "", denied = /permission|denied|rejected|not allowed|CLEF_DENIED/i.test(error);
    const detail = JSON.stringify({ input: part.state?.input, output: part.state?.output, error });
    if (denied) (ctx.deniedActions ||= []).push({ tool_name: part.tool, tool_input: part.state?.input, reason: error });
    out.push({ type: "action", id: part.callID || part.id, kind: denied ? "deniedAction" : part.tool === "bash" ? "commandExecution" : ["edit", "write", "patch"].includes(part.tool) ? "fileChange" : "toolCall",
      label: part.state?.title || part.tool || "工具调用", detail, output: typeof part.state?.output === "string" ? part.state.output : JSON.stringify(part.state?.output) || error,
      denied: Boolean(denied), status: denied ? "denied" : part.state?.status === "error" ? "error" : "completed" });
  }
  if (raw.type === "step_finish") {
    ctx.usage = ctx.usage ? { ...ctx.usage, ...Object.fromEntries(["input", "output", "reasoning", "total"].map((key) => [key, (ctx.usage[key] || 0) + (part.tokens?.[key] || 0)])), cache: { read: (ctx.usage.cache?.read || 0) + (part.tokens?.cache?.read || 0), write: (ctx.usage.cache?.write || 0) + (part.tokens?.cache?.write || 0) } } : part.tokens;
    ctx.cost = (ctx.cost || 0) + (part.cost || 0);
    if (ctx.usage) ctx.usage.costUsd = ctx.cost;
    if (part.reason !== "tool-calls") ctx.turnCompleted = true;
  }
  if (raw.type === "error") { ctx.isError = true; ctx.errorMessage = raw.error?.data?.message || raw.error?.message || raw.error?.name || "OpenCode error"; out.push({ type: "error", message: ctx.errorMessage }); }
  return out;
}
export function takeoverCommand(id, cwd) { return `${quoteShell(process.execPath)} ${quoteShell(join(APP_ROOT, "core/provider-terminal.mjs"))} opencode ${quoteShell(id)} ${quoteShell(cwd || process.cwd())}`; }
export async function prepareEnv({ run, childEnv, job, custom, native }) {
  const result = await run(resolveOpenCodeBin({ env: childEnv }), ["--version"], { encoding: "utf8", timeout: 10_000, env: childEnv });
  const model = custom ? job.model || custom.models?.[0]?.id || custom.modelProfiles?.[0]?.model : job.model;
  if (custom && !model) throw new Error("OpenCode 自定义服务商需要指定模型");
  let officialProviders;
  if (native?.mode === "oauth") {
    officialProviders = native.official;
    if (!officialProviders?.length) throw Error("未检测到 OpenCode 官方服务商凭据");
    if (model && !officialProviders.includes(model.split("/")[0])) throw Error("所选模型不属于当前 OpenCode 官方服务商");
  }
  return { commandOptions: { officialProviders, cliVersion: String(result.stdout).match(/\d+\.\d+\.\d+/)?.[0] || "1.2.9", model } };
}
export async function listModels({ run, item, validModel, env = process.env, cwd }) {
  const result = await run(resolveOpenCodeBin({ env }), ["models"], { env, cwd, encoding: "utf8", timeout: 15000 });
  return String(result.stdout).split(/\r?\n/).map((s) => s.trim()).filter((id) => validModel(id) && id.includes("/")).map((id) => item(id));
}
export async function authProbe({ run, env, home }) {
  const loginCommand = descriptor.loginCommand();
  try { const result = await run(resolveOpenCodeBin({ env, home }), ["auth", "list"], { env, encoding: "utf8", timeout: 10_000 });
    const loggedIn = /[1-9]\d* credentials?|●|✓/.test(result.stdout || "");
    return { provider: "opencode", installed: true, loggedIn, status: loggedIn ? "ok" : "unauthenticated", summary: loggedIn ? "本机已配置服务商" : "尚未配置 OpenCode 服务商", detail: "使用本机 OpenCode 配置，或选择 Clef API Key 服务商。", canAuthorize: true, loginLabel: "终端登录", loginCommand };
  } catch (error) {
    const missing = error.code === "ENOENT", unknown = error.killed || error.code === "ETIMEDOUT";
    return { provider: "opencode", installed: !missing, loggedIn: false, status: missing ? "missing" : unknown ? "warn" : "unauthenticated",
      summary: missing ? "未安装 OpenCode CLI" : unknown ? "OpenCode 授权暂未确认" : "尚未配置 OpenCode 服务商", detail: missing ? "请安装后重新检测。" : "运行 opencode auth login，或选择 Clef API Key 服务商。", canAuthorize: !missing, loginCommand };
  }
}
const integration = {
  files: (home) => ({ opencode: join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "opencode/opencode.json") }),
  state: ({ read }) => { const config = read("opencode"), server = config.mcp?.servers?.clef || config.mcp?.clef; return { mcp: Boolean(server), enabled: Boolean(server) && server.enabled !== false && server.disabled !== true,
    needsRepair: Boolean(server) && !mcpPathsExist(server.command?.[0], server.command?.slice(1)) }; },
  async change({ files, enabled, cli, nodePath, serverPath, commandRunner, cliEnvironment, readObject, atomicJson }) {
    const result = cli.path ? await commandRunner(cli.path, ["--version"], { encoding: "utf8", timeout: 10_000, env: cliEnvironment() }) : { stdout: "" };
    const v2 = Number(String(result.stdout).match(/\d+/)?.[0]) >= 2, config = readObject(files.opencode);
    config.mcp ||= {}; const servers = v2 ? (config.mcp.servers ||= {}) : config.mcp;
    if (enabled) servers.clef = { type: "local", command: [nodePath, serverPath], environment: { AGENT_BRIDGE_CALLER: "opencode" }, ...(v2 ? { timeout: { execution: 43_200_000 }, protocol: "legacy" } : { timeout: 43_200_000 }) };
    else { delete config.mcp.clef; if (config.mcp.servers) delete config.mcp.servers.clef; }
    atomicJson(files.opencode, config);
  },
};
export const descriptor = {
  residentTransport: "acp",
  install: CLI_INSTALL.opencode, resolveBin: resolveOpenCodeBin,
  id: "opencode", order: 40, aliases: [], label: "OpenCode", color: "#8058c7", binEnv: "CLEF_OPENCODE_BIN", binName: "opencode", experimental: true,
  catalog: { models: [""], efforts: ["", "low", "medium", "high", "max"], defaultModel: "", defaultEffort: "" },
  defaults: { permissionMode: "ask", guardrails: { enabled: true, text: "" }, extraProfileFields: {} },
  customProtocols: ["anthropic", "openai-chat", "openai-responses"],
  capabilities: { transport: "exec", steering: "queue", interrupt: "signal", resume: "replay", approvals: "launch-flags", rewind: false, compact: false, contextUsage: false, imagePrompts: false, fork: true, master: true, takeover: "tui", nativeSessions: false, quota: false, streaming: "block", permissionModes: PERMISSION_MODES },
  successRule: "exitCode", interruptSignal: "SIGINT", callerWaitStrategy: "blocking", prepareEnv, normalizeUsage,
  mergeUsage: (previous, raw) => ({ usage: raw ? addUsage(previous?.usage, normalizeUsage(raw)) : previous?.usage || null }),
  takeoverCommand, terminalArgs: (spec) => [
    ...(spec.args.includes("-s") ? ["-s", spec.args[spec.args.indexOf("-s") + 1]] : []),
    ...(spec.model ? ["-m", spec.model] : []),
    ...(spec.args.includes("--variant") ? ["--variant", spec.args[spec.args.indexOf("--variant") + 1]] : []),
    ...(spec.args.includes("--agent") ? ["--agent", spec.args[spec.args.indexOf("--agent") + 1]] : []),
  ],
  loginCommand: () => `${quoteShell(resolveOpenCodeBin())} auth login`, authProbe, listModels, integration,
};
