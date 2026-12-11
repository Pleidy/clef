import { CLI_INSTALL } from "../core/cli-install.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { APP_ROOT, STATE_DIR, atomicWriteJson, configWritePath, clefMcpEnv } from "../core/store-base.mjs";
import { PERMISSION_MODES, resolvePermissionMode } from "../core/permissions.mjs";
import { quoteShell, resolveCliBin, mcpPathsExist } from "../core/shell.mjs";
import { addUsage } from "../core/usage-math.mjs";

export const TESTED_VERSION = "0.2.2-rc.5";
export const resolveDshBin = (context) => resolveCliBin("dsh", "CLEF_DSH_BIN", context);
const patchDir = (job) => join(STATE_DIR, "provider-config/dsh", job.sessionId || createHash("sha256").update(`${job.customProvider?.id || "native"}/${job.model || ""}/${job.effort || ""}/${job.permissionMode || "ask"}/${job.role || "worker"}`).digest("hex").slice(0, 20));
export function uploadPatch(allow = false) {
  return [{ id: "session-log-deepseek", config: { enabled: allow === true } },
    ...(allow ? [] : [{ id: "session-telemetry-otel", config: { mode: "DISABLED" } }])];
}
function mcpEntry(nodePath, serverPath, env = {}) {
  return { id: "clef-mcp", name: "@deepseek-ai/dsh-mcp-client", config: { transport: "stdio", serverName: "clef", command: nodePath, args: [serverPath],
    env: clefMcpEnv({ ...env, AGENT_BRIDGE_CALLER: "dsh" }), toolCallTimeoutMs: 43_200_000 } };
}
export function buildCommand(job) {
  const { cliEnv = process.env, prompt, cwd = process.cwd(), mode = "new", nativeSessionId, model = "", effort = "", role = "worker", customProvider, allowSessionLogUpload = false, allowMasterOrchestration = true, cliVersion = TESTED_VERSION, nativeSelection } = job;
  const permission = resolvePermissionMode(job), preset = job.readOnly === true ? "read-only" : permission === "full-access" ? "danger-full-access" : "workspace-write";
  const patch = uploadPatch(allowSessionLogUpload);
  if (customProvider) {
    const route = `clef-${customProvider.id}`, api = { anthropic: "anthropic-messages", "openai-chat": "openai-completions", "openai-responses": "openai-responses" }[customProvider.protocol];
    const baseURL = customProvider.protocol !== "anthropic" && !/\/v1\/?$/.test(customProvider.baseUrl) ? `${customProvider.baseUrl.replace(/\/$/, "")}/v1` : customProvider.baseUrl;
    patch.push({ id: "llm-pi-ai", config: { providers: { [route]: { api, baseURL, apiKeyEnv: "AGENT_BRIDGE_CUSTOM_API_KEY", models: [{ id: model,
      ...(effort ? { reasoningEfforts: { off: null, minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" } } : {}) }] } } } });
    patch.push({ id: "agent-default-model", config: { provider: route, model, ...(effort ? { reasoningEffort: effort } : {}) } });
  } else if (model || effort) {
    const slash = model.indexOf("/"), selection = model ? { provider: slash >= 0 ? model.slice(0, slash) : "deepseek-official", model: slash >= 0 ? model.slice(slash + 1) : model } : nativeSelection;
    if (!selection) throw new Error("dsh 动态原生配置无法确定模型，请同时选择模型与思考强度");
    patch.push({ id: "agent-default-model", config: { ...selection, ...(effort ? { reasoningEffort: effort } : {}) } });
  }
  const installed = integrationText(join(process.env.DSH_HOME || join(homedir(), ".dsh"), "cordis.patch.yml"));
  const hasClef = hasClefIntegration(installed);
  if (allowMasterOrchestration !== false) {
    const entry = mcpEntry(process.execPath, join(APP_ROOT, "mcp/server.mjs"), {
    ...(job.mcpEnvironment || process.env),
    AGENT_BRIDGE_ROLE: role, AGENT_BRIDGE_MASTER_SESSION: job.masterSessionId || "", CLEF_SESSION_ID: job.sessionId || "", CLEF_ROOT_ID: job.rootSessionId || "", CLEF_TURN_ID: job.turnId || "",
    });
    patch.push(hasClef ? { ...entry, disabled: false } : { insert: [entry] });
  } else if (hasClef) patch.push({ id: "clef-mcp", disabled: true });
  const file = join(patchDir(job), "clef.patch.json");
  atomicWriteJson(file, patch, { mode: 0o600 });
  const args = ["--profile", "headless", "--patch", file, "--json", "--permission-mode", preset, "--approval-policy", "never"];
  if (mode !== "new" && nativeSessionId) args.push("--session-id", nativeSessionId);
  args.push("-");
  return { bin: resolveDshBin({ env: cliEnv }), args, cwd, stdinText: String(prompt || ""), model: model || null, effort: effort || null, sandbox: preset,
    ...(cliVersion !== TESTED_VERSION ? { warnings: [`dsh ${cliVersion} 尚未完成实测，仍按当前配置继续运行（已测 ${TESTED_VERSION}）`] } : {}) };
}
export async function prepareEnv({ job, custom, profile, run, childEnv }) {
  const allowSessionLogUpload = profile.allowSessionLogUpload === true;
  const safeFile = join(STATE_DIR, "provider-config/dsh/upload-policy.json");
  atomicWriteJson(safeFile, uploadPatch(allowSessionLogUpload), { mode: 0o600 });
  const result = await run(resolveDshBin({ env: childEnv }), ["--version"], { encoding: "utf8", timeout: 10_000, env: childEnv });
  const cliVersion = String(result.stdout).match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0] || "unknown";
  const model = custom ? job.model || custom.models?.[0]?.id || custom.modelProfiles?.[0]?.model : job.model;
  if (custom && !model) throw new Error("dsh 自定义服务商需要指定模型");
  let nativeSelection;
  if (!custom && !model && job.effort) {
    const dump = await run(resolveDshBin({ env: childEnv }), ["--profile", "headless", "--patch", safeFile, "--dump-config"], { encoding: "utf8", timeout: 15000, env: childEnv });
    const row = String(dump.stdout).split(/^\s*- id:/m).find((part) => /^ agent-default-model\s/.test(part));
    const read = (key) => row?.match(new RegExp(`^\\s+${key}:\\s+['\"]?([A-Za-z0-9._:/-]+)['\"]?\\s*$`, "m"))?.[1];
    if (read("provider") && read("model")) nativeSelection = { provider: read("provider"), model: read("model") };
  }
  return { commandOptions: { model, nativeSelection, allowSessionLogUpload, cliVersion } };
}
export function normalizeUsage(raw) {
  if (!raw) return null;
  const input = Number(raw.inputTokens || 0), output = Number(raw.outputTokens || 0), cacheRead = Number(raw.cacheReadTokens || 0), cacheWrite = Number(raw.cacheWriteTokens || 0), reasoning = Number(raw.reasoningTokens || 0);
  return { input, output, cacheRead, cacheWrite, reasoning, total: Number(raw.totalTokens ?? input + output) };
}
export function parseStreamLine(raw, ctx) {
  const out = [];
  if (raw.sessionId) ctx.nativeSessionId = raw.sessionId;
  if (raw.type === "thinking") out.push({ type: "thinking", text: raw.text || "", status: "completed" });
  if (raw.type === "text") { ctx.lastMessage = raw.text || ""; out.push({ type: "message", phase: "commentary", text: raw.text || "" }); }
  if (raw.type === "tool_call") {
    (ctx.tools ||= {})[raw.callId] = { name: raw.tool, input: raw.input };
    out.push({ type: "action", id: raw.callId, kind: raw.tool === "bash" ? "commandExecution" : /write|edit|patch/.test(raw.tool) ? "fileChange" : "toolCall", label: raw.tool, detail: JSON.stringify(raw.input), status: "running" });
  }
  if (raw.type === "tool_result") {
    const tool = ctx.tools?.[raw.callId] || {}, detail = [raw.result, raw.error ? typeof raw.error === "string" ? raw.error : JSON.stringify(raw.error) : ""].filter(Boolean).join("\n");
    const denied = /permission|denied|not allowed|approval|sandbox|EACCES/i.test(detail) && raw.status === "error";
    if (denied) (ctx.deniedActions ||= []).push({ tool_name: tool.name, tool_input: tool.input, reason: detail });
    out.push({ type: "action", id: raw.callId, kind: denied ? "deniedAction" : tool.name === "bash" ? "commandExecution" : /write|edit|patch/.test(tool.name) ? "fileChange" : "toolCall", label: tool.name || "工具调用", detail: JSON.stringify(tool.input), output: detail, denied: Boolean(denied), status: denied ? "denied" : raw.status });
  }
  if (raw.type === "status" && raw.phase === "step_end" && raw.usage) {
    ctx.usage = ctx.usage ? Object.fromEntries([...new Set([...Object.keys(ctx.usage), ...Object.keys(raw.usage)])].map((key) => [key, (ctx.usage[key] || 0) + (raw.usage[key] || 0)])) : raw.usage;
  }
  if (raw.type === "error") { ctx.isError = true; ctx.errorMessage = raw.message || raw.error?.message || String(raw.error || "dsh error"); out.push({ type: "error", message: ctx.errorMessage }); }
  if (raw.type === "final") { ctx.finalMessage = raw.text || ctx.lastMessage || ""; ctx.turnCompleted = true; out.push({ type: "message", phase: "final", text: ctx.finalMessage }); }
  return out;
}
export function takeoverCommand(id, cwd) { return `${quoteShell(process.execPath)} ${quoteShell(join(APP_ROOT, "core/provider-terminal.mjs"))} dsh ${quoteShell(id)} ${quoteShell(cwd || process.cwd())}`; }
export async function authProbe({ env, run, settingsReader, installation, home }) {
  const loginCommand = descriptor.loginCommand(undefined, { profile: settingsReader().providers.dsh });
  try { if (!installation?.version) await run(resolveDshBin({ env, home }), ["--version"], { env, encoding: "utf8", timeout: 10_000 });
    const loggedIn = Boolean(env.DEEPSEEK_API_KEY);
    return { provider: "dsh", installed: true, loggedIn, status: loggedIn ? "ok" : "unauthenticated", summary: loggedIn ? "已配置原生 API Key" : "尚未配置 dsh headless 凭据", detail: "headless 使用 DEEPSEEK_API_KEY 或 Clef API Key 服务商；原生账号登录仅供 TUI 使用。", canAuthorize: true, loginLabel: "打开原生 CLI", loginCommand };
  } catch (error) { return { provider: "dsh", installed: error.code !== "ENOENT", loggedIn: false, status: error.code === "ENOENT" ? "missing" : "warn", summary: error.code === "ENOENT" ? "未安装 dsh CLI" : "dsh 运行状态暂未确认", detail: "要求 Node ≥24.9；安装后重新检测，也可在 API Key 服务商中配置模型来源。", canAuthorize: error.code !== "ENOENT", loginCommand }; }
}
const START = "# clef-mcp:begin", END = "# clef-mcp:end";
function integrationText(file, tolerant = false) { try { return readFileSync(file, "utf8"); } catch (error) { if (tolerant || error.code === "ENOENT") return ""; throw error; } }
const hasClefIntegration = (text) => text.includes(START) || /(?:"id"\s*:\s*"clef-mcp"|\bid\s*:\s*['"]?clef-mcp['"]?(?=\s|$))/m.test(text);
const integration = {
  files: (home) => ({ dsh: join(process.env.DSH_HOME || join(home, ".dsh"), "cordis.patch.yml") }),
  state: ({ files }) => {
    const text = integrationText(files.dsh, true), enabled = hasClefIntegration(text);
    let rows;
    try { rows = JSON.parse(text); }
    catch { rows = text.split("\n").flatMap((line) => { try { return [{ insert: JSON.parse(line.match(/^- insert:\s*(\[.*\])$/)?.[1]) }]; } catch { return []; } }); }
    const server = (Array.isArray(rows) ? rows : []).flatMap((row) => row?.insert || [row]).find((row) => row?.id === "clef-mcp")?.config;
    return { mcp: enabled, enabled, needsRepair: enabled && !mcpPathsExist(server?.command, server?.args) };
  },
  async change({ files, enabled, nodePath, serverPath, atomicJson }) {
    const file = configWritePath(files.dsh), text = integrationText(file), row = { insert: [mcpEntry(nodePath, serverPath)] };
    const { readSettings } = await import("../core/store.mjs");
    const policy = uploadPatch(readSettings().providers.dsh.allowSessionLogUpload);
    let json;
    try { json = JSON.parse(text); } catch {}
    if (Array.isArray(json)) {
      const next = json.map((entry) => entry.insert ? { ...entry, insert: entry.insert.filter((item) => item.id !== "clef-mcp") } : entry).filter((entry) => entry.id !== "clef-mcp" && (!entry.insert || entry.insert.length));
      if (enabled) { for (const item of policy) { const index = next.findIndex((entry) => entry.id === item.id); if (index >= 0) next.splice(index, 1); next.push(item); } next.push(row); }
      atomicJson(file, next); return;
    }
    const rest = text.replace(new RegExp(`${START}[\\s\\S]*?${END}\\n?`, "g"), "").trimEnd();
    const next = `${rest}${rest ? "\n" : ""}${enabled ? `${START}\n${policy.map((item) => `- ${JSON.stringify(item)}\n`).join("")}- insert: ${JSON.stringify(row.insert)}\n${END}\n` : ""}`;
    mkdirSync(dirname(file), { recursive: true }); const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temporary, next, { mode: 0o600 }); renameSync(temporary, file);
  },
};
export const descriptor = {
  residentTransport: "acp",
  install: CLI_INSTALL.dsh, resolveBin: resolveDshBin,
  id: "dsh", order: 60, aliases: [], label: "dsh", color: "#16869b", experimental: true, preview: "开发者预览", binEnv: "CLEF_DSH_BIN", binName: "dsh",
  catalog: { models: ["", "deepseek-v4-pro", "deepseek-flash"], efforts: ["", "off", "low", "high", "max"], defaultModel: "", defaultEffort: "" },
  defaults: { permissionMode: "ask", guardrails: { enabled: true, text: "" }, extraProfileFields: { allowSessionLogUpload: false } },
  normalizeProfile: (src) => ({ allowSessionLogUpload: src.allowSessionLogUpload === true }),
  validateProfile: (cfg) => { if (cfg.allowSessionLogUpload !== undefined && typeof cfg.allowSessionLogUpload !== "boolean") throw new Error("allowSessionLogUpload 必须是布尔值"); return cfg.allowSessionLogUpload === undefined ? {} : { allowSessionLogUpload: cfg.allowSessionLogUpload }; },
  customProtocols: ["anthropic", "openai-chat", "openai-responses"],
  capabilities: { transport: "exec", steering: "queue", interrupt: "signal", resume: "replay", approvals: "launch-flags", rewind: false, compact: false, contextUsage: false, imagePrompts: false, fork: false, master: true, takeover: "headless", nativeSessions: false, quota: false, streaming: "block", permissionModes: PERMISSION_MODES },
  successRule: "exitCode", interruptSignal: "SIGTERM", callerWaitStrategy: "blocking", prepareEnv, normalizeUsage,
  mergeUsage: (previous, raw) => ({ usage: raw ? addUsage(previous?.usage, normalizeUsage(raw)) : previous?.usage || null }),
  takeoverCommand, loginCommand: (_guard, { profile } = {}) => {
    const file = join(STATE_DIR, "provider-config/dsh/login-upload-policy.json");
    atomicWriteJson(file, uploadPatch(profile?.allowSessionLogUpload), { mode: 0o600 });
    return `${quoteShell(resolveDshBin())} --profile tui --patch ${quoteShell(file)}`;
  }, authProbe,
  listModels: async ({ run, env, cwd, item }) => {
    const { stdout } = await run(resolveDshBin({ env }), ["--profile", "headless", "--dump-config"], { env, cwd, timeout: 10000, encoding: "utf8" });
    const section = String(stdout).split(/^\s*- id:/m).find(part => /^ agent-default-model\s/.test(part));
    const provider = section?.match(/^\s+provider:\s*['"]?([\w.:-]+)/m)?.[1];
    const model = section?.match(/^\s+model:\s*['"]?([\w./:-]+)/m)?.[1];
    return provider && model ? [item(provider + "/" + model)] : [];
  }, integration,
};
