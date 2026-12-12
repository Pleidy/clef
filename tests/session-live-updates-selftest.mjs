#!/usr/bin/env node
/** Inspect each running Codex item through the host, journal, HTTP and SSE. */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { installResidentClis } from "./fixtures/resident-environment.mjs";

assert.equal(process.env.CLEF_SMOKE_ISOLATED_HOME, "1", "run through tests/run-regressions.mjs");
const home = process.env.HOME, port = Number(process.env.AGENT_BRIDGE_PORT);
assert.notEqual(port, 43917);
installResidentClis(home);
const cwd = join(home, "project"), base = "http://127.0.0.1:" + port;
mkdirSync(cwd);
const store = await import("../core/store.mjs");
const { startWorkerSession } = await import("../core/runner.mjs");
const { shutdownSessionHost } = await import("../core/session-runtime.mjs");
const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));

const frame = (method, params) => ({ method, params });
const start = (item) => frame("item/started", { item, startedAtMs: Date.now() });
const done = (item) => frame("item/completed", { item, completedAtMs: Date.now() });
const readLines = (path) => readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
async function until(test, label) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (test()) return;
    await sleep(25);
  }
  throw Error("Timed out waiting for " + label);
}

let id, reader;
try {
  const job = await startWorkerSession({ provider: "codex", prompt: "LIVE_UPDATES", cwd, role: "master", taskIntent: "analysis" });
  assert(job.ok, job.error);
  id = job.sessionId;
  const detail = async () => (await (await fetch(base + "/api/session?id=" + id)).json()).session;
  const events = () => readLines(store.eventsPath(id));
  const live = () => store.readLiveState(id);
  const turn = () => store.readSessionCommands(id).turns.at(-1);
  const step = (turn, itemId) => turn.steps.find((s) => s.id === itemId);
  let batch = 0;
  const send = (...frames) => store.atomicWriteJson(join(process.env.CLEF_FIXTURE_DIR, id + ".updates-" + batch++ + ".json"), frames);
  await until(() => turn()?.deliveryStatus === "delivered", "turn delivery");
  const wire = readLines(join(process.env.CLEF_FIXTURE_DIR, "resident-wire.jsonl"));
  assert.equal(wire.find((r) => r.frame?.method === "turn/start").frame.params.summary, "auto");

  const thought = start({ type: "reasoning", id: "think", summary: [] });
  const summary = (delta) => frame("item/reasoning/summaryTextDelta", { itemId: "think", summaryIndex: 0, delta });
  const warning = frame("warning", { message: "普通提示" });
  send(frame("model/rerouted", { fromModel: "first", toModel: "second", reason: "highRiskCyberActivity" }),
    warning, warning, frame("configWarning", { summary: "配置提示", details: "配置详情" }),
    frame("deprecationNotice", { summary: "弃用提示" }), frame("guardianWarning", { message: "审查提示" }), warning,
    thought, summary("先检查"));
  await until(() => step(turn(), "think")?.detail === "先检查", "reasoning delta");
  let session = await detail();
  assert.equal(session.currentStep.kind, "thinking");
  assert.equal(session.currentStep.startedAtMs, thought.params.startedAtMs);
  const notices = session.turns[0].notices;
  assert.deepEqual(notices.map((n) => n.kind), ["model_rerouted", "warning", "config_warning", "deprecation", "guardian_warning", "warning"]);
  assert.deepEqual([notices[0].fromModel, notices[0].toModel], ["first", "second"]);
  assert.deepEqual(notices.slice(1).map((n) => n.message), ["普通提示", "配置提示\n配置详情", "弃用提示", "审查提示", "普通提示"]);
  send(summary("文件"));
  await until(() => live().stream.thinking === "先检查文件", "second reasoning delta");
  assert.equal((await detail()).currentStep.startedAtMs, thought.params.startedAtMs);
  console.log("PASS summary request, reasoning deltas and adjacent-only notice deduplication");

  const command = start({ type: "commandExecution", id: "cmd", command: "node build.mjs", cwd, commandActions: [], status: "inProgress" });
  const output = (delta) => frame("item/commandExecution/outputDelta", { itemId: "cmd", delta });
  send(done({ ...thought.params.item, summary: ["检查文件后运行构建。"] }), command);
  await until(() => step(turn(), "cmd")?.status === "running", "running command");
  const response = await fetch(base + "/api/stream?sessionId=" + id, { signal: AbortSignal.timeout(15000) });
  reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function projection(predicate) {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end < 0) {
        const next = await reader.read();
        assert(!next.done, "SSE stream closed");
        buffer += next.value;
        continue;
      }
      const packet = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (!packet.includes("event: projection\n")) continue;
      const data = JSON.parse(packet.match(/^data: (.+)$/m)[1]);
      if (predicate(data)) return data;
    }
  }
  const initial = await projection((p) => p.reset);
  assert.equal(initial.patch.currentStep.startedAtMs, command.params.startedAtMs);
  const chunks = Array.from({ length: 80 }, (_, i) => i + " " + "x".repeat(60) + "\n");
  send(...chunks.map(output));
  const pushed = await projection((p) => p.turns.some((t) => step(t, "cmd")?.liveOutput));
  assert.equal(step(pushed.turns[0], "cmd").liveOutput, chunks.join("").slice(-4000));
  await reader.cancel();
  reader = null;
  session = await detail();
  assert.equal(session.currentStep.startedAtMs, command.params.startedAtMs);
  assert.equal(step(session.turns[0], "cmd").status, "running");
  assert.equal(step(session.turns[0], "think").detail, "检查文件后运行构建。");
  assert.equal(events().filter((e) => e.type === "action.output").length, 1);

  const file = start({ type: "fileChange", id: "edit", status: "inProgress", changes: [] });
  const changes = [
    { path: "a.txt", kind: { type: "update" }, diff: "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,2 @@\n-old\n+new\n+more\n" },
    { path: "b.txt", kind: { type: "add" }, diff: "one\ntwo\n" },
    { path: "c.txt", kind: { type: "delete" }, diff: "old" },
  ];
  const stats = [{ path: "a.txt", added: 2, removed: 1 }, { path: "b.txt", added: 2, removed: 0 }, { path: "c.txt", added: 0, removed: 1 }];
  send(output("end"), done({ ...command.params.item, status: "completed", aggregatedOutput: "build OK", exitCode: 0 }),
    file, frame("item/fileChange/patchUpdated", { itemId: "edit", changes }));
  await until(() => step(turn(), "edit")?.changes, "live patch");
  session = await detail();
  assert.deepEqual(step(session.turns[0], "edit").changes, stats);
  assert.equal(session.currentStep.startedAtMs, file.params.startedAtMs);
  assert.equal(step(session.turns[0], "cmd").outputPreview, "build OK");
  assert.equal(step(session.turns[0], "cmd").liveOutput, (chunks.join("") + "end").slice(-4000));
  assert.deepEqual(events().filter((e) => e.type === "action.output").map((e) => e.delta), [chunks.join(""), "end"]);
  console.log("PASS running command SSE, burst coalescing, completion flush, retained output and live patch counts");

  const legacy = start({ type: "fileChange", id: "legacy", status: "inProgress", changes: [] });
  send(done({ ...file.params.item, changes, status: "completed" }), legacy,
    frame("item/fileChange/outputDelta", { itemId: "legacy", delta: "*** Update File: note.txt\n@@\n-before\n" }),
    frame("item/fileChange/outputDelta", { itemId: "legacy", delta: "+after\n" }));
  await until(() => step(turn(), "legacy")?.changes?.[0]?.added === 1, "legacy patch text");
  assert.deepEqual(step((await detail()).turns[0], "legacy").changes, [{ path: "note.txt", added: 1, removed: 1 }]);

  const mcp = start({ type: "mcpToolCall", id: "tool", server: "notes", tool: "save", arguments: {}, status: "inProgress" });
  const progress = (message) => frame("item/mcpToolCall/progress", { itemId: "tool", message });
  send(done({ ...legacy.params.item, status: "completed" }), mcp, progress("准备"), progress("写入中"));
  await until(() => step(turn(), "tool")?.progressMessage === "写入中", "live tool progress");
  session = await detail();
  assert.equal(session.currentStep.startedAtMs, mcp.params.startedAtMs);
  assert.equal(step(session.turns[0], "tool").progressMessage, "写入中");
  assert.equal(step(session.turns[0], "tool").status, "running");
  const first = start({ type: "agentMessage", id: "first", text: "" });
  const text = (itemId, delta) => frame("item/agentMessage/delta", { itemId, delta });
  send(done({ ...mcp.params.item, status: "completed", result: { content: [] } }), first, text("first", "第一段"));
  await until(() => live().stream.text === "第一段", "first message stream");
  assert.equal((await detail()).currentStep.startedAtMs, first.params.startedAtMs);
  send(done({ ...first.params.item, text: "第一段" }));
  await until(() => live().stream.text === "", "cleared message stream");
  const second = start({ type: "agentMessage", id: "message-" + turn().nativeTurnId, text: "" });
  send(second);
  await until(() => live().currentStep?.id === second.params.item.id, "reply start");
  assert.equal((await detail()).currentStep.startedAtMs, second.params.startedAtMs);
  send(text(second.params.item.id, "native "));
  await until(() => live().stream.text === "native ", "second message stream");
  session = await detail();
  assert.equal(session.currentStep.kind, "agentMessage");
  assert.equal(session.currentStep.startedAtMs, second.params.startedAtMs);
  assert.equal(session.turns[0].latestMessage, "第一段");
  assert.equal(session.liveStream.text, "native ");
  send(text(second.params.item.id, "OK"));
  await until(() => live().stream.text === "native OK", "additional reply delta");
  session = await detail();
  assert.equal(session.currentStep.startedAtMs, second.params.startedAtMs);
  assert.equal(session.liveStream.text, "native OK");
  assert(session.turnStartedAtMs < second.params.startedAtMs);
  send();
  await until(() => live().status === "completed", "turn completion");
  const journal = events();
  assert(journal.filter((e) => /^(action\.|turn\.notice|thinking|message)/.test(e.type)).every((e) => e.turnId === job.turnId));
  assert.equal(journal.filter((e) => e.type === "turn.notice").length, 7);
  assert.deepEqual(journal.filter((e) => e.type === "action.progress").map((e) => e.message), ["准备", "写入中"]);
  assert.deepEqual(journal.find((e) => e.type === "action.updated" && e.id === "edit").changes, stats);
  assert.equal(journal.filter((e) => e.type === "message").length, 2);
  store.appendEvent(id, { type: "action.updated", turnId: job.turnId, id: "cmd", output: "" });
  session = await detail();
  assert.equal(step(session.turns[0], "cmd").outputPreview, "build OK");
  assert.equal(step(session.turns[0], "cmd").liveOutput, (chunks.join("") + "end").slice(-4000));
  assert.equal(step(session.turns[0], "tool").progressMessage, "写入中");
  assert.deepEqual(step(session.turns[0], "edit").changes, stats);
  assert.equal(session.liveStream, null);
  console.log("PASS legacy patch updates, MCP progress, distinct reply streams and stable per-step clocks");
} finally {
  await reader?.cancel();
  if (id) await shutdownSessionHost(id);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
