/** Quota event parsing and passive capture, independent of registry initialization. */
import { join } from "node:path";
import { STATE_DIR, atomicWriteJson, readJsonSafe, withDirLock } from "./store-base.mjs";

const iso = (value) => {
  const ms = typeof value === "number" ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
};
const pct = (value) => Math.max(0, Math.min(100, Number(value)));
const key = (r) => `${r.provider}:${String(r.family || "").toLowerCase()}:${r.window}`;

export function parseAgyQuota(text, observedAtMs = Date.now()) {
  const records = [];
  for (const line of String(text).split(/\r?\n/)) {
    const cells = line.split("\t").map((cell) => cell.trim());
    if (cells.length !== 4) continue;
    // agy usage: family, window, remaining percentage, reset timestamp.
    const [family, windowText, remaining, reset] = cells;
    const value = remaining.match(/^(\d+(?:\.\d+)?)%$/)?.[1];
    const window = /weekly|seven.?day|7.?day/i.test(windowText) ? "weekly" : /five.?hour|5.?h/i.test(windowText) ? "5h" : "";
    if (!value || !window || !family) continue;
    records.push({ provider: "antigravity", family, window, usedPct: pct(100 - Number(value)), resetsAt: iso(reset), observedAtMs, stale: false });
  }
  return records;
}

export function parseCodexQuota(raw, observedAtMs = Date.now()) {
  const payload = raw?.payload?.type === "token_count" ? raw.payload : raw;
  const limits = payload?.rate_limits;
  if (!limits || typeof limits !== "object") return [];
  const records = [];
  for (const window of Object.values(limits)) {
    if (!window || typeof window !== "object" || !Number.isFinite(window.window_minutes) || window.window_minutes <= 0 || !Number.isFinite(window.used_percent)) continue;
    records.push({ provider: "codex", family: limits.limit_name || (limits.limit_id === "codex" ? "Codex" : limits.limit_id) || "Codex", window: Number(window.window_minutes) <= 360 ? "5h" : "weekly",
      usedPct: pct(window.used_percent), resetsAt: iso(window.resets_at), observedAtMs, stale: false });
  }
  return records;
}

export function parseClaudeQuota(raw, observedAtMs = Date.now()) {
  if (raw?.type !== "rate_limit_event") return [];
  const windows = raw.rate_limit_info?.unifiedWindows;
  return Object.entries(windows || {}).flatMap(([name, value]) => {
    if (!["five_hour", "seven_day"].includes(name) || !Number.isFinite(value?.utilization)) return [];
    return [{ provider: "claude", family: "Claude Code", window: name === "five_hour" ? "5h" : "weekly", usedPct: pct(Number(value.utilization) * 100),
      resetsAt: iso(value.resetsAt), observedAtMs, stale: false }];
  });
}

export function observeQuota(records, stateDir = STATE_DIR) {
  for (const provider of new Set(records.map((r) => r.provider))) {
    const file = join(stateDir, "quota", `${provider}.json`);
    try {
      withDirLock(file, () => {
        const previous = readJsonSafe(file, []);
        const map = new Map((Array.isArray(previous) ? previous : []).map((r) => [key(r), r]));
        for (const record of records.filter((r) => r.provider === provider)) {
          if ((map.get(key(record))?.observedAtMs || 0) <= record.observedAtMs) map.set(key(record), record);
        }
        atomicWriteJson(file, [...map.values()]);
      });
    } catch { /* Passive quota capture must never fail a model turn. */ }
  }
}

