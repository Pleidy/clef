import { base64ImageBlocks, imageAttachments, promptWithAttachments } from "./text-attachments.mjs";
import { resolveProfileOptions } from "./model-profiles.mjs";
import { resolveProviderSelection } from "./provider-selection.mjs";
import { providerFetch } from "./provider-network.mjs";
import { trackTurnOutput } from "./turn-output.mjs";
/** Model transport and persisted conversations for direct API sessions. */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { addUsage } from "./usage-math.mjs";
import { anthropicHeaders, DIRECT_DIR, appendEvent, atomicWriteJson, ensureDirs, getSessionMeta, livePath, normalizeProviderBaseUrl,
  readJsonSafe, readLiveState, readSettings, upsertSessionMeta, withDirLock, writeLiveState } from "./store.mjs";

const active = new Map();
export const directHistoryPath = (id) => join(DIRECT_DIR, `${id}.json`);
const redact = (text, key) => key ? String(text).split(key).join("[REDACTED]") : String(text);
function streamText(text, key) {
  const safe = redact(text, key);
  for (let n = Math.min((key?.length || 0) - 1, safe.length); n > 0; n--) {
    if (safe.endsWith(key.slice(0, n))) return safe.slice(0, -n);
  }
  return safe;
}
const count = (value) => Number.isFinite(value) && value >= 0 ? value : null;

export function directRequest(config, messages, { model, effort = "", stream = true, maxTokens = 4096 } = {}) {
  const base = normalizeProviderBaseUrl(config.baseUrl, config.protocol);
  const headers = { "Content-Type": "application/json" };
  let path, body;
  if (config.protocol === "anthropic") {
    path = "/v1/messages";
    Object.assign(headers, anthropicHeaders(config));
    body = { model, messages, max_tokens: maxTokens, stream, ...(effort ? { output_config: { effort } } : {}) };
  } else {
    headers.Authorization = `Bearer ${config.apiKey}`;
    if (config.protocol === "openai-responses") {
      path = "/responses";
      body = { model, input: messages, stream, store: false, ...(effort ? { reasoning: { effort } } : {}) };
    } else if (config.protocol === "openai-chat") {
      path = "/chat/completions";
      body = { model, messages, stream, ...(stream ? { stream_options: { include_usage: true } } : {}), ...(effort ? { reasoning_effort: effort } : {}) };
    } else throw new Error("不支持的直接 API 协议");
  }
  return { url: base + path, headers, body };
}

export function directUsage(protocol, raw = {}) {
  const input = count(protocol === "openai-chat" ? raw.prompt_tokens : raw.input_tokens);
  const output = count(protocol === "openai-chat" ? raw.completion_tokens : raw.output_tokens);
  const cacheRead = count(protocol === "anthropic" ? raw.cache_read_input_tokens : (raw.input_tokens_details || raw.prompt_tokens_details)?.cached_tokens);
  const cacheWrite = count(raw.cache_creation_input_tokens);
  const reasoning = count((raw.output_tokens_details || raw.completion_tokens_details)?.reasoning_tokens);
  const normalizedInput = protocol === "anthropic" && input !== null ? input + (cacheRead || 0) + (cacheWrite || 0) : input;
  return { input: normalizedInput, output, cacheRead, cacheWrite, reasoning,
    total: count(raw.total_tokens) ?? (normalizedInput !== null && output !== null ? normalizedInput + output : null) };
}

export async function* readSSE(body) {
  const decoder = new TextDecoder();
  let buffer = "", data = [];
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, end).replace(/\r$/, ""); buffer = buffer.slice(end + 1);
      if (!line) { if (data.length) yield data.join("\n"); data = []; }
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
  }
  buffer += decoder.decode();
  if (buffer.startsWith("data:")) data.push(buffer.slice(5).trim());
  if (data.length) yield data.join("\n");
}

function responseText(protocol, data) {
  if (protocol === "anthropic") return (data.content || []).filter((item) => item.type === "text").map((item) => item.text).join("");
  if (protocol === "openai-chat") return data.choices?.[0]?.message?.content || "";
  return (data.output || []).flatMap((item) => item.content || []).filter((item) => item.type === "output_text").map((item) => item.text).join("");
}

