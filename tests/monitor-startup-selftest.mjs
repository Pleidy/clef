#!/usr/bin/env node
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { spawn } from "node:child_process";

const root = mkdtempSync(join(tmpdir(), "clef-monitor-startup-"));
for (const name of ["monitor", "core", "adapters", "mcp", "package.json"]) cpSync(new URL(`../${name}`, import.meta.url), join(root, name), { recursive: true });
const socket = createServer();
await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
const env = { ...process.env, HOME: root, CLEF_HOME: join(root, "state-home"), AGENT_BRIDGE_PORT: String(port) };
const launch = () => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [join(root, "monitor/launch.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stderr.on("data", (chunk) => { output += chunk; });
  child.on("error", reject);
  child.on("exit", (code) => {
    if (code === 0) return resolve();
    try { output += "\nMonitor log:\n" + readFileSync(join(env.CLEF_HOME, "state/logs/_monitor.log"), "utf8"); } catch {}
    reject(new Error(output));
  });
});
const health = async () => (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
let current;
const worker = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
try {
  await launch(); current = await health();
  assert.equal(current.version, JSON.parse(readFileSync(join(root, "package.json"))).version);
  assert.match(current.fingerprint, /^[a-f0-9]{64}$/);
  await launch(); assert.equal((await health()).pid, current.pid);
  writeFileSync(join(root, "core/fingerprint-change.mjs"), "// changed on disk\n");
  await launch(); const changed = await health();
  assert.notEqual(changed.pid, current.pid); assert.notEqual(changed.fingerprint, current.fingerprint); current = changed;
  const pkg = JSON.parse(readFileSync(join(root, "package.json")));
  pkg.version = "1.1.1"; writeFileSync(join(root, "package.json"), JSON.stringify(pkg));
  await launch(); const upgraded = await health();
  assert.notEqual(upgraded.pid, current.pid); assert.equal(upgraded.version, "1.1.1"); current = upgraded;
  assert.doesNotThrow(() => process.kill(worker.pid, 0));
  console.log("PASS monitor: reuse matching service; restart changed fingerprint/version; detached worker survives");
} finally {
  if (current?.pid) { try { process.kill(current.pid, "SIGTERM"); } catch {} }
  worker.kill("SIGTERM");
  rmSync(root, { recursive: true, force: true });
}
