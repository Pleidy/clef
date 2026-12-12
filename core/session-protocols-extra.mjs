import { contentImages } from "./session-content.mjs";
/** ACP and pi RPC extend the same leased host and NDJSON transport as Codex/Claude. */
import { NativeTransport, nativeIncompatible, NATIVE_HANDSHAKE_TIMEOUT_MS } from "./session-protocols.mjs";
import { APP_ROOT, clefMcpEnv } from "./store-base.mjs";
import { join } from "node:path";
import { CONTINUE_PROMPT } from "./session-runtime.mjs";
import { mcpToolName } from "./session-interactions.mjs";
import { base64ImageBlocks, nativeAttachmentPrompt } from "./text-attachments.mjs";

const configChoices = (options = []) => options.flatMap((o) => o.options ? configChoices(o.options) : [o]);
const effortAliases = { low: ["low", "低"], medium: ["medium", "normal", "中"], high: ["high", "高"], xhigh: ["xhigh", "extrahigh", "超高"], max: ["max", "最大"], minimal: ["minimal", "最低"], none: ["none", "off", "disabled", "关闭"] };
const effortKey = (value) => {
  const key = String(value || "").toLowerCase().replace(/[\s_-]/g, "");
  for (const [effort, aliases] of Object.entries(effortAliases)) if (aliases.includes(key)) return effort;
  return key;
};

