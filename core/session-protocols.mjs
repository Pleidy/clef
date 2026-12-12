/** Native, bidirectional transports. Wire names match the local CLI schemas. */
import { codexApprovalPolicy, codexSandboxPolicy } from "./permissions.mjs";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_ROOT, atomicWriteJson, clefMcpEnv } from "./store-base.mjs";
import { findCodexRolloutPath } from "../adapters/codex.mjs";
import { cancelledInteraction, supportsSessionPersistence } from "./session-interactions.mjs";
import { CONTINUE_PROMPT, persistentTransport } from "./session-runtime.mjs";
import { reapSnapshot, signalSnapshot, snapshotDescendants } from "./process-tree.mjs";
import { base64ImageBlocks, imageAttachments, nativeAttachmentPrompt } from "./text-attachments.mjs";

export const nativeCapabilities = (descriptor, transport) => ({ ...descriptor.capabilities, transport, steering: transport === "acp" ? "queue" : "inject", interrupt: "native", resume: transport === "app-server" ? "native" : "replay", approvals: "interactive", fork: transport === "app-server" || transport === "stream-json", compact: transport === "app-server", contextUsage: false, imagePrompts: ["app-server", "stream-json"].includes(transport) });
export const NATIVE_HANDSHAKE_TIMEOUT_MS = 60000;
export const nativeIncompatible = (message) => Object.assign(Error(message), { nativeIncompatible: true });
const handshakeRequest = (method) => /^(?:initialize|thread\/(?:start|resume|fork)|_?session\/(?:new|load|resume|fork|set_config_option|set_model|set_mode)|set_model|set_permission_mode|apply_flag_settings)$/.test(method);
const permission = (job) => ({ approvalPolicy: codexApprovalPolicy(job.permissionMode, job.readOnly), approvalsReviewer: "user",
  sandbox: job.readOnly ? "read-only" : job.permissionMode === "full-access" ? "danger-full-access" : "workspace-write" });
const claudeMode = (job) => job.readOnly ? "plan" : job.permissionMode === "full-access" ? "bypassPermissions" : "default";

function fileChangeStats({ path, kind, diff }) {
  // Codex sends file contents for additions/deletions and a unified diff for edits.
  if (kind?.type === "add" || kind?.type === "delete") {
    const lines = diff ? diff.replace(/\n$/, "").split("\n").length : 0;
    return { path, added: kind.type === "add" ? lines : 0, removed: kind.type === "delete" ? lines : 0 };
  }
  let added = 0, removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++ ")) added++;
    if (line.startsWith("-") && !line.startsWith("--- ")) removed++;
  }
  return { path, added, removed };
}

// Older app-servers send textual apply_patch output, including A/M/D path lines.
function legacyFileChanges(text) {
  const parts = text.split(/^(?:[AMD] |\*\*\* (?:Add|Update|Delete) File: |\+\+\+ (?:b\/)?)(.+)$/m);
  const changes = [];
  for (let i = 1; i < parts.length; i += 2) changes.push(fileChangeStats({ path: parts[i], diff: parts[i + 1] }));
  return changes;
}

