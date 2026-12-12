/** Output timing and transient reconnect status, shared by exec and resident hosts. */
export function trackTurnOutput(state, ev, emit, now = Date.now()) {
  const retry = /reconnecting[.\s…]*(\d+)\s*\/\s*(\d+)/i.exec(String(ev.message || ev.text || ""));
  if (retry) {
    emit({ type: "turn.reconnecting", attempt: Number(retry[1]), total: Number(retry[2]) });
    state.reconnecting = true;
    return true;
  }
  const output = ev.type === "thinking" || ev.type === "action" || ev.type === "plan" || ev.type === "message" && Boolean(ev.text) || ev.type === "stream_delta" && Boolean(ev.textDelta || ev.thinkingDelta || ev.activeTool);
  if (!output) return false;
  if (state.firstOutputMs === undefined) {
    state.firstOutputMs = Math.max(0, now - state.startedAtMs);
    emit({ type: "turn.first_output", durationMs: state.firstOutputMs });
  }
  if (state.reconnecting) { emit({ type: "turn.reconnecting", attempt: null }); state.reconnecting = false; }
  return false;
}
