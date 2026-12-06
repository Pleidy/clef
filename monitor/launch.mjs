#!/usr/bin/env node
/**
 * Ensure the unified Clef monitor server is running, wait briefly until
 * /api/health responds, and print the page URL.
 *
 * Safe restart (`--restart`): ONLY terminates the verified monitor listener PID
 * (from state/monitor.pid or `lsof -ti tcp:<port> -sTCP:LISTEN`), never touching
 * client processes connected to the port (such as Antigravity NetworkService).
 *
 * CLI: node launch.mjs [--restart] [masterSessionId]
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureMonitorRunning, MONITOR_PORT, MONITOR_URL } from "../core/runner.mjs";
import { STATE_DIR } from "../core/store.mjs";

const args = process.argv.slice(2);
const wantRestart = args.includes("--restart");
let sessionId = "";
let masterSessionId = "";
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === "--restart") continue;
  if (a === "--session" && args[i + 1]) {
    sessionId = args[i + 1];
    i += 1;
    continue;
  }
  if (!a.startsWith("-") && !masterSessionId) masterSessionId = a;
}
const PID_FILE = join(STATE_DIR, "monitor.pid");

function isMonitorProcess(pid) {
  if (!pid || pid <= 0) return false;
  try {
    const cmd = execFileSync("/bin/ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    return cmd.includes("monitor/server.mjs");
  } catch {
    return false;
  }
}

function findListenerPids() {
  const pids = new Set();
  if (existsSync(PID_FILE)) {
    const p = Number(readFileSync(PID_FILE, "utf8").trim());
    if (isMonitorProcess(p)) pids.add(p);
  }
  try {
    // Strictly LISTEN only — never match client connections!
    const out = execFileSync("/usr/sbin/lsof", ["-ti", `tcp:${MONITOR_PORT}`, "-sTCP:LISTEN"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    for (const line of out.split(/\s+/)) {
      const p = Number(line);
      if (isMonitorProcess(p)) pids.add(p);
    }
  } catch {}
  return [...pids];
}

if (wantRestart) {
  for (const pid of findListenerPids()) {
    try { process.kill(pid, "SIGTERM"); } catch {}
  }
  for (let i = 0; i < 20; i++) {
    if (findListenerPids().length === 0) break;
    await new Promise((r) => setTimeout(r, 150));
  }
}

await ensureMonitorRunning();

for (let i = 0; i < 30; i++) {
  try {
    const r = await fetch(`${MONITOR_URL}/api/health`);
    if (r.ok) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

const qp = new URLSearchParams();
if (masterSessionId) qp.set("masterSessionId", masterSessionId);
if (sessionId) qp.set("sessionId", sessionId);
const qs = qp.toString();
const url = qs ? `${MONITOR_URL}/?${qs}` : MONITOR_URL;
console.log(url);
