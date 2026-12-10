#!/usr/bin/env node
/** Small detached watchdog shared by all hosts in one Clef state directory. */
import { atomicWriteJson, getSessionMeta, isPidAlive, readJsonSafe, readSettings, readLiveState, withDirLock } from "./store.mjs";
import { hostControl, hostPaths, hosts, isHostPid, isNativeSessionPid, persistentEnabled, readLease, spawnSessionHost, updateHost } from "./session-runtime.mjs";
import { snapshotDescendants, signalSnapshot, reapSnapshot } from "./process-tree.mjs";

let ticking = false;
async function tick() {
  if (ticking) return; ticking = true;
  try {
    const registry = hosts(), settings = readSettings();
    for (const entry of Object.values(registry)) {
      if (!getSessionMeta(entry.sessionId)) continue;
      const lease = readLease(entry.sessionId);
      if (lease?.owner === "terminal") {
        if (isPidAlive(lease.pid) || !lease.pid && lease.ticket && Date.now() - lease.acquiredAtMs < 120000) continue;
        const paths = hostPaths(entry.sessionId), meta = getSessionMeta(entry.sessionId), job = readJsonSafe(paths.job, null);
        if (isPidAlive(entry.cliPid)) {
          if (!isNativeSessionPid(entry.cliPid, meta?.nativeSessionId)) continue;
          const snapshot = snapshotDescendants(entry.cliPid); signalSnapshot(snapshot, entry.cliPid, "SIGTERM"); await reapSnapshot(snapshot, { delayMs: 300 });
        }
        let released = false;
        withDirLock(paths.lease, () => {
          const current = readLease(entry.sessionId);
          if (current?.generation !== lease.generation || isPidAlive(current.pid)) return;
          atomicWriteJson(paths.lease, { pid: 0, generation: current.generation + 1, owner: "chat", acquiredAtMs: Date.now() }); released = true;
        });
        if (released && job && persistentEnabled(settings, job.customProviderId)) spawnSessionHost({ ...job, nativeSessionId: meta?.nativeSessionId || job.nativeSessionId }, { recover: true });
        else if (released) updateHost(entry.sessionId, { requestedClose: true, status: "recycled", pid: 0, cliPid: null });
        continue;
      }
      if (entry.requestedClose || ["fallback", "recycled"].includes(entry.status)) continue;
      if (isHostPid(entry.pid, entry.sessionId)) {
        if (!persistentEnabled(settings, getSessionMeta(entry.sessionId)?.customProviderId)) hostControl(entry.sessionId, { type: "shutdown" });
        continue;
      }
      // Parent startup may still be exec'ing the Node binary.
      if (isPidAlive(entry.pid)) continue;
      const job = readJsonSafe(hostPaths(entry.sessionId).job, null);
      if (!job) { updateHost(entry.sessionId, { requestedClose: true, status: "failed" }, entry); continue; }
      if (!persistentEnabled(settings, job.customProviderId)) { updateHost(entry.sessionId, { requestedClose: true, status: "recycled" }, entry); continue; }
      // A surviving child belongs to the dead host's detached process group.
      // Verify the recorded relationship before reaping; never signal an arbitrary PID.
      const snapshot = snapshotDescendants(entry.cliPid);
      const root = snapshot.find((row) => row.pid === entry.cliPid);
      if (root?.pgid === entry.pid) { signalSnapshot(snapshot, root.pid, "SIGTERM"); await reapSnapshot(snapshot, { delayMs: 300 }); }
      const live = readLiveState(entry.sessionId);
      if (live?.pid && live.pid !== entry.pid && isPidAlive(live.pid)) { updateHost(entry.sessionId, { requestedClose: true, status: "fallback" }, entry); continue; }
      spawnSessionHost(job, { recover: true, expectedHost: entry });
    }
  } finally { ticking = false; }
}
setInterval(() => void tick(), 500);
// Allow the first parent to publish its registry entry before deciding to exit.
setTimeout(() => void tick(), 1000);
