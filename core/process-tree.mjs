import { execFileSync } from "node:child_process";

const ps = (args) => execFileSync(process.env.CLEF_PS_BIN || "ps", args, { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] });

export function isWorkerExecPid(pid, runPs = ps, sessionId = "") {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    const command = runPs(["-o", "command=", "-p", String(pid)]).trim();
    return /(?:^|\/)worker-exec\.mjs\s+.+/.test(command) &&
      (!sessionId || command.includes(`agent-bridge-job-${sessionId}-`)) || /(?:^|\/)session-host\.mjs\s+/.test(command) &&
      (!sessionId || command.includes(`session-host.mjs ${sessionId}`));
  } catch { return false; }
}

export function collectDescendants(rootPid, text) {
  const rows = String(text).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
    .filter(([pid, ppid, pgid]) => pid > 1 && Number.isInteger(ppid) && pgid > 0);
  const byParent = new Map();
  for (const row of rows) {
    if (!byParent.has(row[1])) byParent.set(row[1], []);
    byParent.get(row[1]).push(row);
  }
  const ids = new Set([rootPid]);
  const pending = [rootPid];
  while (pending.length) for (const [pid] of byParent.get(pending.shift()) || []) {
    if (!ids.has(pid)) { ids.add(pid); pending.push(pid); }
  }
  return rows.filter(([pid]) => ids.has(pid)).map(([pid, ppid, pgid]) => ({ pid, ppid, pgid }));
}

export function snapshotDescendants(rootPid, runPs = ps) {
  try { return collectDescendants(rootPid, runPs(["-axo", "pid=,ppid=,pgid="])); }
  catch { return rootPid > 1 ? [{ pid: rootPid, ppid: 0, pgid: 0 }] : []; }
}

export function signalSnapshot(snapshot, rootPid, rootSignal, kill = process.kill.bind(process)) {
  const ids = new Set(snapshot.map((row) => row.pid));
  const groups = new Set(snapshot.filter((row) => ids.has(row.pgid)).map((row) => row.pgid));
  // A shared worker process group is excluded because its leader isn't a descendant.
  for (const pgid of groups) try { kill(-pgid, pgid === rootPid ? rootSignal : "SIGTERM"); } catch {}
  for (const { pid, pgid } of snapshot) {
    if (groups.has(pgid)) continue;
    try { kill(pid, pid === rootPid ? rootSignal : "SIGTERM"); } catch {}
  }
}

export async function reapSnapshot(snapshot, { delayMs = 2500, retryMs = 120, termAfterMs = null, rootPid = 0, groupPid = 0, kill = process.kill.bind(process) } = {}) {
  const alive = ({ pid }) => { try { kill(pid, 0); return true; } catch { return false; } };
  let remaining = snapshot.filter(alive);
  const deadline = Date.now() + delayMs;
  const termAt = termAfterMs == null ? Infinity : Date.now() + termAfterMs; let escalated = false;
  while (remaining.length && Date.now() < deadline) {
    if (!escalated && Date.now() >= termAt) { signalSnapshot(remaining, rootPid, "SIGTERM", kill); escalated = true; }
    await new Promise((resolve) => setTimeout(resolve, Math.min(25, Math.max(1, deadline - Date.now()))));
    remaining = remaining.filter(alive);
  }
  if (remaining.length && groupPid && snapshot.some((p) => p.pid === groupPid && p.pgid === groupPid)) try { kill(-groupPid, "SIGKILL"); } catch {}
  for (let attempt = 0; attempt < 3; attempt++) {
    let survivors = 0;
    for (const { pid } of remaining) {
      try { kill(pid, 0); kill(pid, "SIGKILL"); survivors++; } catch {}
    }
    if (!survivors) break;
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
}
