export const PERMISSION_MODES = ["read-only", "accept-edits", "auto", "turbo"];

export function resolvePermissionMode({ permissionMode, readOnly, sandbox } = {}, fallback = "auto") {
  if (permissionMode !== undefined && !PERMISSION_MODES.includes(permissionMode)) {
    throw new Error("permissionMode 必须是 read-only / accept-edits / auto / turbo");
  }
  if (readOnly !== undefined && typeof readOnly !== "boolean") throw new Error("readOnly 必须是布尔值");
  if (readOnly === true) return "read-only";
  if (permissionMode !== undefined) return permissionMode;
  // Legacy callers may still send a sandbox. HTTP never accepts this field.
  if (sandbox === "read-only" || sandbox === "plan") return "read-only";
  if (sandbox === "danger-full-access") return "turbo";
  return PERMISSION_MODES.includes(fallback) ? fallback : "auto";
}