function response(transport, frame, result, error) {
  const pending = transport.pending.get(frame.id); if (!pending) return false;
  transport.pending.delete(frame.id); clearTimeout(pending.timer);
  if (error) {
    const message = error.message || String(error);
    pending.reject(Object.assign(Error(message), { code: error.code ?? (/unknown command|unsupported command|command not supported/i.test(message) ? -32601 : undefined) }));
  } else pending.resolve(result);
  return true;
}
export class AcpTransport extends NativeTransport {
  async initialize(job) {
    this.answer = ""; this.tools = new Map(); this.configOptions = [];
    const init = await this.request("initialize", { protocolVersion: 1, clientInfo: { name: "clef", version: "1" }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, session: { compaction: {} } } });
    if (init?.protocolVersion !== 1 || !init.agentCapabilities || !init.agentInfo) throw nativeIncompatible("ACP 握手版本或能力字段不兼容");
    this.agentCapabilities = init.agentCapabilities;
    const sessionCaps = init.agentCapabilities.sessionCapabilities || init.agentCapabilities.session_capabilities || {};
    this.capabilities = { transport: "acp", steering: "queue", interrupt: "native", resume: "replay", approvals: "interactive", fork: Boolean(sessionCaps.fork), rewind: false,
      compact: this.provider === "opencode" && /^1\.19\./.test(init.agentInfo.version || ""), contextUsage: false, imagePrompts: this.provider === "opencode" && init.agentCapabilities.promptCapabilities?.image === true };
    this.embeddedContext = init.agentCapabilities.promptCapabilities?.embeddedContext === true;
    const mcpServers = job.allowMasterOrchestration === false ? [] : [{ name: "clef", command: process.execPath, args: [join(APP_ROOT, "mcp/server.mjs")], env: Object.entries(clefMcpEnv({ ...process.env,
      CLEF_SESSION_ID: job.sessionId, CLEF_ROOT_ID: job.rootSessionId || job.sessionId, CLEF_TURN_ID: job.turnId, CLEF_SESSION_HOST: "1", AGENT_BRIDGE_ROLE: job.role, AGENT_BRIDGE_CALLER: job.provider,
      AGENT_BRIDGE_SESSION: job.sessionId, AGENT_BRIDGE_MASTER_SESSION: job.role === "master" ? job.sessionId : job.masterSessionId,
    })).map(([name, value]) => ({ name, value })) }];
    const params = { cwd: job.cwd, mcpServers };
    let method = job.nativeSessionId ? sessionCaps.resume ? "session/resume" : init.agentCapabilities.loadSession || init.agentCapabilities.load_session ? "session/load" : "" : "session/new";
    if (!method) throw nativeIncompatible("ACP 缺少原生上下文恢复能力，本会话使用 exec");
    if (job.mode === "fork" && job.nativeSessionId && !job.historyReplay) method = "_session/fork";
    let session;
    try { session = await this.request(method, { ...params, ...(method !== "session/new" ? { sessionId: job.nativeSessionId } : {}) }); }
    catch (error) {
      if (method !== "_session/fork" || error.code !== -32601) throw error;
      session = await this.request("session/fork", { ...params, sessionId: job.nativeSessionId });
    }
    this.threadId = session.sessionId || (["session/load", "session/resume"].includes(method) ? job.nativeSessionId : "");
    if (!this.threadId) throw nativeIncompatible("ACP 未返回 sessionId");
    this.configOptions = session.configOptions || this.configOptions;
    this.models = session.models; this.modes = session.modes; this.state = "idle";
    this.emit("native", this.threadId); return session;
  }
  onFrame(frame) {
    if (frame.id !== undefined && !frame.method && response(this, frame, frame.result, frame.error)) return;
    if (frame.id !== undefined && frame.method === "session/request_permission") {
      const call = frame.params?.toolCall || {}, kind = call.kind;
      const name = call.toolName || call.name || call._meta?.toolName || call.title || "";
      const mcp = mcpToolName(name, call._meta?.mcpServer || "");
      this.emit("approval", { id: frame.id, method: frame.method, params: { ...frame.params, tool_name: mcp || ({ execute: "Bash", edit: "Edit", delete: "Edit", move: "Edit", read: "Read", search: "Grep", fetch: "Fetch" })[kind] || "Tool", input: call.rawInput || { description: call.title || "" } } }); return;
    }
    if (frame.id !== undefined && frame.method) { this.emit("approval", { id: frame.id, method: frame.method, params: frame.params || {} }); return; }
    if (frame.method !== "session/update") return;
    const update = frame.params?.update || {};
    if (update.sessionUpdate === "config_option_update") this.configOptions = update.configOptions || [];
    if (update.sessionUpdate === "available_commands_update") {
      const nativeCommands = update.availableCommands || [];
      this.capabilities = { ...this.capabilities, nativeCommands, compact: this.capabilities.compact || nativeCommands.some(command => command.name === "compact") };
      this.emit("commands");
    }
    if (update.sessionUpdate === "usage_update" && Number.isFinite(update.used) && update.size > 0) {
      this.capabilities = { ...this.capabilities, contextUsage: true }; this.emit("context", { used: update.used, limit: update.size });
    }
    if (!this.promptActive) return;
    if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") { this.answer = (this.answer || "") + update.content.text; this.emit("event", { type: "stream_delta", textDelta: update.content.text }); }
    if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "image") this.emit("event", { type: "action", id: update.id || `image-${++this.sequence}`, kind: "imageView", label: "图片", images: contentImages([update.content]), status: "completed" });
    if (update.sessionUpdate === "agent_thought_chunk" && update.content?.type === "text") this.emit("event", { type: "stream_delta", thinkingDelta: update.content.text, thinkingId: update.id || update.messageId });
    if (["tool_call", "tool_call_update"].includes(update.sessionUpdate)) {
      const item = { ...this.tools?.get(update.toolCallId), ...update }; this.tools?.set(item.toolCallId, item);
      this.emit("event", { type: "action", id: item.toolCallId, kind: item.kind === "execute" ? "commandExecution" : item.kind === "edit" ? "fileChange" : "toolCall", label: item.title || "工具调用",
        images: contentImages((item.content || []).map((c) => c.content || c)), detail: JSON.stringify(item.rawInput || {}), status: item.status === "failed" ? "error" : item.status === "completed" ? "completed" : "running", output: (item.content || []).map((c) => c.content?.text || c.text || "").join("\n") });
    }
  }
  async configure(job) {
    const model = this.configOptions?.find((o) => o.id === "model" || o.category === "model");
    if (job.model && model) {
      const selected = configChoices(model.options).find((o) => o.value === job.model || o.value === `clef-${job.customProviderId}/${job.model}` || !job.customProviderId && o.value.endsWith("/" + job.model));
      this.capabilities = { ...this.capabilities, model: Boolean(selected) };
      if (selected && model.currentValue !== selected.value) await this.optionalRequest("session/set_config_option", { sessionId: this.threadId, configId: model.id, value: selected.value }, "model");
    } else if (job.model && this.models?.availableModels) {
      await this.optionalRequest("session/set_model", { sessionId: this.threadId, modelId: job.model }, "model");
    } else if (job.model) this.capabilities = { ...this.capabilities, model: false };
    const effort = this.configOptions?.find((o) => /variant|reasoning|thinking|effort/i.test(`${o.id} ${o.category || ""}`));
    const choices = configChoices(effort?.options);
    this.capabilities = { ...this.capabilities, effort: choices.length > 0, efforts: [...new Set(choices.map((o) => Object.hasOwn(effortAliases, effortKey(o.value)) ? effortKey(o.value) : Object.hasOwn(effortAliases, effortKey(o.name)) ? effortKey(o.name) : o.value))] };
    if (job.effort) {
      const selected = choices.find((o) => effortKey(o.value) === effortKey(job.effort) || effortKey(o.name) === effortKey(job.effort));
      if (selected) await this.optionalRequest("session/set_config_option", { sessionId: this.threadId, configId: effort.id, value: selected.value }, "effort");
    }
    if (this.provider !== "opencode" && job.readOnly) {
      const modeId = "plan", mode = this.configOptions?.find((o) => o.id === "mode" || o.category === "mode");
      if (mode?.options?.some((o) => o.value === modeId)) await this.request("session/set_config_option", { sessionId: this.threadId, configId: mode.id, value: modeId });
      else if (this.modes?.availableModes?.some((o) => o.id === modeId)) await this.request("session/set_mode", { sessionId: this.threadId, modeId });
      else throw nativeIncompatible("ACP 未提供所选权限模式，本会话使用 exec");
    }
  }
  async send(job, { nativeResume = false } = {}) {
    const imagePrompts = this.capabilities.imagePrompts, embeddedContext = this.embeddedContext;
    const text = nativeResume ? CONTINUE_PROMPT : nativeAttachmentPrompt(job, { imagePrompts, embeddedContext }, this.nativeCommandPrompt(job));
    const images = !nativeResume && imagePrompts ? await base64ImageBlocks(job.attachments) : [];
    const resources = !nativeResume && embeddedContext ? (job.attachments || []).filter((item) => typeof item.text === "string").map((item) => ({
      type: "resource", resource: { uri: `clef-attachment://${job.sessionId}/${encodeURIComponent(item.id || item.name)}/${encodeURIComponent(item.name)}`, mimeType: "text/plain", text: item.text },
    })) : [];
    const prompt = [...(text ? [{ type: "text", text }] : []), ...images, ...resources];
    this.state = "running"; this.promptActive = true; this.answer = ""; this.tools = new Map();
    const id = `clef-prompt-${++this.sequence}`;
    const completion = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.promptCompletion = completion;
    void completion.then((result) => {
      this.state = "idle"; this.promptActive = false;
      if (this.answer) this.emit("event", { type: "message", text: this.answer, phase: "final" });
      this.emit("complete", { status: result.stopReason === "cancelled" ? "interrupted" : "completed" });
    }, (error) => { if (!this.closed) { this.state = "idle"; this.emit("event", { type: "error", message: error.message }); this.emit("complete", { status: "failed" }); } });
    try { await this.write({ jsonrpc: "2.0", id, method: "session/prompt", params: { sessionId: this.threadId, prompt } }); }
    catch (error) { this.pending.delete(id); error.deliveryUnknown = true; throw error; }
  }
  async interrupt() { await this.write({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.threadId } }); }
  async idle() { return this.state === "idle" ? "idle" : this.state === "running" ? "busy" : "unknown"; }
  async approve(request, decision) {
    const kind = decision === "deny" ? "reject_once" : decision === "session" ? "allow_always" : "allow_once";
    const options = request.params.options || [], option = options.find((o) => o.kind === kind) || options.find((o) => o.kind.startsWith(decision === "deny" ? "reject" : "allow"));
    await this.write({ jsonrpc: "2.0", id: request.id, result: { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } } });
  }
  async compact() { await this.send({ prompt: "/compact" }); await this.promptCompletion; this.emit("compacted"); }
}

