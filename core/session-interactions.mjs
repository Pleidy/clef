/** Native client requests share the existing approval journal and host inbox. */
export function mcpToolName(name = "", server = "") {
  if (/^mcp__[\w.-]+__[\w.-]+$/.test(name)) return name;
  if (server && name) return `mcp__${server}__${name}`;
  const match = String(name).match(/^clef[._](agent_\w+)$/);
  return match ? `mcp__clef__${match[1]}` : "";
}
export const isClefTool = (name) => /^mcp__clef__[\w.-]+$/.test(name || "");

function fieldsFor(schema = {}) {
  const properties = schema.properties || {}, required = schema.required || [];
  if (schema.type && schema.type !== "object" || Array.isArray(properties) || typeof properties !== "object" || !properties || required.some((key) => !(key in properties))) return null;
  const fields = [];
  for (const [id, value] of Object.entries(properties)) {
    if (!value || !["string", "boolean"].includes(value.type) || value.anyOf || value.allOf || value.$ref) return null;
    const options = value.enum?.map((value, index) => ({ value, label: value === undefined ? "" : schema.properties[id].enumNames?.[index] || value }))
      || value.oneOf?.map((option) => ({ value: option.const, label: option.title || option.const }));
    if (options && (value.type !== "string" || options.some((option) => typeof option.value !== "string"))) return null;
    fields.push({ id, type: value.type, title: value.title || id, description: value.description || "", required: required.includes(id),
      ...(options ? { options } : {}), ...(value.default != null ? { default: value.default } : {}),
      ...(value.minLength != null ? { minLength: value.minLength } : {}), ...(value.maxLength != null ? { maxLength: value.maxLength } : {}) });
  }
  return fields;
}

export function describeInteraction(request) {
  const p = request.params || {}, meta = p._meta || {};
  if (request.method === "mcpServer/elicitation/request") {
    if (p.mode === "url") return { kind: "unsupported", reason: "暂不支持在聊天内完成 URL 授权，已取消此请求", url: p.url || "" };
    if (p.mode && p.mode !== "form") return { kind: "unsupported", reason: `暂不支持 ${p.mode} 交互，已取消此请求` };
    const fields = fieldsFor(p.requestedSchema || {});
    if (!fields) return { kind: "unsupported", reason: "表单包含无法呈现的字段，已取消整个请求" };
    if (meta.codex_approval_kind === "mcp_tool_call" && !fields.length) {
      const name = meta.tool_name || meta.toolName || meta.codex_tool_name || p.toolName || "tool";
      return { kind: "approval", tool: mcpToolName(name, p.serverName), input: meta.tool_params || p.input || {}, mcp: true };
    }
    return { kind: "form", message: p.message || "请填写执行端请求的信息", fields };
  }
  if (request.method === "item/tool/requestUserInput") return { kind: "question", message: "执行端等待你的回答", questions: (p.questions || []).map((q) => ({
    id: q.id, header: q.header || "", question: q.question || "", isSecret: q.isSecret === true, options: q.options || [],
  })) };
  if (["can_use_tool", "session/request_permission", "pi/requestApproval"].includes(request.method) || request.method.endsWith("/requestApproval")) {
    const name = p.tool_name || (request.method.includes("commandExecution") ? "Bash" : request.method.includes("fileChange") ? "Edit" : "Read");
    const tool = mcpToolName(name) || name;
    return { kind: "approval", tool, input: p.input || (p.command ? { command: p.command } : p.permissions || { path: p.grantRoot || p.cwd || "" }), mcp: tool.startsWith("mcp__") };
  }
  return { kind: "unsupported", reason: "此执行端交互尚未接入，未执行该请求" };
}

export function supportsSessionPersistence(request) {
  const persist = request.params?._meta?.persist;
  return persist === "session" || Array.isArray(persist) && persist.includes("session");
}

