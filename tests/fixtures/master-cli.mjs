/** A model stand-in dispatches once through its actual MCP identity transport. */
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mcpClient, toolText } from "./mcp-client.mjs";

export async function runMasterFixture({ provider, args, finish }) {
  const identityKeys = ["AGENT_BRIDGE_ROLE", "AGENT_BRIDGE_MASTER_SESSION", "CLEF_SESSION_ID", "CLEF_ROOT_ID", "CLEF_TURN_ID"];
  let identity = Object.fromEntries(identityKeys.map((key) => [key, process.env[key] || ""]));
  if (provider === "codex") {
    const setting = args.find((arg) => arg.startsWith("mcp_servers.clef.env_vars="));
    const allowed = JSON.parse(setting.slice(setting.indexOf("=") + 1));
    identity = Object.fromEntries(identityKeys.map((key) => [key, allowed.includes(key) ? process.env[key] || "" : ""]));
  } else if (provider === "dsh") {
    const patches = JSON.parse(readFileSync(args[args.indexOf("--patch") + 1], "utf8"));
    const entry = patches.flatMap((item) => item.insert || [item]).find((item) => item.id === "clef-mcp");
    identity = entry.config.env;
  } else if (provider === "pi") {
    const pluginUrl = new URL("../../adapters/pi/clef-mcp.ts", import.meta.url);
    const source = readFileSync(pluginUrl, "utf8").replace(/^import[^\n]+\n/, "").replace("export default ", "").replace("pi: any", "pi").replaceAll("import.meta.url", JSON.stringify(pluginUrl.href));
    const plugin = new Function("process", "fileURLToPath", `${source}; return clefMcp;`)(process, fileURLToPath);
    plugin({ registerMcpServer(name, config) { assert.equal(name, "clef"); identity = config.env; } });
  }
  const client = mcpClient({ ...Object.fromEntries(identityKeys.map((key) => [key, ""])), ...identity, AGENT_BRIDGE_CALLER: provider });
  try {
    const result = await client.call("agent_start", { provider: provider === "codex" ? "claude" : "codex", prompt: `审核 ${provider} 桌面会话方案`, label: "审核桌面会话方案", task_intent: "analysis", background: false });
    const text = toolText(result);
    appendFileSync(join(process.env.CLEF_FIXTURE_DIR, "master-dispatch.jsonl"), JSON.stringify({ master: process.env.CLEF_SESSION_ID, provider, identity, isError: Boolean(result.isError), text }) + "\n");
    assert(!result.isError, text);
  } finally { client.close(); }
  finish();
}
