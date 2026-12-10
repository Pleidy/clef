/** NDJSON MCP client for local fake-CLI tests; no network or model calls. */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export function mcpClient(env = {}, { command = process.execPath, args = [fileURLToPath(new URL("../../mcp/server.mjs", import.meta.url))], inheritEnv = true } = {}) {
  const child = spawn(command, args, { env: { ...(inheritEnv ? process.env : {}), ...env }, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map(); let nextId = 0, errors = "";
  child.stderr.on("data", (chunk) => { errors += chunk; });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line), entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id); clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
    else entry.resolve(message.result);
  });
  child.on("exit", (code) => {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error(`MCP exited ${code}: ${errors}`)); }
    pending.clear();
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timeout: ${method} ${JSON.stringify(params)} ${errors}`)); }, 55_000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  return { child, request, stderr: () => errors, call: (name, args) => request("tools/call", { name, arguments: args }),
    close: () => { child.stdin.end(); if (child.exitCode === null) child.kill("SIGTERM"); } };
}
export const toolText = (result) => (result.content || []).map((part) => part.text || "").join("\n");
