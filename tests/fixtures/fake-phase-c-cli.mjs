/** ACP/pi protocol fixture. Recorded OpenCode tapes and explicitly identified spec fixtures. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { interactionScenario } from "./interaction-scenario.mjs";
const provider = process.env.CLEF_NATIVE_PROVIDER, root = process.env.CLEF_FIXTURE_DIR, sessionId = process.env.CLEF_SESSION_ID;
if (process.env.CLEF_C_FAIL_START_ONCE && !existsSync(join(root, `${sessionId}.failed-start`))) { writeFileSync(join(root, `${sessionId}.failed-start`), "1"); process.exit(7); }
const contract = JSON.parse(readFileSync(new URL("native-protocol/phase-c-contracts.json", import.meta.url)));
const real = JSON.parse(readFileSync(new URL("native-protocol/opencode-1.19.6-ocgo.json", import.meta.url)));
const agy = JSON.parse(readFileSync(new URL("native-protocol/agy-1.5.26-handshake.json", import.meta.url)));
mkdirSync(root, { recursive: true });
writeFileSync(join(root, `${process.ppid}.process.json`), JSON.stringify({ pid: process.ppid, ppid: 0, pgid: process.ppid, command: `${process.execPath} ${new URL("../../core/session-host.mjs", import.meta.url).pathname} ${sessionId}` }));
writeFileSync(join(root, `${process.pid}.process.json`), JSON.stringify({ pid: process.pid, ppid: process.ppid, pgid: process.ppid, command: `${process.execPath} ${import.meta.filename}` }));
const record = (direction, frame) => appendFileSync(join(root, "resident-wire.jsonl"), JSON.stringify({ sessionId, provider, pid: process.pid, direction, frame, atMs: Date.now() }) + "\n");
const emit = (frame) => { record("out", frame); process.stdout.write(JSON.stringify(frame) + "\n"); };
let nativeId = randomUUID(), active = false, promptId, text = "", approvalId, timer, tape = [], cursor = 0;
const maps = new Map();
for (const row of real.frames) { if (row.frame.result?.sessionId) maps.set(row.frame.result.sessionId, nativeId); if (row.frame.params?.sessionId) maps.set(row.frame.params.sessionId, nativeId); }
const mapped = (v, key) => typeof v === "string" ? maps.get(v) || v.replaceAll("<ISOLATED>", process.env.HOME) : typeof v === "number" && key === "id" ? maps.get(v) ?? v : Array.isArray(v) ? v.map((x) => mapped(x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapped(x, k)])) : v;
function flush() { while (cursor < tape.length && tape[cursor].direction === "out") emit(mapped(tape[cursor++].frame)); }
function replay(frame) {
  const expected = tape[cursor]?.frame;
  if (!expected) return false;
  if (expected.method ? expected.method !== frame.method : expected.id !== frame.id) return false;
  if (expected.id !== undefined) maps.set(expected.id, frame.id);
  cursor++; flush(); return true;
}
const option = (id) => ({ id, name: id, type: "select", currentValue: id === "model" ? "fixture-model" : "low", options: [{ value: "fixture-model", name: "fixture-model" }, { value: "deepseek-v4.1-flash", name: "deepseek-v4.1-flash" }, { value: "low", name: "low" }] });
const update = (data) => emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: nativeId, update: data } });
const interactions = interactionScenario({ provider, emit, complete, thread: () => nativeId, turn: () => "interaction-turn" });
function complete() {
  clearTimeout(timer); active = false;
  if (provider === "pi") { for (const frame of contract.rpcEvents.slice(1)) emit(frame); }
  else { update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ACP DONE" } }); update({ sessionUpdate: "usage_update", used: 86000, size: 100000 }); emit({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } }); }
}
function start(message) {
  active = true; text = message;
  if (provider === "pi") emit(contract.rpcEvents[0]);
  if (interactions) { interactions.start(); return; }
  if (text.includes("WRITE")) {
    writeFileSync(join(process.cwd(), "changed.txt"), text.includes("LONG_DIFF") ? Array.from({ length: 100 }, (_, i) => `added ${i}`).join("\n") + "\n" : "after\nadded\n"); writeFileSync(join(process.cwd(), "new.txt"), "new\n");
    mkdirSync(join(process.cwd(), ".omo/run-continuation"), { recursive: true }); writeFileSync(join(process.cwd(), ".omo/run-continuation/runtime.json"), '{"runtime":true}\n');
  }
  if (/APPROVE|DENY|AUTO_(?:READ|EDIT|COMMAND|NETWORK|OUTSIDE|PREFIX|RISK)/.test(text)) {
    approvalId = "permission-1";
    let input = { command: text.includes("DENY") ? "git reset --hard" : "git init", riskLevel: "high" }, tool = "bash";
    if (text.includes("AUTO_READ")) input = { command: "ls -la; cat notes.txt" };
    if (text.includes("AUTO_COMMAND")) input = { command: "mkdir -p sub; printf ok > sub/note.txt" };
    if (/AUTO_EDIT|AUTO_OUTSIDE/.test(text)) { tool = "edit"; input = { path: join(process.cwd(), text.includes("AUTO_OUTSIDE") ? "../outside.txt" : "notes.txt") }; }
    if (text.includes("AUTO_NETWORK")) input = { command: "curl https://fixture.invalid" };
    if (text.includes("AUTO_PREFIX")) input = { command: "export CI=true DEBIAN_FRONTEND=noninteractive GIT_TERMINAL_PROMPT=0 GIT_EDITOR=:; curl https://fixture.invalid" };
    if (provider === "pi") emit({ type: "extension_ui_request", id: approvalId, method: "select", title: JSON.stringify({ clefApproval: true, toolName: tool, input }), options: ["允许一次", "本会话允许", "拒绝", "以完全访问运行"] });
    else emit({ jsonrpc: "2.0", id: approvalId, method: "session/request_permission", params: { sessionId: nativeId, toolCall: { toolCallId: "call-1", title: input.command || input.path, kind: tool === "edit" ? "edit" : "execute", rawInput: input }, options: [{ optionId: "allow", kind: "allow_once", name: "Allow" }, { optionId: "deny", kind: "reject_once", name: "Deny" }] } });
  } else if (!text.includes("HOLD")) timer = setTimeout(complete, 120);
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const f = JSON.parse(line); record("in", f);
  if (interactions?.receive(f)) return;
  if (process.env.CLEF_C_RECORDED === "1" && provider === "opencode") {
    if (cursor < tape.length && replay(f)) return;
    if (f.method === "session/prompt") {
      const message = f.params.prompt.map((p) => p.text || "").join("");
      const scenario = message === "/compact" ? "compact" : message.match(/REPLAY ([\w-]+)/)?.[1];
      tape = real.frames.filter((r) => r.scenario === scenario); cursor = tape.findIndex((r) => r.direction === "in" && r.frame.method === "session/prompt");
      if (cursor >= 0) { replay(f); return; }
    }
  }
  const method = provider === "pi" ? f.type : f.method;
  const reply = (data) => emit(provider === "pi" ? { type: "response", id: f.id, command: method, success: true, data } : { jsonrpc: "2.0", id: f.id, result: data });
  if (process.env.CLEF_C_OPTIONAL_REJECT && (method === "set_thinking_level" || method === "session/set_config_option" && f.params.configId !== "model")) {
    emit(provider === "pi" ? { type: "response", id: f.id, command: method, success: false, error: "Unsupported thinking level" } : { jsonrpc: "2.0", id: f.id, error: { code: -32602, message: "Unsupported reasoning effort" } }); return;
  }
  if (provider === "pi") {
    if (method === "get_state") {
      if (process.env.CLEF_C_BAD_HANDSHAKE) { reply({}); for (const frame of contract.rpcEvents.slice(1)) emit(frame); }
      else if (process.env.CLEF_C_SLOW_IDLE && text) setTimeout(() => reply({ ...contract.piState, sessionId: nativeId, isStreaming: active }), 2000);
      else reply({ ...contract.piState, sessionId: nativeId, isStreaming: active });
    }
    else if (method === "get_session_stats") reply(contract.piStats);
    else if (method === "get_commands") reply({ commands: [] });
    else if (method === "set_model") reply({ provider: f.provider, id: f.modelId });
    else if (method === "prompt") { reply({ disposition: "started" }); start(f.message); }
    else if (method === "steer") { reply({ disposition: "queued" }); text += f.message; }
    else if (method === "abort") { reply({}); complete(); }
    else if (method === "extension_ui_response") { approvalId = null; complete(); }
    else if (method === "compact") {
      if (text.includes("NO_COMPACT")) emit({ type: "response", id: f.id, command: method, success: false, error: "Unknown command: compact" });
      else reply({ summary: "Compacted context", tokensBefore: 86000 });
    }
    else if (method === "clone") { nativeId = randomUUID(); reply({ cancelled: false }); }
    else reply({});
  } else {
    if (method === "initialize") {
      const init = provider === "dsh" ? contract.dshInitialize : (provider === "antigravity" ? agy : real).frames.find((r) => r.frame.result?.agentCapabilities).frame.result;
      const result = process.env.CLEF_C_BAD_HANDSHAKE ? { ...init, protocolVersion: 99 } : init;
      if (process.env.CLEF_C_SLOW_HANDSHAKE) setTimeout(() => reply(result), 9000); else reply(result);
    } else if (["session/new", "session/load", "session/resume", "_session/fork", "session/fork"].includes(method)) {
      if (process.env.CLEF_C_AUTH_REQUIRED) { emit({ jsonrpc: "2.0", id: f.id, error: { code: -32000, message: "Authentication required" } }); return; }
      if (["session/resume", "session/load"].includes(method)) nativeId = f.params.sessionId;
      if (process.env.CLEF_C_RECORDED === "1") reply({ sessionId: nativeId, configOptions: [{ ...option("model"), options: [{ value: "deepseek-v4.1-flash", name: "deepseek-v4.1-flash" }] }] });
      else if (process.env.CLEF_C_SLOW_HANDSHAKE) setTimeout(() => reply({ sessionId: nativeId, configOptions: [option("model"), option("reasoning_effort")] }), 6500);
      else reply({ sessionId: nativeId, configOptions: [option("model"), ...(process.env.CLEF_C_NO_EFFORT ? [] : [option("reasoning_effort")]), ...(interactions ? [{ id: "mode", type: "select", currentValue: "default", options: ["plan", "accept-edits", "default"].map((value) => ({ value, name: value })) }] : [])] });
    } else if (method === "session/set_config_option" || method === "session/set_model") reply({});
    else if (method === "session/prompt") { promptId = f.id; start(f.params.prompt.map((p) => p.text).join("")); }
    else if (method === "session/cancel") complete();
    else if (f.id === approvalId) { approvalId = null; complete(); }
    else if (method) reply({});
  }
});
process.stdin.on("end", () => { clearTimeout(timer); process.exit(0); });