export class RpcTransport extends NativeTransport {
  async initialize(job) {
    let state = await this.request("get_state", {}, NATIVE_HANDSHAKE_TIMEOUT_MS);
    if (typeof state?.isStreaming !== "boolean" || !state.sessionId) throw nativeIncompatible("pi RPC 握手缺少会话状态");
    if (job.mode === "fork") { const cloned = await this.request("clone"); if (cloned.cancelled) throw Error("pi 已取消分叉"); state = await this.request("get_state"); }
    this.threadId = state.sessionId; this.state = state.isStreaming ? "running" : "idle"; this.model = state.model;
    this.capabilities = { transport: "rpc", steering: "inject", interrupt: "native", resume: "replay", approvals: "interactive", rewind: false, fork: true, compact: true, contextUsage: false, imagePrompts: state.model?.input?.includes("image") === true };
    this.emit("native", this.threadId); return state;
  }
  onFrame(frame) {
    if (frame.type === "response" && response(this, frame, frame.data || {}, frame.success === false ? frame.error : null)) return;
    if (frame.type === "extension_ui_request") {
      let input; try { input = JSON.parse(frame.title || ""); } catch {}
      if (input?.clefApproval) this.emit("approval", { id: frame.id, method: "pi/requestApproval", params: { tool_name: input.toolName, input: input.input, options: frame.options } });
      else this.emit("approval", { id: frame.id, method: `pi/ui/${frame.method}`, params: {} });
      return;
    }
    this.emit("output", frame);
    if (frame.type === "agent_start") this.state = "running";
    if (frame.type === "agent_settled") {
      this.state = "idle";
      void this.request("get_session_stats").then((stats) => {
        const c = stats.contextUsage;
        if (typeof c?.tokens === "number" && c.contextWindow > 0) { this.capabilities.contextUsage = true; this.emit("context", { used: c.tokens, limit: c.contextWindow }); }
      }).catch(() => {}).finally(() => this.emit("complete", { status: this.interrupted ? "interrupted" : "completed" }));
    }
  }
  async configure(job) {
    if (job.model) {
      const parts = job.model.split("/"), provider = job.customProviderId ? `clef-${job.customProviderId}` : parts.length > 1 ? parts.shift() : this.model?.provider;
      const model = provider && await this.optionalRequest("set_model", { provider, modelId: job.customProviderId ? job.model : parts.join("/") }, "model");
      if (model?.id) this.model = model;
      else this.capabilities = { ...this.capabilities, model: false };
    }
    this.capabilities = { ...this.capabilities, imagePrompts: this.model?.input?.includes("image") === true };
    if (this.model?.reasoning === false) this.capabilities = { ...this.capabilities, effort: false };
    else if (job.effort) await this.optionalRequest("set_thinking_level", { level: job.effort }, "effort");
  }
  async send(job, { inject = false, nativeResume = false } = {}) {
    this.interrupted = false;
    const message = nativeResume ? CONTINUE_PROMPT : nativeAttachmentPrompt(job, this.capabilities);
    const images = !nativeResume && this.capabilities.imagePrompts ? await base64ImageBlocks(job.attachments) : [];
    await this.request(inject ? "steer" : "prompt", { message, ...(images.length ? { images } : {}) });
  }
  async interrupt() { this.interrupted = true; await this.request("abort"); await this.request("clear_queue"); }
  async idle() { const s = await this.request("get_state"); return s.isStreaming || s.isCompacting ? "busy" : "idle"; }
  async approve(request, decision) { await this.write({ type: "extension_ui_response", id: request.id, value: ({ once: "允许一次", session: "本会话允许", deny: "拒绝", turbo: "以完全访问运行" })[decision] }); }
  async compact() { await this.request("compact", {}, 120000); this.emit("compacted"); }
}
export function createNativeTransport(provider, spec, env) {
  return new (spec.transport === "acp" ? AcpTransport : spec.transport === "rpc" ? RpcTransport : NativeTransport)(provider, spec, { ...env, ...spec.env });
}
