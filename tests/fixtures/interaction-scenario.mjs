/** Scripted server requests; the regular protocol fixtures still own each CLI. */
import { readFileSync } from "node:fs";
export function interactionScenario({ provider, emit, complete, thread, turn }) {
  if (!process.env.CLEF_INTERACTION_SCENARIO) return null;
  const scenario = JSON.parse(readFileSync(process.env.CLEF_INTERACTION_SCENARIO, "utf8"));
  let index = 0, pending, replies = [];
  const next = () => {
    pending = scenario.requests[index++];
    if (pending) {
      const frame = structuredClone(pending);
      if (frame.params?.threadId) frame.params.threadId = thread();
      if (frame.params?.turnId) frame.params.turnId = turn();
      if (frame.params?.sessionId) frame.params.sessionId = thread();
      emit(frame); return;
    }
    if (scenario.echoAnswers && provider === "codex") emit({ method: "item/completed", params: { threadId: thread(), turnId: turn(), item: { type: "agentMessage", id: "echo-input", text: JSON.stringify(replies) } } });
    if (!scenario.hold) complete();
  };
  return {
    start() { index = 0; replies = []; if (scenario.stderr) process.stderr.write(scenario.stderr + "\n"); next(); },
    receive(frame) {
      if (!pending || (frame.response?.request_id ?? frame.id) !== (pending.request_id ?? pending.id)) return false;
      replies.push(frame); next(); return true;
    },
  };
}