export async function requestDirect(config, messages, { model, effort, signal, onText = () => {}, onUsage = () => {}, onDelivered = () => {}, maxTokens } = {}) {
  if (!config.apiKey) throw new Error("请先配置 API Key");
  const input = await Promise.all(messages.map(async (message) => {
    const { images, content, ...fields } = message;
    if (!images?.length) return message;
    const text = config.protocol === "openai-responses" ? "input_text" : "text";
    return { ...fields, content: [...(content ? [{ type: text, text: content }] : []), ...await base64ImageBlocks(images, config.protocol)] };
  }));
  const request = directRequest(config, input, { model, effort, maxTokens });
  let response;
  try { response = await providerFetch(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(request.body), signal, redirect: "error" }, config.network); }
  catch (error) { if (signal?.aborted) throw error; throw new Error("无法连接模型服务，请检查服务地址与网络"); }
  if (!response.ok) {
    await response.body?.cancel();
    const detail = response.status === 401 || response.status === 403 ? "认证失败，请检查 API Key 与访问权限" : response.status === 429 ? "请求限流或额度不足，请稍后重试" : response.status >= 500 ? "模型服务暂时不可用" : "模型请求被拒绝，请检查协议、模型与参数";
    throw new Error(`HTTP ${response.status} · ${detail}`);
  }
  onDelivered();
  let text = "", rawUsage = {}, finished = false;
  const append = (delta) => { if (typeof delta === "string" && delta) { text += delta; onText(streamText(text, config.apiKey)); } };
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    const data = await response.json().catch(() => { throw new Error("模型服务返回了无效的 JSON"); });
    if (data.error) throw new Error("模型服务返回错误，请检查模型与服务配置");
    append(responseText(config.protocol, data)); rawUsage = data.usage || {}; onUsage(directUsage(config.protocol, rawUsage)); finished = true;
  } else {
    for await (const value of readSSE(response.body)) {
      if (value === "[DONE]") { finished = true; continue; }
      let data;
      try { data = JSON.parse(value); } catch { throw new Error("模型响应流格式无效"); }
      if (data.error || ["error", "response.failed", "response.incomplete"].includes(data.type)) throw new Error("模型响应未完成，请检查服务状态后续接");
      if (config.protocol === "anthropic") {
        if (data.type === "content_block_start" && data.content_block?.type === "text") append(data.content_block.text);
        if (data.type === "content_block_delta" && data.delta?.type === "text_delta") append(data.delta.text);
        if (data.message?.usage || data.usage) { Object.assign(rawUsage, data.message?.usage || {}, data.usage || {}); onUsage(directUsage(config.protocol, rawUsage)); }
        if (data.type === "message_stop") finished = true;
      } else if (config.protocol === "openai-responses") {
        if (data.type === "response.output_text.delta") append(data.delta);
        if (data.type === "response.completed") {
          if (!text) append(responseText(config.protocol, data.response || {}));
          rawUsage = data.response?.usage || {}; onUsage(directUsage(config.protocol, rawUsage)); finished = true;
        }
      } else {
        append(data.choices?.[0]?.delta?.content);
        if (data.usage) { rawUsage = data.usage; onUsage(directUsage(config.protocol, rawUsage)); }
        if (data.choices?.[0]?.finish_reason) finished = true;
      }
    }
  }
  if (!finished) throw new Error("模型响应流意外断开，可续接继续对话");
  return { text: redact(text, config.apiKey), usage: directUsage(config.protocol, rawUsage) };
}

export function isDirectRunning(id) { return active.has(id); }
export function interruptDirectSession(id) {
  const turn = active.get(id);
  if (!turn) return { ok: false, error: "没有正在运行的直接 API 请求" };
  turn.controller.abort();
  return { ok: true, sessionId: id, status: "interrupting" };
}

export function recoverDirectSession(meta) {
  const live = readLiveState(meta.sessionId);
  if (meta.runMode !== "direct" || active.has(meta.sessionId) || !["starting", "running", "interrupting"].includes(live?.status)) return;
  const patch = { status: "interrupted", completedAtMs: Date.now(), stream: null, error: "服务已重启，可续接继续对话" };
  writeLiveState(meta.sessionId, { ...live, ...patch });
  upsertSessionMeta(meta.sessionId, patch, { expectedTurnId: live.turnId });
  appendEvent(meta.sessionId, { type: "turn_complete", turnId: live.turnId, ...patch, finalMessage: live.stream?.text || "" });
}

