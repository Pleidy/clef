#!/usr/bin/env node
/** D: scratch/project lifecycle, journaled management/undo, attachments and attention. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { installResidentClis } from "./fixtures/resident-environment.mjs";
const root = mkdtempSync(join(os.tmpdir(), "clef-experience-")); os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_UPDATER_DISABLED: "1", CLEF_SESSION_HOST: "", CLEF_SESSION_ID: "", CLEF_TURN_ID: "", CLEF_ROOT_ID: "", AGENT_BRIDGE_ROLE: "", CLEF_READ_ONLY: "0" });
installResidentClis(root, { all: true });
const reserve = createServer(); await new Promise((r) => reserve.listen(0, "127.0.0.1", r)); process.env.AGENT_BRIDGE_PORT = String(reserve.address().port); await new Promise((r) => reserve.close(r));
const store = await import("../core/store.mjs"), runtime = await import("../core/session-runtime.mjs"), commands = await import("../core/session-commands.mjs"), checkpoints = await import("../core/checkpoints.mjs");
store.writeSettings({ providers: { opencode: { enabled: true, modelProfiles: [{ id: "default", alias: "默认", model: "fixture-model", effort: "", permissionMode: "auto", guardrails: { enabled: false, text: "" } }] } } });
const { server, buildSessionsList } = await import("../monitor/server.mjs"); await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), until = async (fn, message) => { const end = Date.now() + 30000; while (Date.now() < end) { if (await fn()) return; await sleep(25); } throw Error(message); };
const base = `http://127.0.0.1:${server.address().port}`, token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = async (path, body) => { const r = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) }); return r.json(); };
let id;
const manage = async (type, extra = {}) => { const r = await commands.submitSessionCommand({ sessionId: id, clientMessageId: crypto.randomUUID(), type, ...extra }, { waitForDispatch: true }); assert(r.ok, r.error); return r; };
try {
  const { AcpTransport } = await import("../core/session-protocols-extra.mjs"), { promptWithAttachments } = await import("../core/text-attachments.mjs");
  for (const embeddedContext of [true, false]) {
    let frame;
    const context = Object.assign(Object.create(AcpTransport.prototype), { capabilities: { imagePrompts: false }, embeddedContext, sequence: 0, pending: new Map(), threadId: "test-thread", write: async (value) => { frame = value; } });
    const attachments = [{ id: "paste", name: "notes.txt", text: "native attachment" }];
    await AcpTransport.prototype.send.call(context, { sessionId: "fixture", prompt: "read", attachmentPrompt: "read", effectivePrompt: promptWithAttachments("read", attachments), attachments });
    assert.equal(frame.params.prompt.some((p) => p.type === "resource"), embeddedContext);
    if (embeddedContext) { assert.equal(frame.params.prompt[1].resource.text, attachments[0].text); assert.equal(frame.params.prompt[0].text, "read"); }
    else assert(frame.params.prompt[0].text.includes("native attachment"));
  }
  console.log("PASS ACP embeddedContext attaches text resources; missing capability transparently inlines text");
  const first = await post("/api/sessions/command", { clientMessageId: crypto.randomUUID(), start: { provider: "opencode", prompt: "WRITE files", noProject: true, asMaster: true } }); assert(first.ok, first.error); id = first.sessionId;
  await until(() => store.readLiveState(id)?.status === "completed", "scratch first turn");
  const cwd = store.getSessionMeta(id).cwd; assert(cwd.startsWith(join(process.env.CLEF_HOME, "scratch") + "/")); assert.equal(buildSessionsList({ source: "bridge" }).sessions.find((s) => s.sessionId === id).project, "无");
  const turn = store.readSessionCommands(id).turns.at(-1); assert(turn.changes?.restorable !== false && turn.changes?.fileCount > 0 || turn.changes?.files?.length > 0, JSON.stringify(turn.changes));
  const undoFiles = await commands.submitSessionCommand({ sessionId: id, type: "undo", targetTurnId: turn.turnId, confirmed: true }, { waitForDispatch: true }); assert(undoFiles.ok, undoFiles.error); assert(!existsSync(join(cwd, "changed.txt")));
  console.log("PASS scratch creation is isolated; no-project display, diff/checkpoint and undo work without Git");
  const autoTitle = store.getSessionMeta(id).title;
  let r = await post("/api/session/rename", { id, title: "自定义标题" }); assert(r.ok, r.error); assert(r.undo);
  store.upsertSessionMeta(id, { title: "late worker title" }); assert.equal(store.getSessionMeta(id).title, "自定义标题");
  await manage("session-undo", { targetId: r.undo.id }); assert.equal(store.getSessionMeta(id).title, autoTitle);
  r = await manage("session-rename", { title: "保留名称" }); await manage("session-rename", { title: "" }); assert.equal(store.getSessionMeta(id).title, autoTitle);
  r = await manage("session-pin", { value: true }); assert(buildSessionsList({ source: "bridge" }).sessions.find((s) => s.sessionId === id).pinned); await manage("session-undo", { targetId: r.undo.id }); assert(!store.getSessionMeta(id).pinned);
  r = await manage("session-archive", { value: true }); assert(!buildSessionsList({ source: "bridge" }).sessions.some((s) => s.sessionId === id)); assert(buildSessionsList({ source: "bridge", statusFilter: "archived" }).sessions.some((s) => s.sessionId === id)); await manage("session-undo", { targetId: r.undo.id });
  console.log("PASS rename persistence/automatic title restoration; pinned/archive filters and all operation undo receipts");
  const moved = join(root, "converted-project"); r = await manage("project-convert", { location: moved, name: "旅程笔记", initGit: true }); assert(r.ok); assert(!existsSync(cwd)); assert(existsSync(join(moved, ".git"))); assert.equal(store.getSessionMeta(id).cwd, moved); assert.equal(checkpoints.readCheckpoint(id, turn.turnId).cwd, moved);
  const second = await commands.submitSessionCommand({ sessionId: id, type: "send", prompt: "Hello after project move", attachments: [{ id: "paste", name: "粘贴文本.txt", text: "附件正文" }] }, { waitForDispatch: true }); assert(second.ok, second.error);
  await until(() => store.readSessionCommands(id).turns.filter((t) => t.completedAtMs).length === 2, "moved second turn");
  const wire = readFileSync(join(process.env.CLEF_FIXTURE_DIR, "resident-wire.jsonl"), "utf8"); assert(wire.includes("附件正文"), "attachment content reaches protocol text prompt");
  assert.equal(store.readSessionCommands(id).turns.at(-1).attachments[0].name, "粘贴文本.txt");
  assert.equal(buildSessionsList({ source: "bridge" }).sessions.find((s) => s.sessionId === id).project, "旅程笔记");
  console.log("PASS convert/move/init Git retains checkpoints and chat context; followup/attachment use new cwd");
  const attention = store.readSessionCommands(id).attention; assert(attention?.turnId); assert.equal(attention.reason, "completed");
  const claims = await Promise.all([manage("notification-claim", { targetId: attention.turnId }), manage("notification-claim", { targetId: attention.turnId })]); assert.equal(claims.filter((c) => c.claimed).length, 1);
  await manage("session-read"); assert(store.getSessionMeta(id).readAtMs >= attention.atMs); assert.equal(store.readSettings().notificationsEnabled, true); store.writeSettings({ notificationsEnabled: false }); assert.equal(store.readSettings().notificationsEnabled, false);
  console.log("PASS attention events and persisted notification claims deduplicate; read marker and default-on setting");
  await until(() => {
    const records = readFileSync(store.eventsPath(id), "utf8").trim().split("\n").map(JSON.parse);
    return records.some(event => event.type === "host.finish_timing" && event.turnId === second.turnId);
  }, "host finished draining the previous turn");
  const queuedId = crypto.randomUUID(); store.appendEvent(id, { type: "command.accepted", clientMessageId: queuedId, commandType: "send", content: { prompt: "queued draft", queued: true } });
  execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(new URL("../monitor/server.mjs", import.meta.url).href)});process.exit(0)`], { env: process.env, stdio: "pipe" });
  assert(store.readSessionCommands(id).queuePaused); assert.equal(store.readQueuedMessages(id)[0].prompt, "queued draft"); await manage("queue-edit", { targetId: queuedId, prompt: "edited queue" }); assert.equal(store.readQueuedMessages(id)[0].prompt, "edited queue"); await manage("queue-remove", { targetId: queuedId });
  console.log("PASS service restart pauses accepted queue; edit/remove preserve journal reconciliation");
  r = await post(`/api/delete?id=${id}`, {}); assert(r.ok, r.error); assert(r.undo); assert(store.getSessionMeta(id)); assert(!buildSessionsList({ source: "bridge" }).sessions.some((s) => s.sessionId === id)); await sleep(100); await manage("session-undo", { targetId: r.undo.id }); assert(!store.getSessionMeta(id).deletedUntil);
  await manage("session-delete"); await until(() => !store.getSessionMeta(id), "soft delete expires"); assert(existsSync(moved));
  const scratchId = crypto.randomUUID(); const { createScratch } = await import("../core/session-management.mjs"); const scratch = createScratch(scratchId, " 你好，世界！/\\:🙂".repeat(20));
  const shortName = scratch.split("/").at(-1).slice(11, -9); assert.equal(Array.from(shortName).length, 24); assert.match(shortName, /^[\p{L}\p{N}]+$/u);
  store.upsertSessionMeta(scratchId, { cwd: scratch, noProject: true, status: "completed" });
  const occupied = join(root, "empty-existing"); mkdirSync(occupied);
  const conflict = await commands.submitSessionCommand({ sessionId: scratchId, clientMessageId: crypto.randomUUID(), type: "project-convert", name: "冲突", location: occupied }, { waitForDispatch: true });
  assert.equal(conflict.ok, false); assert.match(conflict.error, /目标目录已存在/); assert(existsSync(scratch) && existsSync(occupied));
  await manage("project-convert", { sessionId: scratchId, name: "原地项目", inPlace: true, initGit: false });
  const renamed = join(process.env.CLEF_HOME, "scratch", "原地项目");
  assert.equal(store.getSessionMeta(scratchId).cwd, renamed); assert(!existsSync(scratch)); assert.equal(store.getSessionMeta(scratchId).noProject, false); assert(!existsSync(join(renamed, ".git"))); assert(store.deleteBridgeSession(scratchId)); assert(existsSync(renamed));
  console.log("PASS soft delete is reversible within five seconds, expires durably and never deletes scratch/project files");
} finally {
  for (const host of Object.values(runtime.hosts())) { if (store.isPidAlive(host.pid)) runtime.hostControl(host.sessionId, { type: "shutdown" }); }
  server.closeAllConnections(); await new Promise((r) => server.close(r)); const supervisor = store.readJsonSafe(join(runtime.HOSTS_DIR, "supervisor.json"), {}); if (store.isPidAlive(supervisor.pid)) process.kill(supervisor.pid, "SIGTERM");
}
