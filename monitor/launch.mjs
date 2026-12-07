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
await ensureMonitorRunning({ restart: wantRestart });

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
