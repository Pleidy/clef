/** Passive quota observations only. No OAuth tokens or credentials are read. */
import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { STATE_DIR, LOGS_DIR, readJsonSafe } from "./store-base.mjs";
import { codexHomes } from "./codex-lock.mjs";

import { getDescriptor, PROVIDER_IDS } from "../adapters/index.mjs";
import { observeQuota } from "./quota-events.mjs";
export { observeQuota, parseAgyQuota, parseCodexQuota, parseClaudeQuota } from "./quota-events.mjs";
export const QUOTA_TTL_MS = 5 * 60_000;
const timestamp = (value) => {
  const ms = typeof value === "number" ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
};

export function createQuotaReader({ homes = codexHomes(), logsDir = LOGS_DIR, stateDir = STATE_DIR, now = Date.now } = {}) {
  const offsets = new Map();
  let lastScan = -Infinity;
  const diagnostics = { bytesRead: 0, scans: 0 };
  function recentFiles(root, pattern, recursive) {
    const files = [], dirs = [root];
    while (dirs.length) {
      const dir = dirs.shift();
      let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.isDirectory() && recursive && dirs.length < 2000) dirs.push(path);
        if (entry.isFile() && pattern.test(entry.name)) {
          try { const st = statSync(path); if (now() - st.mtimeMs < 4 * 86400_000) files.push({ path, st }); } catch {}
        }
      }
    }
    return files.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs).slice(0, 80);
  }
  function scanFile({ path, st }, parse) {
    let cursor = offsets.get(path);
    if (!cursor || cursor.ino !== st.ino || cursor.offset > st.size) cursor = { ino: st.ino, offset: Math.max(0, st.size - 2 * 1024 * 1024), remainder: Buffer.alloc(0), skipFirst: st.size > 2 * 1024 * 1024 };
    if (st.size === cursor.offset) return;
    let fd;
    try { fd = openSync(path, "r"); } catch { return; }
    const records = [];
    try {
      const buf = Buffer.alloc(64 * 1024);
      while (cursor.offset < st.size) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, st.size - cursor.offset), cursor.offset);
        if (!n) break;
        diagnostics.bytesRead += n; cursor.offset += n;
        const data = Buffer.concat([cursor.remainder, buf.subarray(0, n)]);
        let from = 0, end;
        while ((end = data.indexOf(10, from)) >= 0) {
          const line = data.subarray(from, end).toString("utf8"); from = end + 1;
          if (cursor.skipFirst) { cursor.skipFirst = false; continue; }
          try {
            const raw = JSON.parse(line), observedAtMs = timestamp(raw.timestamp) || st.mtimeMs;
            records.push(...parse(raw, observedAtMs));
          } catch {}
        }
        cursor.remainder = data.subarray(from);
        if (cursor.remainder.length > 2 * 1024 * 1024) { cursor.remainder = Buffer.alloc(0); cursor.skipFirst = true; }
      }
    } finally { closeSync(fd); }
    offsets.set(path, cursor);
    if (records.length) observeQuota(records, stateDir);
  }
  return {
    diagnostics,
    inspect({ force = false } = {}) {
      if (force || now() - lastScan >= QUOTA_TTL_MS) {
        lastScan = now(); diagnostics.scans++;
        for (const id of PROVIDER_IDS) getDescriptor(id).quota?.({ homes, logsDir, recentFiles, scanFile });
      }
      return PROVIDER_IDS.filter((id) => getDescriptor(id).quota).flatMap((provider) => {
        const records = readJsonSafe(join(stateDir, "quota", `${provider}.json`), []);
        return Array.isArray(records) ? records : [];
      })
        .map((record) => {
          const windowReset = record.resetsAt ? now() > Date.parse(record.resetsAt)
            : now() - record.observedAtMs > (record.window === "weekly" ? 7 * 86400_000 : 5 * 3600_000);
          return { ...record, windowReset, stale: windowReset, syncMode: getDescriptor(record.provider)?.capabilities.quota };
        });
    },
  };
}
export const quotaReader = createQuotaReader();
