import { evaluateToolCall } from "../../core/policy.mjs";

export default function clefGuard(pi: any) {
  pi.on("tool_call", async (event: any, ctx: any) => {
    if (process.env.CLEF_SESSION_HOST === "1" && ctx.mode === "rpc") {
      const decision = await ctx.ui.select(JSON.stringify({ clefApproval: true, toolName: event.toolName, input: event.input }), ["允许一次", "本会话允许", "拒绝", "以完全访问运行"]);
      if (!decision || decision === "拒绝") return { block: true, reason: "[CLEF_DENIED] 用户拒绝此操作" };
      return;
    }
    const result = evaluateToolCall(process.env.CLEF_PERMISSION_MODE || "ask", event.toolName, event.input, { cwd: ctx.cwd || process.cwd(), readOnly: process.env.CLEF_TASK_READ_ONLY === "1" });
    if (!result.allowed) return { block: true, reason: result.reason };
  });
}
