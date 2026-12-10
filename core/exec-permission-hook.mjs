/** Claude exec has no interactive transport; return a visible retryable denial. */
import { evaluateToolCall } from "./policy.mjs";
let source = "";
for await (const chunk of process.stdin) source += chunk;
const input = JSON.parse(source), result = evaluateToolCall(process.env.CLEF_PERMISSION_MODE || "ask", input.tool_name, input.tool_input,
  { cwd: input.cwd || process.cwd(), readOnly: process.env.CLEF_TASK_READ_ONLY === "1" });
process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: result.allowed ? "allow" : "deny", permissionDecisionReason: result.reason || "Clef 会话权限" } }) + "\n");
