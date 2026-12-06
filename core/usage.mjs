/** Provider counters have different cache semantics; keep only comparable totals. */
const count = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const tokens = (value) => count(value) ? value : 0;
const fields = ["input", "cacheRead", "cacheWrite", "output", "reasoning", "total"];

export function normalizeUsage(provider, raw) {
  if (provider !== "codex" && provider !== "claude") return null;
  // SQLite history knows only the total, never an input/output breakdown.
  if (provider === "codex" && count(raw)) return { total: raw, estimatedOnly: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const keys = provider === "codex"
    ? ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"]
    : ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"];
  if (!keys.some((key) => count(raw[key]))) return null;
  const output = tokens(raw.output_tokens);
  if (provider === "codex") {
    // Cached input and reasoning are already included in input/output respectively.
    const input = tokens(raw.input_tokens);
    return {
      input, cacheRead: tokens(raw.cached_input_tokens), cacheWrite: tokens(raw.cache_write_input_tokens),
      output, reasoning: tokens(raw.reasoning_output_tokens), total: tokens(raw.total_tokens) || input + output,
    };
  }
  const cacheRead = tokens(raw.cache_read_input_tokens);
  const cacheWrite = tokens(raw.cache_creation_input_tokens);
  const input = tokens(raw.input_tokens) + cacheRead + cacheWrite;
  return { input, cacheRead, cacheWrite, output, reasoning: tokens(raw.output_tokens_details?.thinking_tokens), total: input + output };
}

export function addUsage(a, b) {
  if (!a && !b) return null;
  if (a?.estimatedOnly || b?.estimatedOnly) return { total: tokens(a?.total) + tokens(b?.total), estimatedOnly: true };
  return Object.fromEntries(fields.map((key) => [key, tokens(a?.[key]) + tokens(b?.[key])]));
}
