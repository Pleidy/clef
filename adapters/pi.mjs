import { contentImages } from "../core/session-content.mjs";
import { CLI_INSTALL } from "../core/cli-install.mjs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { APP_ROOT, STATE_DIR, atomicWriteJson } from "../core/store-base.mjs";
import { PERMISSION_MODES, resolvePermissionMode } from "../core/permissions.mjs";
import { quoteShell, resolveCliBin, mcpPathsExist } from "../core/shell.mjs";
import { addUsage } from "../core/usage-math.mjs";

export const resolvePiBin = (context) => resolveCliBin("pi", "CLEF_PI_BIN", context);
const managedDir = (custom, model) => join(STATE_DIR, "provider-config/pi", createHash("sha256").update(`${custom.id}/${custom.protocol}/${model}`).digest("hex").slice(0, 20));
export function buildCommand({ cliEnv = process.env, prompt, cwd = process.cwd(), mode = "new", nativeSessionId, title, model = "", effort = "", permissionMode, readOnly, allowMasterOrchestration = true, role = "worker", customProvider, agentDir }) {
  const permission = resolvePermissionMode({ permissionMode, readOnly });
  const args = ["--mode", "json", "--print"];
  if (customProvider) args.push("--agent-dir", agentDir || managedDir(customProvider, model), "--session-dir", join(STATE_DIR, "pi-sessions"));
  if (mode !== "new" && nativeSessionId) args.push(mode === "fork" ? "--fork" : "--session", nativeSessionId);
  if (title) args.push("--name", title);
  const selectedModel = customProvider ? `clef-${customProvider.id}/${model}` : model;
  if (selectedModel) args.push("--model", selectedModel);
  if (effort) args.push("--thinking", effort);
  if (permission !== "full-access" || readOnly) args.push("-e", join(APP_ROOT, "adapters/pi/clef-guard.ts"));
  if (!allowMasterOrchestration) args.push("--no-mcp");
  else args.push("-e", "builtin:mcp", "-e", join(APP_ROOT, "adapters/pi/clef-mcp.ts"));
  return { bin: resolvePiBin({ env: cliEnv }), args, cwd, stdinText: String(prompt || ""), model: selectedModel || null, effort: effort || null, sandbox: permission,
    env: { CLEF_PERMISSION_MODE: permission, CLEF_TASK_READ_ONLY: readOnly === true ? "1" : "0" } };
}
export async function prepareEnv({ job, custom }) {
  if (!custom) return {};
  const model = job.model || custom.models?.[0]?.id || custom.modelProfiles?.[0]?.model;
  if (!model) throw new Error("pi 自定义服务商需要指定模型");
  const agentDir = managedDir(custom, model), api = { anthropic: "anthropic-messages", "openai-chat": "openai-completions", "openai-responses": "openai-responses" }[custom.protocol];
  const baseUrl = custom.protocol !== "anthropic" && !/\/v1\/?$/.test(custom.baseUrl) ? `${custom.baseUrl.replace(/\/$/, "")}/v1` : custom.baseUrl;
  atomicWriteJson(join(agentDir, "models.json"), { providers: { [`clef-${custom.id}`]: { baseUrl, api, apiKey: "$AGENT_BRIDGE_CUSTOM_API_KEY", ...(api === "anthropic-messages" && custom.credentialType === "bearer" ? { authHeader: true } : {}), models: [{ id: model }] } } }, { mode: 0o600 });
  return { commandOptions: { agentDir, model } };
}
export function normalizeUsage(raw) {
  if (!raw) return null;
  const cacheRead = Number(raw.cacheRead || 0), cacheWrite = Number(raw.cacheWrite || 0), input = Number(raw.input || 0) + cacheRead + cacheWrite, output = Number(raw.output || 0);
  return { input, cacheRead, cacheWrite, output, reasoning: 0, total: Number(raw.total) || Number(raw.totalTokens ?? input + output), ...(raw.cost ? { costUsd: Number(raw.cost.total || 0) } : {}) };
}
export function parseStreamLine(raw, ctx) {
  const out = [];
  if (raw.type === "session") ctx.nativeSessionId = raw.id || raw.sessionId;
  if (raw.type === "message_start" && raw.message?.role === "assistant") { ctx.thinkingMessageId = (ctx.thinkingMessageId || 0) + 1; out.push({ type: "stream_delta", reset: ["text", "thinking", "activeTool"] }); }
  if (raw.type === "message_update") {
    const event = raw.assistantMessageEvent || {};
    if (event.type === "text_delta") out.push({ type: "stream_delta", textDelta: event.delta });
    if (event.type === "thinking_delta") out.push({ type: "stream_delta", thinkingDelta: event.delta, thinkingId: event.contentIndex !== undefined ? `pi-${ctx.thinkingMessageId || 0}:${event.contentIndex}` : undefined });
    if (event.type === "toolcall_start") out.push({ type: "stream_delta", activeTool: event.toolCall?.name || "工具调用" });
  }
  if (raw.type === "message_end" && raw.message?.role === "assistant") {
    const message = raw.message, text = (message.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
    for (const [index, block] of (message.content || []).entries()) if (block.type === "thinking") out.push({ type: "thinking", id: `pi-${ctx.thinkingMessageId || 0}:${index}`, text: block.thinking, status: "completed" });
    if (text) { ctx.finalMessage = text; ctx.lastMessage = text; out.push({ type: "message", phase: "final", text }); }
    if (message.model) ctx.model = message.model;
    if (message.usage) {
      const previous = ctx.usage;
      ctx.usage = previous ? { ...message.usage, ...Object.fromEntries(["input", "output", "cacheRead", "cacheWrite", "totalTokens"].map((key) => [key, (previous[key] || 0) + (message.usage[key] || 0)])), cost: { total: (previous.cost?.total || 0) + (message.usage.cost?.total || 0) } } : message.usage;
    }
    if (["error", "aborted"].includes(message.stopReason)) { ctx.isError = true; ctx.errorMessage = message.errorMessage || message.stopReason; out.push({ type: "error", message: ctx.errorMessage }); }
  }
  if (raw.type === "tool_execution_start") {
    (ctx.tools ||= {})[raw.toolCallId] = { name: raw.toolName, input: raw.args };
    out.push({ type: "action", id: raw.toolCallId, kind: raw.toolName === "bash" ? "commandExecution" : ["edit", "write"].includes(raw.toolName) ? "fileChange" : "toolCall", label: raw.toolName, detail: JSON.stringify(raw.args), status: "running" });
  }
  if (raw.type === "tool_execution_end") {
    const tool = ctx.tools?.[raw.toolCallId] || { name: raw.toolName }, text = (raw.result?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
    const denied = raw.isError && /CLEF_DENIED|permission.*denied|not allowed|blocked/i.test(text);
    if (denied) (ctx.deniedActions ||= []).push({ tool_name: tool.name, tool_input: tool.input, reason: text });
    out.push({ type: "action", id: raw.toolCallId, kind: denied ? "deniedAction" : tool.name === "bash" ? "commandExecution" : ["edit", "write"].includes(tool.name) ? "fileChange" : "toolCall", label: tool.name, detail: JSON.stringify(tool.input), output: text, images: contentImages(raw.result?.content || []), denied: Boolean(denied), status: denied ? "denied" : raw.isError ? "error" : "completed" });
  }
  if (raw.type === "agent_settled") { ctx.seenResultEvent = true; ctx.turnCompleted = !ctx.isError; }
  return out;
}
export function takeoverCommand(id, cwd) { return `${quoteShell(process.execPath)} ${quoteShell(join(APP_ROOT, "core/provider-terminal.mjs"))} pi ${quoteShell(id)} ${quoteShell(cwd || process.cwd())}`; }
export async function listModels({ run, item, validModel, env = process.env, cwd }) {
  const result = await run(resolvePiBin({ env }), ["--list-models"], { env, cwd, encoding: "utf8", timeout: 15000 });
  return String(result.stdout).split(/\r?\n/).map((line) => line.trim().split(/\s+/)).filter(([provider, model, context]) => provider && model && /^\d/.test(context || "") && validModel(`${provider}/${model}`)).map(([provider, model]) => item(`${provider}/${model}`));
}
export async function authProbe({ run, env, home }) {
  const loginCommand = descriptor.loginCommand();
  try { const result = await run(resolvePiBin({ env, home }), ["--list-models"], { env, encoding: "utf8", timeout: 10_000 });
    const loggedIn = String(result.stdout).split(/\r?\n/).some((line) => /^\S+\s+\S+\s+\d/.test(line.trim()));
    return { provider: "pi", installed: true, loggedIn, status: loggedIn ? "ok" : "unauthenticated", summary: loggedIn ? "本机模型配置可用" : "尚未配置 pi 服务商", detail: "在 pi 终端使用 /login，或选择 Clef API Key 服务商。", canAuthorize: true, loginLabel: "打开 pi 登录", loginCommand };
  } catch (error) {
    const missing = error.code === "ENOENT", unknown = error.killed || error.code === "ETIMEDOUT";
    return { provider: "pi", installed: !missing, loggedIn: false, status: missing ? "missing" : unknown ? "warn" : "unauthenticated",
      summary: missing ? "未安装 pi CLI" : unknown ? "pi 授权暂未确认" : "尚未配置 pi 服务商", detail: missing ? "请安装后重新检测。" : "进入 pi 使用 /login，或选择 Clef API Key 服务商。", canAuthorize: !missing, loginCommand };
  }
}
const integration = {
  files: (home) => ({ pi: join(process.env.PI_CODING_AGENT_DIR || join(home, ".pi/agent"), "mcp.json") }),
  state: ({ read }) => { const server = read("pi").mcpServers?.clef; return { mcp: Boolean(server), enabled: Boolean(server) && server.enabled !== false,
    needsRepair: Boolean(server) && !mcpPathsExist(server.command, server.args) }; },
  async change({ files, enabled, nodePath, serverPath, readObject, atomicJson }) {
    const config = readObject(files.pi); config.mcpServers ||= {};
    if (enabled) config.mcpServers.clef = { command: nodePath, args: [serverPath], env: { AGENT_BRIDGE_CALLER: "pi" }, timeout: 43200, exposure: "direct" };
    else delete config.mcpServers.clef;
    atomicJson(files.pi, config);
  },
};
export const descriptor = {
  residentTransport: "rpc",
  install: CLI_INSTALL.pi, resolveBin: resolvePiBin,
  id: "pi", order: 50, aliases: [], label: "pi", color: "#be4b83", binEnv: "CLEF_PI_BIN", binName: "pi", experimental: true,
  catalog: { models: [""], efforts: ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"], defaultModel: "", defaultEffort: "" },
  defaults: { permissionMode: "ask", guardrails: { enabled: true, text: "" }, extraProfileFields: {} },
  customProtocols: ["anthropic", "openai-chat", "openai-responses"],
  capabilities: { transport: "exec", steering: "queue", interrupt: "signal", resume: "replay", approvals: "launch-flags", rewind: false, compact: false, contextUsage: false, imagePrompts: false, fork: true, master: true, takeover: "tui", nativeSessions: false, quota: false, streaming: "token", permissionModes: PERMISSION_MODES },
  successRule: "resultEvent", interruptSignal: "SIGTERM", callerWaitStrategy: "blocking", prepareEnv, normalizeUsage,
  mergeUsage: (previous, raw) => ({ usage: raw ? addUsage(previous?.usage, normalizeUsage(raw)) : previous?.usage || null }),
  takeoverCommand, terminalArgs: (spec) => spec.args.slice(3), loginCommand: () => quoteShell(resolvePiBin()), loginTitle: "pi 登录（进入后使用 /login）", authProbe, listModels, integration,
};