export function persistentCommand(provider, spec, directory, job = {}) {
  const args = [...spec.args];
  if (provider === "opencode") {
    const config = JSON.parse(spec.env?.OPENCODE_CONFIG_CONTENT || "{}");
    if (job.model) config.model = job.customProviderId ? `clef-${job.customProviderId}/${job.model}` : job.model;
    const rules = job.permissionMode === "full-access" && !job.readOnly ? { "*": "allow" } : { "*": "ask", read: "allow", glob: "allow", grep: "allow" };
    config.permission = rules;
    for (const agent of Object.values(config.agent || {})) agent.permission = rules;
    if (config.mcp?.clef) config.mcp.clef.environment = clefMcpEnv({ ...process.env, ...config.mcp.clef.environment,
      CLEF_SESSION_ID: job.sessionId, CLEF_ROOT_ID: job.rootSessionId || job.sessionId, CLEF_TURN_ID: job.turnId, CLEF_SESSION_HOST: "1", AGENT_BRIDGE_SESSION: job.sessionId });
    const env = { ...spec.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(config), OPENCODE_PERMISSION: JSON.stringify(rules), OPENCODE_DISABLE_AUTOUPDATE: "true" };
    return { ...spec, args: ["acp", "--cwd", spec.cwd], env, transport: "acp", stdinText: null };
  }
  if (provider === "antigravity") return { ...spec, args: ["acp", "--stdio", "--disable-telemetry"], transport: "acp", stdinText: null };
  if (provider === "dsh") {
    const patch = args.indexOf("--patch");
    return { ...spec, args: ["--profile", "acp", ...(patch >= 0 ? ["--patch", args[patch + 1]] : [])], transport: "acp", stdinText: null };
  }
  if (provider === "pi") {
    const rpcArgs = ["--mode", "rpc", ...args.slice(3).map((v) => v === "--fork" ? "--session" : v)];
    if (!rpcArgs.some((v) => v.endsWith("/pi/clef-guard.ts"))) rpcArgs.push("-e", join(APP_ROOT, "adapters/pi/clef-guard.ts"));
    return { ...spec, args: rpcArgs, transport: "rpc", stdinText: null };
  }
  if (provider === "codex") {
    const config = [];
    for (let i = 0; i < args.length - 1; i++) if (args[i] === "-c") {
      let value = args[++i];
      if (/^(approval_policy|sandbox_mode|sandbox_workspace_write\.|developer_instructions=)/.test(value)) continue;
      config.push("-c", value);
    }
    return { ...spec, args: ["app-server", "--stdio", ...config], stdinText: null };
  }
  const settingsIndex = args.indexOf("--settings");
  if (settingsIndex >= 0) {
    const settings = JSON.parse(args[settingsIndex + 1]);
    if (settings.hooks?.PreToolUse?.some(rule => rule.hooks?.some(hook => hook.command?.includes("/exec-permission-hook.mjs")))) delete settings.hooks;
    args[settingsIndex + 1] = JSON.stringify(settings);
  }
  const mcpIndex = args.indexOf("--mcp-config");
  if (mcpIndex >= 0) {
    const config = JSON.parse(readFileSync(args[mcpIndex + 1], "utf8"));
    if (config.mcpServers?.clef) config.mcpServers.clef.env = clefMcpEnv({ ...process.env, ...config.mcpServers.clef.env, AGENT_BRIDGE_ROLE: job.role, AGENT_BRIDGE_SESSION: job.sessionId,
      AGENT_BRIDGE_MASTER_SESSION: job.role === "master" ? job.sessionId : job.masterSessionId, CLEF_SESSION_HOST: "1",
      CLEF_SESSION_ID: job.sessionId, CLEF_ROOT_ID: job.rootSessionId || job.sessionId, CLEF_TURN_ID: job.turnId });
    const path = join(directory, "mcp.json"); atomicWriteJson(path, config, { mode: 0o600 }); args[mcpIndex + 1] = path;
  }
  return { ...spec, args: [...args, "--input-format", "stream-json", "--permission-prompt-tool", "stdio"], stdinText: null };
}

