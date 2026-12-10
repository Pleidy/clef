#!/usr/bin/env node
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { spawn, execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const root = mkdtempSync(join(tmpdir(), "clef-monitor-startup-"));
for (const name of ["monitor", "core", "adapters", "mcp", "package.json"]) cpSync(new URL(`../${name}`, import.meta.url), join(root, name), { recursive: true });
const socket = createServer();
await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
const env = { ...process.env, HOME: root, CLEF_HOME: join(root, "state-home"), AGENT_BRIDGE_PORT: String(port) };
let fixtureProcesses = false;
try { execFileSync("/bin/ps", ["-p", String(process.pid), "-o", "command="], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
catch (error) {
  if (error.code === "EPERM" || error.code === "EACCES" || /operation not permitted|permission denied|sandbox/i.test(String(error.stderr || error.message))) fixtureProcesses = true;
  else throw error;
}
if (fixtureProcesses) {
  // Only a sandbox permission denial permits fixture process identity.
  const probe = join(root, "fixture-process-probe.mjs");
  writeFileSync(probe, `import cp from 'node:child_process'; import fs from 'node:fs'; import {join} from 'node:path'; import {syncBuiltinESMExports} from 'node:module';
  const original=cp.execFileSync;
  cp.execFileSync=(bin,args,options)=>{
    if(bin==='/bin/ps') {
      const pid=Number(args[args.indexOf('-p')+1]), file=join(process.env.CLEF_HOME,'state','monitor-'+process.env.AGENT_BRIDGE_PORT+'.pid');
      if(fs.existsSync(file)&&Number(fs.readFileSync(file,'utf8').trim())===pid) {process.kill(pid,0);return 'node '+${JSON.stringify(join(root, "monitor/server.mjs"))};}
      throw Error('not the fixture monitor');
    }
    if(bin==='/usr/sbin/lsof') return '';
    return original(bin,args,options);
  };syncBuiltinESMExports();`);
  env.NODE_OPTIONS = `${env.NODE_OPTIONS || ""} --import=${pathToFileURL(probe).href}`.trim();
}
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
  const [major, minor, patch] = pkg.version.split(".").map(Number);
  pkg.version = `${major}.${minor}.${patch + 1}`; writeFileSync(join(root, "package.json"), JSON.stringify(pkg));
  await launch(); const upgraded = await health();
  assert.notEqual(upgraded.pid, current.pid); assert.equal(upgraded.version, pkg.version); current = upgraded;
  assert.doesNotThrow(() => process.kill(worker.pid, 0));
  console.log(`PASS monitor: reuse matching service; restart changed fingerprint/version; detached worker survives; ${fixtureProcesses ? "sandbox fixture ps/lsof" : "real ps/lsof"}`);
} finally {
  if (current?.pid) { try { process.kill(current.pid, "SIGTERM"); } catch {} }
  worker.kill("SIGTERM");
  rmSync(root, { recursive: true, force: true });
}
