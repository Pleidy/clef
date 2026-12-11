// Older codex exec versions omit per-turn IDs and timestamp task_started in
// whole seconds. Correlate only a unique candidate inside this worker's life.
export function findExecTurn(record, candidates) {
  const start = record.processStartedAtMs || record.startedAtMs;
  if (!start || !record.userMessage) return null;
  const end = record.completedAtMs || start + 1000;
  const matches = candidates.filter(turn => !turn.clientUserMessageId &&
    turn.startedAtMs >= Math.floor(start / 1000) * 1000 && turn.startedAtMs <= end &&
    turn.userMessage === record.userMessage &&
    (!record.finalMessage || !turn.finalMessage || turn.finalMessage === record.finalMessage));
  return matches.length === 1 ? matches[0] : null;
}
