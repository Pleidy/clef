export const PERMISSION_MODES = ["ask", "auto-review", "full-access"];
export const PERMISSION_LABELS = { ask: "请求批准", "auto-review": "帮我批准", "full-access": "完全访问权限" };
export const PERMISSION_DESCRIPTIONS = { ask: "编辑外部文件或使用互联网时始终询问", "auto-review": "仅对检测到的风险操作请求批准", "full-access": "可不受限地访问互联网和电脑上的文件" };
export const PERMISSION_ALIASES = { auto: "ask", "accept-edits": "ask", "read-only": "ask", turbo: "full-access" };
export const permissionRank = (mode) => PERMISSION_MODES.indexOf(resolvePermissionMode({ permissionMode: mode }));
export function resolvePermissionMode({ permissionMode, readOnly, sandbox } = {}, fallback = "ask") {
  if (permissionMode !== undefined && !PERMISSION_MODES.includes(permissionMode) && !Object.hasOwn(PERMISSION_ALIASES, permissionMode)) throw new Error("permissionMode 必须是 ask / auto-review / full-access");
  if (readOnly !== undefined && typeof readOnly !== "boolean") throw new Error("readOnly 必须是布尔值");
  if (permissionMode !== undefined) return PERMISSION_ALIASES[permissionMode] || permissionMode;
  if (sandbox === "danger-full-access") return "full-access";
  return PERMISSION_ALIASES[fallback] || (PERMISSION_MODES.includes(fallback) ? fallback : "ask");
}
/** Old read-only was a user tier; new readOnly is a separate per-task option. */
export function normalizeSessionPermissions(session) {
  if (!session || session.runMode === "direct" || session.permissionMode === "chat") return session;
  const legacy = session.permissionVersion !== 3 && (session.permissionMode === "read-only" || session.readOnly === true);
  return { ...session, permissionVersion: 3, permissionMode: resolvePermissionMode(session),
    ...(session.sessionPermissionMode ? { sessionPermissionMode: resolvePermissionMode({ permissionMode: session.sessionPermissionMode }) } : {}),
    ...(legacy ? { readOnly: false } : {}) };
}
export const codexApprovalPolicy = (mode, readOnly = false) => !readOnly && resolvePermissionMode({ permissionMode: mode }) === "full-access"
  ? { granular: { sandbox_approval: false, rules: false, skill_approval: false, request_permissions: false, mcp_elicitations: true } } : "on-request";
export const codexSandboxPolicy = (mode, readOnly = false) => readOnly ? { type: "readOnly", networkAccess: false }
  : resolvePermissionMode({ permissionMode: mode }) === "full-access" ? { type: "dangerFullAccess" }
  : { type: "workspaceWrite", networkAccess: resolvePermissionMode({ permissionMode: mode }) === "auto-review" };
