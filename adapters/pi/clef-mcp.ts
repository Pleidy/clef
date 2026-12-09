import { fileURLToPath } from "node:url";

export default function clefMcp(pi: any) {
  pi.registerMcpServer("clef", {
    command: process.execPath, args: [fileURLToPath(new URL("../../mcp/server.mjs", import.meta.url))],
    env: Object.fromEntries(["CLEF_SESSION_ID", "CLEF_ROOT_ID", "CLEF_TURN_ID", "AGENT_BRIDGE_ROLE", "AGENT_BRIDGE_MASTER_SESSION"].map((key) => [key, process.env[key] || ""]).concat([["AGENT_BRIDGE_CALLER", "pi"]])),
    timeout: 43200, exposure: "direct",
  });
}
