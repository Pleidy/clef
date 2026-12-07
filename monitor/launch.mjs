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

import { ensureMonitorRunning, MONITOR_URL } from "../core/runner.mjs";
import { logStartupTiming } from "../core/startup-timing.mjs";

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
const ensureStarted = performance.now();
const ensured = await ensureMonitorRunning({ restart: wantRestart });
logStartupTiming("launch.ensureMonitor", performance.now() - ensureStarted, { restart: wantRestart, ok: ensured });

const healthStarted = performance.now();
let ready = false;
for (let i = 0; i < 30; i++) {
  try {
    const r = await fetch(`${MONITOR_URL}/api/health`);
    if (r.ok) { ready = true; break; }
  } catch {}
  await new Promise((r) => setTimeout(r, 200));
}
logStartupTiming("launch.healthReady", performance.now() - healthStarted, { ok: ready });

const qp = new URLSearchParams();
if (masterSessionId) qp.set("masterSessionId", masterSessionId);
if (sessionId) qp.set("sessionId", sessionId);
const qs = qp.toString();
const url = qs ? `${MONITOR_URL}/?${qs}` : MONITOR_URL;
console.log(url);
// performance.now() includes process/module startup, before this file's imports finish.
logStartupTiming("launch.total", performance.now(), { ok: ready });
