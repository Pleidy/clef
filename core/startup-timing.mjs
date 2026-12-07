/** Optional diagnostics; never let timing-log I/O affect startup. */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { LOGS_DIR } from "./store-base.mjs";

export function logStartupTiming(stage, durationMs, details = {}) {
  if (process.env.CLEF_STARTUP_TIMING !== "1") return;
  try {
    mkdirSync(LOGS_DIR, { recursive: true });
    appendFileSync(join(LOGS_DIR, "startup-timing.log"), JSON.stringify({
      at: new Date().toISOString(), pid: process.pid, stage,
      durationMs: Math.round(durationMs * 100) / 100, ...details,
    }) + "\n");
  } catch {}
}
