/** Comparable usage arithmetic, independent of the adapter registry. */
const tokens = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const fields = ["input", "cacheRead", "cacheWrite", "output", "reasoning", "total"];

export function addUsage(a, b) {
  if (!a && !b) return null;
  if (a?.estimatedOnly || b?.estimatedOnly) return { total: a?.total === null || b?.total === null ? null : tokens(a?.total) + tokens(b?.total), estimatedOnly: true };
  return { ...Object.fromEntries(fields.map((key) => [key, a?.[key] === null || b?.[key] === null ? null : tokens(a?.[key]) + tokens(b?.[key])])),
    ...(a?.costUsd !== undefined || b?.costUsd !== undefined ? { costUsd: tokens(a?.costUsd) + tokens(b?.costUsd) } : {}) };
}
