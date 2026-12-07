/** Recursive stand-in invoked by fake-cli only for NESTED_FIXTURE prompts. */
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { mcpClient, toolText } from "./mcp-client.mjs";

export async function runNestedFixture({ prompt, provider, finish }) {
  const payload = JSON.parse(prompt.match(/NESTED_FIXTURE (\{[^\n]+\})/)[1]);
  const client = mcpClient({ AGENT_BRIDGE_CALLER: provider });
  const record = (entry) => appendFileSync(join(process.env.CLEF_FIXTURE_DIR, "nested.jsonl"), JSON.stringify({ sessionId: process.env.CLEF_SESSION_ID, ...entry }) + "\n");
  try {
    const tools = await client.request("tools/list");
    record({ type: "tools", blocking: tools.tools.find((t) => t.name === "agent_start")?.description.includes("阻塞"),
      identity: { root: process.env.CLEF_ROOT_ID, turn: process.env.CLEF_TURN_ID, role: process.env.AGENT_BRIDGE_ROLE },
      timeout: process.env.MCP_TOOL_TIMEOUT });
    const results = await Promise.all([0, 1].map(async (i) => {
      const args = { provider, cwd: process.cwd(), prompt: `NESTED_FIXTURE ${JSON.stringify({ ...payload, path: `${payload.path}.${i}` })}`,
        master_session_id: "model-forged-master", conflict_policy: "queue" };
      const result = await client.call("agent_start", args), text = toolText(result);
      record({ type: "dispatch", path: args.prompt, isError: result.isError || false, text });
      return text.match(/^session_id: ([^\s]+)/m)?.[1];
    }));
    const ids = results.filter(Boolean);
    if (ids.length) {
      const waited = await client.call("agent_wait", { session_ids: ids, timeout_sec: 45 });
      record({ type: "wait", isError: waited.isError || false, text: toolText(waited) });
    }
    if (payload.hold) while (!existsSync(join(process.env.CLEF_FIXTURE_DIR, `${process.env.CLEF_SESSION_ID}.release`))) await new Promise((resolve) => setTimeout(resolve, 25));
  } finally { client.close(); }
  finish();
}
