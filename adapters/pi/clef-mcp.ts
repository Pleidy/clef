import { fileURLToPath } from "node:url";
import { clefMcpEnv } from "../../core/store-base.mjs";

export default function clefMcp(pi: any) {
  pi.registerMcpServer("clef", {
    command: process.execPath, args: [fileURLToPath(new URL("../../mcp/server.mjs", import.meta.url))],
    env: clefMcpEnv({ ...process.env, AGENT_BRIDGE_CALLER: "pi" }),
    timeout: 43200, exposure: "direct",
  });
}
