#!/usr/bin/env node
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { installResidentClis } from "./fixtures/resident-environment.mjs";

const home = process.env.HOME;
assert.equal(process.env.CLEF_SMOKE_ISOLATED_HOME, "1", "run through tests/run-regressions.mjs");
installResidentClis(home, { all: true });
const port = Number(process.env.AGENT_BRIDGE_PORT), base = `http://127.0.0.1:${port}`;
assert.notEqual(port, 43917);
const store = await import("../core/store.mjs");
const runtime = await import("../core/session-runtime.mjs");
const { normalizeAttachments, MAX_ATTACHMENT_BYTES } = await import("../core/attachments.mjs");
const { NativeTransport } = await import("../core/session-protocols.mjs");
const { AcpTransport, RpcTransport } = await import("../core/session-protocols-extra.mjs");
const { requestDirect } = await import("../core/direct-api.mjs");
const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
const token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const json = { "X-Bridge-Token": token, "Content-Type": "application/json" };
const png = readFileSync(new URL("../monitor/favicon.png", import.meta.url));
const stateRoot = join(realpathSync(home), ".clef/state/attachments");
const cwd = join(realpathSync(home), "project");
mkdirSync(cwd);
const sessionId = randomUUID(), scratchId = randomUUID();
const send = async (payload) => {
  const res = await fetch(base + "/api/sessions/command", { method: "POST", headers: json, body: JSON.stringify({ clientMessageId: randomUUID(), ...payload }) });
  return res.json();
};
function upload(params, body, headers = {}) {
  return fetch(base + "/api/attachments?" + new URLSearchParams(params), { method: "POST", duplex: "half", headers: { "X-Bridge-Token": token, ...headers }, body });
}
const until = async (fn, label) => {
  for (let i = 0; i < 400; i++) {
    const value = fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 35));
  }
  throw Error(label + " timed out");
};
const complete = (id, last = "") => until(() => {
  const live = store.readLiveState(id);
  return live?.status === "completed" && live.turnId !== last && live;
}, "turn completion");
function folderBody(entries, ...data) {
  const manifest = Buffer.from(JSON.stringify(entries)), length = Buffer.alloc(4);
  length.writeUInt32BE(manifest.length);
  return Buffer.concat([length, manifest, ...data]);
}

