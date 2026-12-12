#!/usr/bin/env node
/** Protocol-only fixture. It never opens a network connection or invokes a model. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { interactionScenario } from "./interaction-scenario.mjs";
const args = process.argv.slice(2), provider = process.env.CLEF_NATIVE_PROVIDER || "codex";
const contract = JSON.parse(readFileSync(new URL("resident-protocol.json", import.meta.url), "utf8"));
if (args.includes("--version")) { if (process.env.CLEF_FIXTURE_PROBE_DELAY_MS) await new Promise((resolve) => setTimeout(resolve, Number(process.env.CLEF_FIXTURE_PROBE_DELAY_MS))); console.log(({ codex: "codex-cli 0.173.0", claude: "2.1.330 (Claude Code)", opencode: "1.19.6", antigravity: "1.5.26", pi: "1.8.0", dsh: "0.2.2-rc.5" })[provider]); process.exit(0); }
const native = args[0] === "app-server" || args.includes("--input-format") || args.includes("acp") || args.includes("rpc");
if (native && !["codex", "claude"].includes(provider)) {
  await import("./fake-phase-c-cli.mjs");
} else if (native && process.env.CLEF_NATIVE_REPLAY === "1") {
  await import("./native-protocol/replay-cli.mjs");
} else if (!native) {
  if (args[0] === "resume" && !args.includes("exec")) {
    if (process.env.CLEF_NATIVE_TUI_HOLD) {
      const root = process.env.CLEF_FIXTURE_DIR; mkdirSync(root, { recursive: true });
      writeFileSync(join(root, `${process.pid}.process.json`), JSON.stringify({ pid: process.pid, ppid: process.ppid, pgid: process.ppid, command: `${process.execPath} ${new URL(import.meta.url).pathname} resume ${args[1]}` }));
      setInterval(() => {}, 1000);
    } else setTimeout(() => process.exit(0), 150);
  }
  else { process.env.CLEF_FIXTURE_PROVIDER = provider; await import("./fake-cli.mjs"); }
} else {
  const root = process.env.CLEF_FIXTURE_DIR, sessionId = process.env.CLEF_SESSION_ID;
  mkdirSync(root, { recursive: true });
  const nativeId = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : `native-${sessionId}`;
  const stateFile = join(root, `${nativeId}.native.json`), log = join(root, "resident-wire.jsonl");
  const record = (data) => appendFileSync(log, JSON.stringify({ sessionId, provider, pid: process.pid, atMs: Date.now(), ...data }) + "\n");
  const parentCommand = `${process.execPath} ${new URL("../../core/session-host.mjs", import.meta.url).pathname} ${sessionId}`;
  writeFileSync(join(root, `${process.ppid}.process.json`), JSON.stringify({ pid: process.ppid, ppid: 0, pgid: process.ppid, command: parentCommand }));
  writeFileSync(join(root, `${process.pid}.process.json`), JSON.stringify({ pid: process.pid, ppid: process.ppid, pgid: process.ppid, command: `${process.execPath} ${new URL(import.meta.url).pathname}` }));
  let saved = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {}, active = false, turnId = "", timer, approvalRequest, rejectedSteer = false;
  let threadId = nativeId, serial = 0, prompt = "", injected = [], requestId = 0;
  const emit = (frame) => { record({ direction: "out", frame }); console.log(JSON.stringify(frame)); };
  const persist = () => writeFileSync(stateFile, JSON.stringify({ prompt, injected, interrupted: saved.interrupted === true, completed: !active }));
  const state = () => emit(provider === "codex" ? { method: "thread/status/changed", params: { threadId, status: { type: active ? "active" : "idle", activeFlags: [] } } } : { type: "system", subtype: "session_state_changed", state: active ? "running" : "idle", session_id: threadId });
  const interactions = interactionScenario({ provider, emit, complete, thread: () => threadId, turn: () => turnId });
  function complete(status = "completed") {
    clearTimeout(timer); active = false; saved.interrupted = status === "interrupted"; persist();
    const text = `native OK: ${prompt.slice(-100)}${injected.length ? ` / 插话: ${injected.join(" / ")}` : ""}`;
    if (provider === "codex") {
      emit({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: `message-${turnId}`, text } } });
      emit({ method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage: { last: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 3, totalTokens: 13, reasoningOutputTokens: 1 } } } });
      emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status, items: [], error: null } } });
      if (process.env.CLEF_NATIVE_DEFER_IDLE) {
        const idleGate = setInterval(() => { if (existsSync(join(root, `${sessionId}.idle-release`))) { clearInterval(idleGate); state(); } }, 20);
      } else state();
    } else {
      emit({ type: "result", subtype: "success", is_error: false, result: text, session_id: threadId, usage: { input_tokens: 10, output_tokens: 3 } }); state();
    }
  }
  function run(text, resume = false) {
    prompt = resume ? saved.prompt || "native recovery" : text; injected = resume ? saved.injected || [] : [];
    active = true; saved.interrupted = false; turnId = `native-turn-${++serial}`; persist(); state();
    if (provider === "codex") emit({ method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress", items: [] } } });
    else emit({ type: "system", subtype: "init", session_id: threadId, model: "fixture-model" });
    if (interactions) { interactions.start(); return; }
    if (provider === "codex" && prompt.includes("LIVE_UPDATES")) {
      // Let the test inspect a running step before releasing the next batch.
      let batch = 0;
      timer = setInterval(() => {
        const path = join(root, `${sessionId}.updates-${batch}.json`);
        if (!existsSync(path)) return;
        batch++;
        const frames = JSON.parse(readFileSync(path, "utf8"));
        if (!frames.length) return complete();
        for (const { method, params } of frames) emit({ method, params: { threadId, turnId, ...params } });
      }, 20);
      return;
    }
    if (/CRASH/.test(prompt) && !existsSync(stateFile + ".crashed")) {
      writeFileSync(stateFile + ".crashed", "1"); timer = setTimeout(() => process.exit(9), 140); return;
    }
    if (/APPROVE|DENY/.test(prompt)) {
      const id = `approve-${++requestId}`, input = { command: prompt.includes("DENY") ? "git reset --hard" : "curl https://fixture.invalid" };
      approvalRequest = id;
      emit(provider === "codex" ? { id, method: "item/commandExecution/requestApproval", params: { threadId, turnId, itemId: "command-1", startedAtMs: Date.now(), cwd: process.cwd(), command: input.command } }
        : { type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: "tool-1" } }); return;
    }
    if (!/HOLD/.test(prompt) || resume) timer = setTimeout(() => complete(), 100);
  }
  createInterface({ input: process.stdin }).on("line", (line) => {
    const frame = JSON.parse(line); record({ direction: "in", frame });
    if (interactions?.receive(frame)) return;
    if (provider === "codex") {
      const { id, method, params = {} } = frame;
      const reply = (result) => emit({ id, result });
      if (method && method !== "initialized") {
        const schema = contract.methods[method];
        if (!schema || schema.required.some((key) => !(key in params)) || Object.keys(params).some((key) => !schema.fields.includes(key))) {
          emit({ id, error: { code: -32602, message: `fixture protocol schema mismatch: ${method}` } }); return;
        }
      }
      if (process.env.CLEF_C_OPTIONAL_REJECT && method === "turn/start" && (params.effort || params.serviceTier)) { emit({ id, error: { code: -32602, message: params.effort ? "unsupported reasoning effort" : "unsupported serviceTier" } }); return; }
      if (method === "initialize") { if (!process.env.CLEF_NATIVE_HOLD_HANDSHAKE) reply({ userAgent: process.env.CLEF_NATIVE_BAD_HANDSHAKE ? "codex-cli 0.1.0" : "codex-cli 0.173.0", codexHome: process.env.CODEX_HOME, platformOs: "macos", platformFamily: "unix" }); }
      else if (method === "initialized") return;
      else if (["thread/start", "thread/resume", "thread/fork"].includes(method)) { threadId = method === "thread/fork" ? nativeId : params.threadId || nativeId; reply({ thread: { id: threadId, status: { type: "idle" }, turns: [] }, model: params.model || "fixture-model", approvalPolicy: params.approvalPolicy, cwd: process.cwd(), sandbox: { type: "workspaceWrite" } }); }
      else if (method === "thread/compact/start") { reply({}); emit({ method: "item/completed", params: { threadId, turnId, item: { id: "compact-item", type: "contextCompaction" } } }); emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed", items: [] } } }); }
      else if (method === "thread/read") reply({ thread: { id: threadId, status: { type: process.env.CLEF_NATIVE_IDLE_UNKNOWN ? "notLoaded" : active ? "active" : "idle" } } });
      else if (method === "turn/start") { run((params.input || []).map((it) => it.text || "").join(""), params.input?.length === 0); reply({ turn: { id: turnId, status: "inProgress", items: [] } }); }
      else if (method === "turn/steer") {
        if (params.expectedTurnId !== turnId || !active || !rejectedSteer && params.input.some((it) => it.text?.includes("REJECT_STEER"))) { rejectedSteer = true; emit({ id, error: { code: -32000, message: "turn changed" } }); return; }
        injected.push(params.input.map((it) => it.text).join("")); persist(); reply({ turnId });
      }
      else if (method === "turn/interrupt") { reply({}); complete("interrupted"); }
      else if (method) reply({});
      else if (id === approvalRequest) { approvalRequest = null; complete(); }
    } else {
      if (frame.type === "control_request") {
        const request = frame.request || {}, subtype = request.subtype;
        if (process.env.CLEF_C_OPTIONAL_REJECT && subtype === "apply_flag_settings") { emit({ type: "control_response", response: { subtype: "error", request_id: frame.request_id, error: "unsupported optional setting" } }); return; }
        let response = {};
        if (subtype === "initialize") { response = { commands: JSON.parse(process.env.CLEF_NATIVE_FIXTURE_COMMANDS || "[]"), models: [], session_state: "idle" }; }
        emit({ type: "control_response", response: { subtype: "success", request_id: frame.request_id, response } });
        if (subtype === "interrupt") complete("interrupted");
      } else if (frame.type === "user") {
        const text = typeof frame.message.content === "string" ? frame.message.content : frame.message.content.map((it) => it.text || "").join("");
        if (active) { injected.push(text); persist(); } else run(text);
      } else if (frame.type === "control_response" && frame.response.request_id === approvalRequest) { approvalRequest = null; complete(); }
    }
  });
  process.stdin.on("end", () => { clearTimeout(timer); record({ closed: true }); process.exit(0); });
  record({ started: true, args });
}
