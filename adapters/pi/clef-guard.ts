import { evaluateToolCall } from "../../core/policy.mjs";

export default function clefGuard(pi: any) {
  pi.on("tool_call", (event: any) => {
    const result = evaluateToolCall(process.env.CLEF_PERMISSION_MODE || "auto", event.toolName, event.input);
    if (!result.allowed) return { block: true, reason: result.reason };
  });
}