export class NativeTransport extends EventEmitter {
  constructor(provider, spec, env) {
    super(); this.provider = provider; this.protocol = spec.transport || (provider === "claude" ? "stream-json" : "app-server"); this.pending = new Map(); this.sequence = 0; this.threadId = ""; this.turnId = ""; this.state = "unknown"; this.closed = false; this.pendingUsers = new Set();
    this.environmentDefaultModel = spec.environmentDefaultModel || null;
    this.child = spawn(spec.bin, spec.args, { cwd: spec.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdin.on("error", (error) => this.rejectPending(error));
    this.child.once("error", (error) => this.rejectPending(error));
    this.child.once("close", (code, signal) => { this.closed = true; this.rejectPending(Error(`CLI 退出 (${code ?? signal})`)); this.emit("exit", { code, signal, requested: this.requestedClose === true }); });
    createInterface({ input: this.child.stderr }).on("line", (line) => this.emit("stderr", line));
    let buffer = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf("\n")) >= 0;) {
        const line = buffer.slice(0, end).replace(/\r$/, ""); buffer = buffer.slice(end + 1);
        let frame; try { frame = JSON.parse(line); } catch { this.emit("stderr", line); continue; }
        this.onFrame(frame);
      }
    });
  }
  rejectPending(error) { for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error); } this.pending.clear(); }
  write(frame) { return new Promise((resolve, reject) => this.child.stdin.write(JSON.stringify(frame) + "\n", (error) => {
    if (error) { if (frame.type === "user" || ["turn/start", "turn/steer"].includes(frame.method)) error.deliveryUnknown = true; reject(error); }
    else resolve();
  })); }
  request(method, params = {}, timeout = handshakeRequest(method) ? NATIVE_HANDSHAKE_TIMEOUT_MS : 8000) {
    const id = `clef-${++this.sequence}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); const error = Object.assign(Error(`原生协议 ${method} 未确认；不会重发消息`), { code: "ETIMEDOUT" }); error.deliveryUnknown = !handshakeRequest(method) && method !== "thread/read"; reject(error); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      const frame = this.protocol === "stream-json" ? { type: "control_request", request_id: id, request: { subtype: method, ...params } }
        : this.protocol === "rpc" ? { id, type: method, ...params } : { ...(this.protocol === "acp" ? { jsonrpc: "2.0" } : {}), id, method, params };
      void this.write(frame).catch((error) => { clearTimeout(timer); this.pending.delete(id); reject(error); });
    });
  }
  async optionalRequest(method, params, capability) {
    try {
      const value = await this.request(method, params);
      this.capabilities = { ...this.capabilities, [capability]: true };
      return value;
    } catch (error) {
      if (this.closed) throw error;
      this.capabilities = { ...this.capabilities, [capability]: false };
      return undefined;
    }
  }
  async initialize(job) {
    if (this.provider === "codex") {
      const result = await this.request("initialize", { clientInfo: { name: "clef", version: "1" }, capabilities: { experimentalApi: true } });
      if (!result?.userAgent || !persistentTransport("codex", result.userAgent) || typeof result.platformOs !== "string" || typeof result.codexHome !== "string") throw nativeIncompatible("Codex app-server 握手版本或能力字段不兼容");
      if (result.commands?.length) this.capabilities = { nativeCommands: result.commands };
      await this.write({ method: "initialized" });
      const params = { cwd: job.cwd, ...(job.model ? { model: job.model } : {}), ...(job.clefInstructions ? { developerInstructions: job.clefInstructions } : {}), ...permission(job), config: { sandbox_workspace_write: { network_access: job.permissionMode === "auto-review" } } };
      const method = job.mode === "fork" && job.nativeSessionId ? "thread/fork" : job.nativeSessionId ? "thread/resume" : "thread/start";
      const path = method === "thread/resume" && job.customProviderId ? findCodexRolloutPath(job.nativeSessionId) : null;
      const reply = await this.request(method, { ...params, ...(job.nativeSessionId ? { threadId: job.nativeSessionId } : {}), ...(path ? { path } : {}), ...(job.forkNativeTurnId ? { lastTurnId: job.forkNativeTurnId } : {}) });
      if (!reply?.thread?.id || !reply.thread.status?.type) throw nativeIncompatible("Codex app-server 缺少 thread/status 能力");
      this.threadId = reply.thread.id; this.state = reply.thread.status.type;
      this.emit("native", this.threadId); return reply;
    }
    const result = await this.request("initialize");
    if (!result || typeof result !== "object") throw nativeIncompatible("Claude stream-json 握手未返回能力");
    if (result.session_state && this.state === "unknown") this.state = result.session_state;
    const nativeCommands = result.commands || [];
    this.capabilities = { compact: nativeCommands.some((command) => command.name === "compact"), nativeCommands };
    return result;
  }
  onFrame(frame) {
    const response = this.provider === "codex" ? frame : frame.type === "control_response" ? frame.response : null;
    const id = this.provider === "codex" ? response?.id : response?.request_id;
    if (id && this.pending.has(id) && !frame.method) {
      const request = this.pending.get(id); this.pending.delete(id); clearTimeout(request.timer);
      if (response.error || response.subtype === "error") request.reject(Object.assign(Error(response.error?.message || response.error || "原生协议请求失败"), { code: response.error?.code }));
      else request.resolve(this.provider === "codex" ? response.result : response.response || {});
      return;
    }
    if (this.provider === "claude") {
      if (frame.type === "control_cancel_request") { this.emit("interaction-cancelled", frame.request_id); return; }
      if (frame.type === "system" && frame.subtype === "init") this.model = frame.model;
      if (frame.session_id) { this.threadId = frame.session_id; this.emit("native", this.threadId); }
      if (frame.type === "control_request") { this.emit("approval", { id: frame.request_id, method: frame.request?.subtype, params: frame.request || {} }); return; }
      if (frame.type === "assistant" && frame.parent_tool_use_id == null && frame.uuid) this.emit("turn", { nativeMessageId: frame.uuid });
      if (frame.type === "system" && frame.subtype === "compact_boundary") this.emit("compacted");
      if (frame.type === "system" && frame.subtype === "session_state_changed") {
        this.state = frame.state; this.emit("state", this.state);
        if (frame.state === "idle" && this.result) this.completeClaude();
      }
      this.emit("output", frame);
      if (frame.type === "result") {
        const iteration = frame.usage?.iterations?.at(-1), limit = frame.modelUsage?.[this.model]?.contextWindow;
        if (iteration && limit > 0 && Number.isFinite(iteration.input_tokens) && Number.isFinite(iteration.output_tokens)) {
          const used = iteration.input_tokens + iteration.output_tokens + (iteration.cache_read_input_tokens || 0) + (iteration.cache_creation_input_tokens || 0);
          this.capabilities = { ...this.capabilities, contextUsage: true }; this.emit("context", { used, limit });
        }
        const answered = frame.user_message_uuids?.length ? frame.user_message_uuids : [frame.user_message_uuid || this.pendingUsers.values().next().value];
        for (const id of answered) this.pendingUsers.delete(id);
        this.result = { status: frame.is_error ? "failed" : "completed" };
        // A result may acknowledge one user or several coalesced injections.
        if (!this.pendingUsers.size || this.interrupting) this.completeClaude();
      }
      return;
    }
    if (frame.id !== undefined && frame.method) { this.emit("approval", { id: frame.id, method: frame.method, params: frame.params || {} }); return; }
    const p = frame.params || {}, method = frame.method;
    if (method === "serverRequest/resolved") { this.emit("interaction-cancelled", p.requestId); return; }
    if (method === "model/rerouted") this.emit("event", { type: "turn.notice", kind: "model_rerouted", fromModel: p.fromModel, toModel: p.toModel, message: ({ highRiskCyberActivity: "检测到高风险网络安全相关内容" })[p.reason] || p.reason || "" });
    if (method === "warning" || method === "guardianWarning") this.emit("event", { type: "turn.notice", kind: method === "warning" ? "warning" : "guardian_warning", message: p.message });
    if (method === "configWarning" || method === "deprecationNotice") this.emit("event", { type: "turn.notice", kind: method === "configWarning" ? "config_warning" : "deprecation", message: [p.summary, p.details].filter(Boolean).join("\n") });
    if (method === "thread/status/changed") { this.state = p.status?.type || "unknown"; this.emit("state", this.state); }
    if (method === "turn/started") { this.turnId = p.turn?.id || this.turnId; this.state = "active"; this.emit("turn", { nativeTurnId: this.turnId }); }
    if (method === "turn/plan/updated") this.emit("event", { type: "plan", items: p.plan.map(({ step, status }) => ({ text: step, status: status === "inProgress" ? "in_progress" : status })) });
    if (method === "item/commandExecution/outputDelta") this.emit("event", { type: "action.output", id: p.itemId, delta: p.delta });
    if (method === "item/mcpToolCall/progress") this.emit("event", { type: "action.progress", id: p.itemId, message: p.message });
    if (method === "item/fileChange/patchUpdated" || method === "item/fileChange/outputDelta") {
      const patches = this.filePatches ||= new Map();
      const patch = patches.get(p.itemId) || { text: "" };
      if (p.changes) patch.changes = p.changes.map(fileChangeStats);
      else patch.text += p.delta;
      patches.set(p.itemId, patch);
      this.emit("event", { type: "action.updated", kind: "fileChange", id: p.itemId, status: "running", changes: patch.changes || legacyFileChanges(patch.text) });
    }
    if (method === "item/agentMessage/delta") this.emit("event", { type: "stream_delta", textDelta: p.delta, messageId: p.itemId });
    if (/^item\/reasoning\/.*Delta$/.test(method)) this.emit("event", { type: "stream_delta", thinkingDelta: p.delta, thinkingId: p.itemId, sequence: p.sequenceNumber });
    if (method === "item/started" || method === "item/completed") {
      const it = p.item || {}, types = { commandExecution: "command_execution", fileChange: "file_change", agentMessage: "agent_message", mcpToolCall: "mcp_tool_call", webSearch: "web_search", imageView: "image_view" };
      const startedAtMs = p.startedAtMs ?? it.startedAtMs;
      if (method === "item/started" && it.type === "agentMessage") {
        this.emit("event", { type: "stream_delta", messageId: it.id, startedAtMs });
        return;
      }
      if (method === "item/started" && it.type === "mcpToolCall") {
        this.emit("event", { type: "action", id: it.id, kind: "toolCall", label: `调用工具: ${it.server}.${it.tool}`, detail: JSON.stringify(it.arguments), status: "running", startedAtMs });
        return;
      }
      const fields = { startedAtMs };
      if (it.type === "fileChange") {
        if (it.changes?.length) fields.changes = it.changes.map(fileChangeStats);
        if (method === "item/started") (this.filePatches ||= new Map()).set(it.id, { changes: fields.changes, text: "" });
        else this.filePatches?.delete(it.id);
      }
      this.emit("output", { type: method.replace("/", "."), item: { ...it, type: types[it.type] || it.type, text: it.type === "reasoning" ? [...it.summary || [], ...it.content || []].map((part) => typeof part === "string" ? part : part.text || "").join("\n") : it.text,
        aggregated_output: it.aggregatedOutput, exit_code: it.exitCode } }, fields);
    }
    if (method === "thread/tokenUsage/updated") {
      const usage = p.tokenUsage?.last || p.tokenUsage?.total;
      if (usage) this.usage = { input_tokens: usage.inputTokens, cached_input_tokens: usage.cachedInputTokens, output_tokens: usage.outputTokens, reasoning_output_tokens: usage.reasoningOutputTokens, total_tokens: usage.totalTokens };
      if (p.tokenUsage?.modelContextWindow && usage) { this.capabilities = { ...this.capabilities, contextUsage: true }; this.emit("context", { used: usage.totalTokens, limit: p.tokenUsage.modelContextWindow }); }
    }
    if (method === "thread/compacted" || method === "item/completed" && p.item?.type === "contextCompaction") this.emit("compacted");
    if (method === "turn/completed") {
      this.filePatches?.clear();
      this.turnId = p.turn?.id || this.turnId;
      this.emit("output", { type: p.turn?.status === "failed" ? "turn.failed" : "turn.completed", error: p.turn?.error, usage: this.usage });
      this.emit("complete", { status: ({ interrupted: "interrupted", failed: "failed" })[p.turn?.status] || "completed" });
    }
    if (method === "error" && p.willRetry) this.emit("event", { type: "reconnecting", message: p.error?.message || p.message });
    if (method === "error" && !p.willRetry) this.emit("output", { type: "error", message: p.error?.message || p.message });
  }
  completeClaude() {
    const result = this.result; this.result = null; this.pendingUsers.clear(); this.interrupting = false;
    if (result) this.emit("complete", result);
  }
  async configure(job) {
    if (this.provider !== "claude") return;
    await this.request("set_permission_mode", { mode: claudeMode(job) });
    await this.optionalRequest("set_model", { model: job.model || this.environmentDefaultModel || null }, "model");
    if (job.effort) await this.optionalRequest("apply_flag_settings", { settings: { effortLevel: job.effort } }, "effort");
    await this.optionalRequest("apply_flag_settings", { settings: { fastMode: !job.customProviderId && job.fast === true } }, "fast");
  }
  nativeCommandPrompt(job) {
    const name = /^\/(\S+)/.exec(job.prompt)?.[1];
    if (name && this.capabilities?.nativeCommands?.some(command => command.name === name)) return job.prompt;
  }
  async send(job, { inject = false, nativeResume = false } = {}) {
    const text = nativeResume ? CONTINUE_PROMPT : nativeAttachmentPrompt(job, { imagePrompts: true }, this.nativeCommandPrompt(job));
    if (this.provider === "codex") {
      const input = nativeResume ? [] : [
        ...(text ? [{ type: "text", text, text_elements: [] }] : []),
        ...imageAttachments(job.attachments).map((item) => ({ type: "localImage", path: item.path })),
      ];
      if (inject) {
        const reply = await this.request("turn/steer", { threadId: this.threadId, expectedTurnId: this.turnId, input, clientUserMessageId: job.clientMessageId });
        if (reply.turnId !== this.turnId) throw Error("插话轮次已变化，消息未自动重发");
      } else {
        let reply;
        const params = { threadId: this.threadId, input, summary: "auto", clientUserMessageId: nativeResume ? undefined : job.clientMessageId, ...(job.model ? { model: job.model } : {}), ...(job.effort && this.capabilities?.effort !== false ? { effort: job.effort } : {}),
          ...(!job.customProviderId && this.capabilities?.fast !== false ? { serviceTier: job.fast ? "fast" : "default" } : {}), approvalPolicy: codexApprovalPolicy(job.permissionMode, job.readOnly), approvalsReviewer: "user", sandboxPolicy: codexSandboxPolicy(job.permissionMode, job.readOnly) };
        try {
          for (;;) {
            try { reply = await this.request("turn/start", params); break; }
            catch (error) {
              // An explicit RPC rejection confirms no turn was accepted. Strip
              // only the rejected optional parameter; uncertain input is never retried.
              const key = /effort|reasoning/i.test(error.message) ? "effort" : /service.?tier|fast/i.test(error.message) ? "serviceTier" : "";
              if (error.deliveryUnknown || typeof error.code !== "number" || !key || !(key in params)) throw error;
              delete params[key]; this.capabilities = { ...this.capabilities, [key === "effort" ? "effort" : "fast"]: false };
            }
          }
        }
        catch (error) {
          // A JSON-RPC rejection confirms that the empty native continuation was
          // not accepted. Replay is safe here; uncertain delivery is never retried.
          if (!nativeResume || error.deliveryUnknown || !(typeof error.code === "number" || /(?:no|cannot|unable|not).*resum|resum.*(?:unsupported|unavailable)/i.test(error.message))) throw error;
          this.emit("resume-replay");
          return this.send({ ...job, prompt: CONTINUE_PROMPT, effectivePrompt: CONTINUE_PROMPT });
        }
        if (!reply.turn?.id) { const error = Error("Codex 缺少 turn id，投递结果未知"); error.deliveryUnknown = true; throw error; } this.turnId = reply.turn.id;
      }
      return;
    }
    if (!inject) { this.pendingUsers.clear(); this.result = null; this.interrupting = false; }
    const images = nativeResume ? [] : await base64ImageBlocks(job.attachments, "anthropic");
    const content = [...(text || !images.length ? [{ type: "text", text }] : []), ...images];
    const id = job.clientMessageId || randomUUID();
    this.pendingUsers.add(id);
    try { await this.write({ type: "user", uuid: id, session_id: this.threadId || "", parent_tool_use_id: null,
      message: { role: "user", content } }); }
    catch (error) { this.pendingUsers.delete(id); throw error; }
  }
  async interrupt() {
    if (this.provider === "codex") return this.request("turn/interrupt", { threadId: this.threadId, turnId: this.turnId });
    this.interrupting = true;
    return this.request("interrupt", { reason: "interrupt", cancel_queued: true });
  }
  async compact() {
    const name = "complete";
    await new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); this.off(name, done); this.off("exit", exited); };
      const done = (result) => { cleanup(); result?.status === "failed" ? reject(Error("上下文压缩失败")) : resolve(); };
      const exited = () => { cleanup(); reject(Error("执行端在压缩期间退出")); };
      const timer = setTimeout(() => { cleanup(); reject(Error("上下文压缩未确认")); }, 120000);
      this.once(name, done); this.once("exit", exited);
      const request = this.provider === "codex" ? this.request("thread/compact/start", { threadId: this.threadId }) : this.send({ prompt: "/compact", effectivePrompt: "/compact" });
      void request.catch((error) => { cleanup(); reject(error); });
    });
  }
  async idle() {
    if (this.provider === "codex") {
      try { const reply = await this.request("thread/read", { threadId: this.threadId, includeTurns: false }); return reply.thread?.status?.type === "idle" ? "idle" : reply.thread?.status?.type === "active" ? "busy" : "unknown"; } catch { return "unknown"; }
    }
    return this.state === "idle" ? "idle" : ["running", "requires_action"].includes(this.state) ? "busy" : "unknown";
  }
  async approve(request, decision) {
    const allow = decision !== "deny", session = decision === "session";
    if (this.provider === "claude") return this.write({ type: "control_response", response: { subtype: "success", request_id: request.id,
      response: allow ? { behavior: "allow", updatedInput: request.params.input || {} } : { behavior: "deny", message: "用户或 Clef 权限策略拒绝此操作" } } });
    const result = request.method === "mcpServer/elicitation/request" ? { action: allow ? "accept" : "decline", ...(session && supportsSessionPersistence(request) ? { _meta: { persist: "session" } } : {}) }
      : request.method === "item/permissions/requestApproval" ? { permissions: allow ? request.params.permissions : {}, scope: session ? "session" : "turn" }
      : { decision: allow ? session ? "acceptForSession" : "accept" : "decline" };
    return this.write({ id: request.id, result });
  }
  cancelInteraction(request) { return this.write(cancelledInteraction(request, this.protocol)); }
  respondInteraction(request, interaction, values, cancel = false) {
    if (cancel) return this.cancelInteraction(request);
    return this.write({ id: request.id, result: interaction.kind === "question" ? { answers: values } : { action: "accept", content: values } });
  }
  async close() {
    if (this.closed) return;
    const snapshot = snapshotDescendants(this.child.pid);
    this.requestedClose = true; this.child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => { this.child.kill("SIGTERM"); const kill = setTimeout(() => this.child.kill("SIGKILL"), 500); kill.unref(); }, 500);
      this.child.once("close", () => { clearTimeout(timer); resolve(); });
    });
    signalSnapshot(snapshot, this.child.pid, "SIGTERM");
    await reapSnapshot(snapshot, { delayMs: 300 });
  }
}