try {
  assert.equal((await upload({ name: "foreign.png" }, png, { Origin: "https://invalid.example" })).status, 403);
  const rejectedHost = await new Promise((resolve, reject) => {
    const req = request(base + "/api/attachments?name=foreign.png", { method: "POST", headers: { Host: "invalid.example", "X-Bridge-Token": token } }, (res) => {
      res.resume(); resolve(res.statusCode);
    });
    req.on("error", reject).end();
  });
  assert.equal(rejectedHost, 403);
  const stage = await upload({ name: "截图.png", mimeType: "image/png" }, png, { Origin: base });
  assert.equal(stage.status, 201);
  const image = await stage.json(), stagedPath = image.path;
  assert.equal(image.kind, "image");
  assert.equal(stagedPath, join(stateRoot, ".pending", `${image.id}-截图.png`));
  assert.equal(statSync(stagedPath).mode & 0o777, 0o600);
  const scratchFile = await (await upload({ name: "草稿.pdf", mimeType: "application/pdf" }, Buffer.from("%PDF-1.7"))).json();
  const scratch = await send({ sessionId: scratchId, start: { provider: "codex", noProject: true, prompt: "", asMaster: true, attachments: [scratchFile] } });
  assert(scratch.ok, scratch.error);
  await complete(scratchId);
  const scratchAttachment = store.readSessionCommands(scratchId).turns.at(-1).attachments[0];
  assert.equal(scratchAttachment.path, join(stateRoot, scratchId, `${scratchAttachment.id}-草稿.pdf`));
  assert(!existsSync(scratchFile.path));
  assert(!existsSync(join(store.getSessionMeta(scratchId).cwd, ".clef", "attachments")));

  const first = await send({ sessionId, start: { provider: "codex", cwd, prompt: "看截图", asMaster: true, attachments: [image] } });
  assert(first.ok, first.error);
  const live = await complete(sessionId);
  const saved = store.readSessionCommands(sessionId).turns.at(-1).attachments[0];
  const projectRoot = join(cwd, ".clef", "attachments", sessionId);
  assert.equal(saved.path, join(projectRoot, `${image.id}-截图.png`));
  assert(!existsSync(stagedPath));
  assert.equal(readFileSync(join(cwd, ".clef", ".gitignore"), "utf8").trim(), "*");
  const preview = await fetch(base + "/api/attachments?" + new URLSearchParams({ sessionId, path: saved.path, mimeType: saved.mimeType }));
  assert.equal(preview.status, 200);
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), png);
  const wire = readFileSync(join(process.env.CLEF_FIXTURE_DIR, "resident-wire.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const startFrame = wire.find((item) => item.sessionId === sessionId && item.frame?.method === "turn/start").frame;
  assert.deepEqual(startFrame.params.input.at(-1), { type: "localImage", path: saved.path });
  assert(!startFrame.params.input[0].text.includes("附件："));
  const detail = await (await fetch(base + "/api/session?id=" + sessionId)).json();
  assert.equal(detail.session.capabilities.imagePrompts, true);

  const bytes = folderBody([{ name: "空文件夹", directory: true }, { name: "子目录/资料.txt", size: 6 }], Buffer.from("内容"));
  async function* folderStream() { for (let i = 0; i < bytes.length; i += 7) yield bytes.subarray(i, i + 7); }
  const folderResponse = await upload({ sessionId, name: "资料", mimeType: "application/x-clef-folder" }, folderStream());
  assert.equal(folderResponse.status, 201);
  const folder = await folderResponse.json();
  assert.deepEqual([folder.kind, folder.size, folder.fileCount], ["file", 6, 1]);
  assert.equal(readFileSync(join(folder.path, "子目录/资料.txt"), "utf8"), "内容");
  assert.equal(statSync(join(folder.path, "子目录/资料.txt")).mode & 0o777, 0o600);
  assert(statSync(join(folder.path, "空文件夹")).isDirectory());
  const grantId = randomUUID(), grantRoot = join(stateRoot, ".desktop"), nativeFile = join(home, "desktop.png");
  mkdirSync(grantRoot);
  writeFileSync(nativeFile, png);
  writeFileSync(join(grantRoot, grantId), JSON.stringify({ name: "desktop.png", mimeType: "image/png", path: nativeFile }));
  const fallback = await (await upload({ sessionId, desktop: grantId }, null)).json();
  assert.equal(fallback.kind, "image");
  assert.deepEqual(readFileSync(fallback.path), png);
  assert(!existsSync(join(grantRoot, grantId)));
  assert.throws(() => normalizeAttachments([saved], { session: store.getSessionMeta(scratchId) }), /附件路径/);
  const invalid = { ...saved, id: randomUUID(), name: "外部.png" };
  invalid.path = join(projectRoot, `${invalid.id}-${invalid.name}`);
  symlinkSync(scratchAttachment.path, invalid.path);
  assert.throws(() => normalizeAttachments([invalid], { session: store.getSessionMeta(sessionId) }), /附件路径/);
  assert.throws(() => normalizeAttachments(Array.from({ length: 21 }, () => ({ name: "小文本", text: "内容" }))), /20 个/);
  assert.equal((await upload({ sessionId, name: "大资料", mimeType: "application/x-clef-folder" }, folderBody([{ name: "big", size: MAX_ATTACHMENT_BYTES }, { name: "other", size: 1 }]))).status, 413);
  const big = join(home, "stream.bin");
  writeFileSync(big, "");
  truncateSync(big, MAX_ATTACHMENT_BYTES + 1);
  assert.equal((await upload({ sessionId, name: "大文件.bin" }, createReadStream(big))).status, 413);
  assert(!existsSync(join(projectRoot, "大文件.bin")));
  console.log("PASS streaming upload, staging and relocation, both storage roots, permission, scope and limits");

  const retry = await send({ sessionId, type: "send", retryTurnId: live.turnId });
  assert(retry.ok, retry.error);
  const again = await complete(sessionId, live.turnId);
  assert.equal(store.readSessionCommands(sessionId).turns.at(-1).attachments[0].path, saved.path);
  assert((await send({ sessionId, prompt: "HOLD" })).ok);
  const busy = await until(() => {
    const state = store.readLiveState(sessionId);
    return state?.status === "running" && state.turnId !== again.turnId && state;
  }, "running Codex fixture");
  const queued = await send({ sessionId, queue: true, attachments: [folder] });
  assert(queued.ok, queued.error);
  assert.equal(store.readQueuedMessages(sessionId)[0].attachments[0].path, folder.path);
  const edit = await send({ sessionId, type: "queue-edit", targetId: queued.clientMessageId, prompt: "看资料" });
  assert(edit.ok, edit.error);
  await until(() => store.readQueuedMessages(sessionId)[0]?.prompt === "看资料", "queue edit");
  assert((await send({ sessionId, type: "queue-send-now", targetId: queued.clientMessageId })).ok);
  await complete(sessionId, busy.turnId);
  const lastTurn = store.readSessionCommands(sessionId).turns.at(-1);
  assert.equal(lastTurn.userMessage, "看资料");
  assert.equal(lastTurn.attachments[0].path, folder.path);
  console.log("PASS Codex localImage, retry and delivery of an edited queued attachment");

  const job = { sessionId, attachmentPrompt: "读附件", prompt: "读附件", attachments: [saved, folder, { id: "paste", name: "粘贴文本.txt", text: "正文" }] };
  let frame;
  const claude = Object.assign(Object.create(NativeTransport.prototype), { provider: "claude", threadId: "test", pendingUsers: new Set(), write: async (value) => { frame = value; } });
  await claude.send(job);
  assert.equal(frame.message.content[1].source.data, png.toString("base64"));
  assert(frame.message.content[0].text.endsWith(`附件：${folder.path}`));
  const acp = Object.assign(Object.create(AcpTransport.prototype), { capabilities: { imagePrompts: true }, embeddedContext: true, pending: new Map(), sequence: 0, threadId: "test", write: async (value) => { frame = value; } });
  await acp.send(job);
  assert.deepEqual(frame.params.prompt.map((item) => item.type), ["text", "image", "resource"]);
  acp.capabilities.imagePrompts = false;
  await acp.send(job);
  assert.deepEqual(frame.params.prompt.map((item) => item.type), ["text", "resource"]);
  assert(frame.params.prompt[0].text.includes(`附件：${saved.path}`));
  const pi = Object.assign(Object.create(RpcTransport.prototype), { capabilities: { imagePrompts: true }, request: async (method, params) => { frame = { method, params }; } });
  await pi.send(job, { inject: true });
  assert.deepEqual([frame.method, frame.params.images[0].data], ["steer", png.toString("base64")]);
  console.log("PASS Claude, ACP native/path and pi RPC wire formats");

  let body;
  const api = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    body = JSON.parse(raw);
    res.setHeader("content-type", "application/json");
    res.end("{}");
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  try {
    for (const [protocol, expected] of [["anthropic", "image"], ["openai-chat", "image_url"], ["openai-responses", "input_image"]]) {
      await requestDirect({ protocol, baseUrl: `http://127.0.0.1:${api.address().port}`, apiKey: "local-test" }, [{ role: "user", content: "读图", images: [saved] }], { model: "fixture" });
      const content = (body.messages || body.input)[0].content;
      assert.equal(content[1].type, expected);
    }
  } finally { api.closeAllConnections(); await new Promise((resolve) => api.close(resolve)); }
  for (const id of [sessionId, scratchId]) {
    assert(await runtime.shutdownSessionHost(id));
    assert(store.deleteBridgeSession(id));
  }
  assert(!existsSync(projectRoot));
  assert(!existsSync(join(stateRoot, scratchId)));
  console.log("PASS direct API formats and session attachment cleanup");
} finally {
  await runtime.shutdownSessionHost(sessionId);
  await runtime.shutdownSessionHost(scratchId);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
