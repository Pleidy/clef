export const mcpApproval = (id = "mcp-1", server = "clef", tool = "agent_list_sessions", input = {}) => ({ id, method: "mcpServer/elicitation/request", params: {
  threadId: "<THREAD>", turnId: "<TURN>", serverName: server, mode: "form", message: `Allow ${server}.${tool}?`, requestedSchema: { type: "object", properties: {} },
  _meta: { codex_approval_kind: "mcp_tool_call", tool_name: tool, tool_params: input, persist: ["session"] },
} });
export const ownApproval = (provider) => provider === "codex" ? mcpApproval() : provider === "claude" ? { type: "control_request", request_id: "own-1", request: { subtype: "can_use_tool", tool_name: "mcp__clef__agent_start", input: { prompt: "write hello.txt" } } }
  : provider === "pi" ? { type: "extension_ui_request", id: "own-1", method: "select", title: JSON.stringify({ clefApproval: true, toolName: "mcp__clef__agent_start", input: {} }), options: ["允许一次", "本会话允许", "拒绝", "以完全访问运行"] }
    : { jsonrpc: "2.0", id: "own-1", method: "session/request_permission", params: { sessionId: "<THREAD>", toolCall: { toolCallId: "own-tool", toolName: "mcp__clef__agent_start", title: "mcp__clef__agent_start", kind: "other", rawInput: {} }, options: [{ kind: "allow_once", optionId: "once", name: "Allow" }, { kind: "allow_always", optionId: "session", name: "Always" }, { kind: "reject_once", optionId: "deny", name: "Deny" }] } };
export const questionRequest = () => ({ id: "question-1", method: "item/tool/requestUserInput", params: { threadId: "<THREAD>", turnId: "<TURN>", itemId: "question-item", isBlocking: true, questions: [
  { id: "style", header: "风格", question: "希望使用哪种写作风格？", options: [{ label: "简洁", description: "一段说明" }, { label: "详细", description: "列出步骤" }] },
  { id: "private", header: "秘密回答", question: "请输入本次验证口令", isSecret: true },
] } });
export const formRequest = () => ({ id: "form-1", method: "mcpServer/elicitation/request", params: { threadId: "<THREAD>", turnId: "<TURN>", serverName: "notes", mode: "form", message: "填写笔记信息", requestedSchema: { type: "object", properties: {
  title: { type: "string", title: "标题", minLength: 1 }, publish: { type: "boolean", title: "公开笔记", default: false }, tone: { type: "string", title: "语气", enum: ["brief", "detailed"], enumNames: ["简洁", "详细"] },
}, required: ["title", "publish", "tone"] } } });
export const unsupportedRequests = () => [
  { id: "url-1", method: "mcpServer/elicitation/request", params: { threadId: "<THREAD>", serverName: "notes", mode: "url", elicitationId: "url-auth", message: "Complete authorization", url: "https://example.invalid/authorize" } },
  { id: "complex-1", method: "mcpServer/elicitation/request", params: { threadId: "<THREAD>", serverName: "notes", mode: "form", requestedSchema: { type: "object", properties: { nested: { type: "object", properties: { value: { type: "string" } } } } } } },
  { id: "unknown-1", method: "future/client/request", params: {} },
];