export function interactionAnswers(interaction, answers = {}) {
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) throw Error("请提交问题的回答");
  const values = {}, publicAnswers = {}, secrets = [];
  if (interaction.kind === "question") {
    for (const q of interaction.questions) {
      const answer = answers[q.id]?.answers;
      if (!Array.isArray(answer) || answer.some((s) => typeof s !== "string")) throw Error(`请回答：${q.header || q.question}`);
      values[q.id] = { answers: answer };
      publicAnswers[q.id] = { answers: q.isSecret ? answer.map(() => "[REDACTED]") : answer };
      if (q.isSecret) secrets.push(...answer.filter(Boolean));
    }
  } else {
    for (const field of interaction.fields) {
      const value = answers[field.id];
      if (value == null) { if (field.required) throw Error(`请填写：${field.title}`); else continue; }
      if (typeof value !== field.type || field.options && !field.options.some((option) => option.value === value) || typeof value === "string" && (value.length < (field.minLength || 0) || value.length > (field.maxLength ?? Infinity))) throw Error(`请检查：${field.title}`);
      values[field.id] = publicAnswers[field.id] = value;
    }
  }
  return { values, publicAnswers, secrets };
}

export function redactSecrets(value, secrets) {
  if (!secrets.size && !secrets.length) return value;
  if (typeof value === "string") return [...secrets].filter(Boolean).reduce((text, secret) => text.split(secret).join("[REDACTED]"), value);
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactSecrets(item, secrets)]));
  return value;
}

export function redactCredentialText(value, secrets) {
  return redactSecrets(String(value), secrets)
    .replace(/(\b(?:proxy[-_])?authorization["']?\s*[:=][ \t]*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\r\n"',;}]+)/gi, "$1[REDACTED]")
    .replace(/\b((?:[\w-]*(?:key|token|secret|password))["']?\s*[:=][ \t]*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s&，。；,}]+)/gi, "$1[REDACTED]")
    .replace(/\b(Bearer|Basic)\s+[^\s"'<>]+/gi, "$1 [REDACTED]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_.-]+/g, "[REDACTED]");
}

// Secret answers redact human content, not routing IDs, enum values or cwd.
// A one-character answer must not corrupt the session's UUID or permission mode.
export function redactInteractionOutput(value, secrets) {
  if (!secrets.size && !secrets.length) return value;
  if (typeof value === "string") return redactSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((item) => typeof item === "object" && item ? redactInteractionOutput(item, secrets) : item);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    /^(?:text|message|prompt|originalPrompt|userMessage|finalMessage|lastFinalMessage|latestMessage|detail|input|output|outputPreview|label|title|summary|description|question|answers|reason|error|errorMessage|thinking|stream)$/.test(key) ? redactSecrets(item, secrets) : typeof item === "object" && item ? redactInteractionOutput(item, secrets) : item]));
  return value;
}

/** A cancellation must match the method's response schema, never a guessed OK. */
export function cancelledInteraction(request, protocol) {
  if (protocol === "app-server") {
    if (request.method === "mcpServer/elicitation/request") return { id: request.id, result: { action: "cancel" } };
    if (request.method === "item/tool/requestUserInput") return { id: request.id, result: { answers: {} } };
    if (request.method === "item/tool/call") return { id: request.id, result: { contentItems: [], success: false } };
    if (request.method === "item/permissions/requestApproval") return { id: request.id, result: { permissions: {}, scope: "turn" } };
    if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(request.method)) return { id: request.id, result: { decision: "decline" } };
  }
  if (protocol === "rpc") return { type: "extension_ui_response", id: request.id, cancelled: true };
  if (protocol === "stream-json") return { type: "control_response", response: { subtype: "error", request_id: request.id, error: "Clef 尚未接入此交互请求，已取消" } };
  if (request.method === "session/request_permission") return { jsonrpc: "2.0", id: request.id, result: { outcome: { outcome: "cancelled" } } };
  return { ...(protocol === "acp" ? { jsonrpc: "2.0" } : {}), id: request.id, error: { code: -32601, message: "Clef 尚未接入此请求，无法提供合法的取消结果" } };
}