export function startDirectSession({ sessionId = "", customProviderId, prompt, title = "", model, effort, modelProfile, modelTier, attachments = [], clientMessageId = "" } = {}) {
  ensureDirs();
  const existing = sessionId ? getSessionMeta(sessionId) : null;
  const settings = readSettings();
  let config;
  try { config = resolveProviderSelection({ customProviderId: existing?.customProviderId || customProviderId }, { settings, existing }).custom; }
  catch (error) { return { ok: false, error: error.message }; }
  if (!config) return { ok: false, error: "找不到已保存的 API Key 服务商" };
  if (existing && existing.runMode !== "direct") return { ok: false, error: "已有会话不能切换运行方式，请新建会话" };
  if (!existing && config.runMode !== "direct") return { ok: false, error: "请选择直接 API 服务商" };
  if (!String(prompt || "").trim() && !attachments.length) return { ok: false, error: "请输入对话内容" };
  let options;
  try { options = resolveProfileOptions({ model, effort, modelProfile, modelTier }, config, { existing, customProviders: settings.customProviders }); }
  catch (error) { return { ok: false, error: error.message }; }
  const chosenModel = options.model;
  if (!chosenModel) return { ok: false, error: "请指定模型" };
  const id = existing?.sessionId || randomUUID(), turnId = randomUUID(), startedAtMs = Date.now();
  const profile = { ...config, ...(existing?.directConfig || {}) };
  let history, busy = false;
  const controller = new AbortController();
  withDirLock(livePath(id), () => {
    if (active.has(id)) { busy = true; return; }
    history = readJsonSafe(directHistoryPath(id), { messages: [] });
    const safePrompt = redact(String(prompt || "").trim(), profile.apiKey);
    const images = imageAttachments(attachments).map(({ kind, path, mimeType }) => ({ kind, path, mimeType }));
    history.messages.push({ role: "user", content: redact(promptWithAttachments(safePrompt, attachments, { imagePrompts: true }), profile.apiKey), ...(images.length ? { images } : {}) });
    atomicWriteJson(directHistoryPath(id), history, { mode: 0o600 });
    const meta = { provider: "direct", providerName: config.name, runMode: "direct", customProviderId: config.id,
      directConfig: { protocol: profile.protocol, baseUrl: profile.baseUrl }, protocol: profile.protocol,
      sessionRole: "master", masterSessionId: id, rootSessionId: id, depth: 0, masterCaller: "direct",
      title: existing?.title || title || safePrompt.replace(/\s+/g, " ").slice(0, 50), cwd: existing?.cwd || "", permissionMode: "chat", readOnly: true,
      model: chosenModel, requestedModel: chosenModel, effort: options.effort, requestedEffort: options.effort, modelProfileId: options.modelProfileId, modelProfileAlias: options.modelProfileAlias, modelTier: options.modelTier, fast: false, status: "running", activeTurnId: turnId,
      turnStartedAtMs: startedAtMs, nativeSessionId: null, dispatchAllowed: false, questionInfo: null, error: null };
    upsertSessionMeta(id, meta);
    writeLiveState(id, { ...meta, sessionId: id, turnId, pid: null, currentStep: { kind: "thinking", label: "等待模型回复", startedAtMs } }, { locked: true, allowNewTurn: true });
    appendEvent(id, { type: "turn_start", turnId, clientMessageId, provider: "direct", prompt: safePrompt, attachments, model: chosenModel, effort: meta.effort, requestedModel: chosenModel, requestedEffort: meta.effort, modelTier: meta.modelTier, modelProfileId: meta.modelProfileId, modelProfileAlias: meta.modelProfileAlias, permissionMode: "chat", fast: false });
    active.set(id, { controller, turnId });
  });
  if (busy) return { ok: false, error: "该对话正在回复中，请先等待或停止" };
  void executeTurn(id, turnId, profile, history, controller, clientMessageId);
  return { ok: true, sessionId: id, turnId, runMode: "direct", status: "running" };
}

async function executeTurn(id, turnId, profile, history, controller, clientMessageId) {
  let delivered = false;
  const meta = getSessionMeta(id), startedAtMs = Date.now();
  const outputTiming = { startedAtMs };
  let text = "", usage = directUsage(profile.protocol), status = "completed", error = null, lastFlush = 0;
  try {
    const result = await requestDirect(profile, history.messages, { model: meta.model, effort: meta.effort, signal: controller.signal, onDelivered() { delivered = true; if (clientMessageId) appendEvent(id, { type: "command.delivered", clientMessageId, turnId }); appendEvent(id, { type: "process.started", turnId }); }, onUsage(value) { usage = value; },
      onText(value) {
        trackTurnOutput(outputTiming, { type: "message", text: value }, (event) => appendEvent(id, { ...event, turnId }));
        text = value;
        if (Date.now() - lastFlush < 100) return;
        lastFlush = Date.now();
        const live = readLiveState(id);
        writeLiveState(id, { ...live, stream: { text, thinking: "", updatedAtMs: Date.now() }, currentStep: { kind: "thinking", label: "模型正在回复", startedAtMs } });
      } });
    text = result.text; usage = result.usage;
  } catch (failure) {
    status = controller.signal.aborted ? "interrupted" : "failed";
    error = status === "failed" ? redact(failure.message || "模型请求失败", profile.apiKey) : null;
  }
  if (clientMessageId && !delivered) appendEvent(id, { type: "command.unknown", clientMessageId, turnId, error: error || "模型请求投递未确认，不会自动重发" });
  if (text) history.messages.push({ role: "assistant", content: text });
  atomicWriteJson(directHistoryPath(id), history, { mode: 0o600 });
  const patch = { status, error, questionInfo: null, completedAtMs: Date.now(), durationMs: Date.now() - startedAtMs,
    finalMessage: text, stream: null, currentStep: { kind: status === "failed" ? "error" : "done", label: error || (status === "interrupted" ? "已停止" : "已完成") } };
  if (text) appendEvent(id, { type: "message", turnId, text, phase: "final" });
  if (error) appendEvent(id, { type: "error", turnId, message: error });
  appendEvent(id, { type: "turn_complete", provider: "direct", turnId, status, finalMessage: text, usage, durationMs: patch.durationMs });
  upsertSessionMeta(id, { ...patch, lastFinalMessage: text, totalTurns: (Number(meta.totalTurns) || 0) + 1, usage: addUsage(meta.usage, usage) }, { expectedTurnId: turnId });
  writeLiveState(id, { ...readLiveState(id), ...patch, usage });
  active.delete(id);
  void import("./runner.mjs").then(({ drainSessionQueue }) => drainSessionQueue(id, turnId)).catch(() => {});
}
