/** Replay recorded wire frames, never connect to a provider or load credentials. */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
const provider = process.env.CLEF_NATIVE_PROVIDER, sessionId = process.env.CLEF_SESSION_ID, root = process.env.CLEF_FIXTURE_DIR;
const fixture = JSON.parse(readFileSync(new URL(provider === "codex" ? "codex-0.173.0-ocgo.json" : "claude-2.1.330.json", import.meta.url), "utf8"));
const threadId = randomUUID(), mappings = new Map(), playedTurns = new Set();
const recordedThread = fixture.frames.find((r) => r.frame.result?.thread?.id)?.frame.result.thread.id || fixture.frames.find((r) => r.frame.session_id)?.frame.session_id;
mappings.set(recordedThread, threadId);
mkdirSync(root, { recursive: true });
writeFileSync(join(root, `${process.ppid}.process.json`), JSON.stringify({ pid: process.ppid, ppid: 0, pgid: process.ppid, command: `${process.execPath} ${new URL("../../../core/session-host.mjs", import.meta.url).pathname} ${sessionId}` }));
writeFileSync(join(root, `${process.pid}.process.json`), JSON.stringify({ pid: process.pid, ppid: process.ppid, pgid: process.ppid, command: `${process.execPath} ${import.meta.filename}` }));
const record = (direction, frame) => appendFileSync(join(root, "resident-wire.jsonl"), JSON.stringify({ sessionId, provider, pid: process.pid, direction, frame, atMs: Date.now(), recordedReplay: true }) + "\n");
const map = (value, key = "") => {
  if (typeof value === "string") return mappings.get(value) ?? value.replaceAll("<ISOLATED>", process.env.HOME).replaceAll("<HOME>", process.env.HOME);
  if (typeof value === "number" && ["id", "request_id"].includes(key)) return mappings.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => map(v));
  return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, map(v, k)])) : value;
};
const emit = (frame) => { const mapped = map(frame); record("out", mapped); process.stdout.write(JSON.stringify(mapped) + "\n"); };
const rows = (scenario) => fixture.frames.filter((r) => r.scenario === scenario && r.direction !== "history");
let tape = [], cursor = 0, active = false;
function history() {
  if (provider !== "codex") return;
  const dir = join(process.env.CODEX_HOME, "sessions"); mkdirSync(dir, { recursive: true });
  const records = fixture.frames.filter((r) => r.direction === "history" && (r.frame.type === "session_meta" || playedTurns.has(r.frame.payload?.turn_id) || playedTurns.has(r.frame.payload?.turn_attribution?.turn_id)));
  writeFileSync(join(dir, `rollout-${threadId}.jsonl`), records.map((r) => JSON.stringify(map(r.frame))).join("\n") + "\n");
}
function pump() {
  while (cursor < tape.length && tape[cursor].direction === "out") {
    const frame = tape[cursor++].frame;
    if (frame.method === "turn/started") { playedTurns.add(frame.params.turn.id); active = true; }
    if (frame.method === "turn/completed") active = false;
    emit(frame);
  }
  if (cursor === tape.length) history();
}
function accept(expected, incoming) {
  if (expected.id !== undefined && incoming.id !== undefined) mappings.set(expected.id, incoming.id);
  if (expected.request_id) mappings.set(expected.request_id, incoming.request_id);
  if (expected.uuid) mappings.set(expected.uuid, incoming.uuid);
  if (expected.params?.clientUserMessageId) mappings.set(expected.params.clientUserMessageId, incoming.params.clientUserMessageId);
  cursor++; pump();
}
function matches(expected, incoming) {
  if (provider === "codex") return expected.method ? expected.method === incoming.method : expected.id !== undefined && map(expected.id, "id") === incoming.id;
  return expected.type === incoming.type && (expected.type !== "control_request" || expected.request.subtype === incoming.request?.subtype);
}
function begin(scenario, incoming) {
  if (scenario === "separate-results") {
    // Real first/next result frames, scheduled around an in-flight injection.
    const first = rows("first"), next = rows("next");
    const index = first.findIndex((r) => r.frame.type === "result");
    tape = [...first.slice(0, index), next.find((r) => r.direction === "in" && r.frame.type === "user"), ...first.slice(index), ...next.filter((r) => r.direction === "out")];
  } else tape = rows(scenario);
  cursor = tape.findIndex((r) => r.direction === "in" && (r.frame.method === "turn/start" || r.frame.type === "user"));
  if (cursor < 0) throw Error(`No recorded scenario: ${scenario}`);
  accept(tape[cursor].frame, incoming);
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line); record("in", frame);
  if (cursor < tape.length && tape[cursor].direction === "in" && matches(tape[cursor].frame, frame)) { accept(tape[cursor].frame, frame); return; }
  const method = provider === "codex" ? frame.method : frame.request?.subtype;
  const reply = (result) => emit(provider === "codex" ? { id: frame.id, result } : { type: "control_response", response: { subtype: "success", request_id: frame.request_id, response: result } });
  if (method === "initialize") {
    const original = fixture.frames.find((r) => r.direction === "out" && (provider === "codex" ? r.frame.result?.userAgent : r.frame.type === "control_response"));
    reply(provider === "codex" ? { ...original.frame.result, codexHome: process.env.CODEX_HOME } : original.frame.response.response);
  } else if (method === "thread/start" || method === "thread/resume") {
    const original = fixture.frames.find((r) => r.frame.result?.thread);
    reply({ ...map(original.frame.result), thread: { ...map(original.frame.result.thread), id: threadId, status: { type: "idle" } } });
  } else if (method === "thread/read") reply({ thread: { id: threadId, status: { type: active ? "active" : "idle" } } });
  else if (method === "turn/start" || frame.type === "user") {
    const text = provider === "codex" ? (frame.params.input || []).map((i) => i.text).join("") : frame.message.content.map((i) => i.text).join("");
    const scenario = text.match(/REPLAY ([\w-]+)/)?.[1] || "continue";
    begin(scenario, frame);
  } else if (method && method !== "initialized") reply({});
});
process.stdin.on("end", () => process.exit(0));
