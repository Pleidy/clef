#!/usr/bin/env node
/** Local HTTP protocol fixtures only. Never connects to a real model service. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-direct-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const { providerFetch } = await import('../core/provider-network.mjs');
let proxyPath = '';
const exitProxy = createServer((req,res) => { proxyPath=req.url; res.end('proxy-ok'); });
await new Promise(resolve => exitProxy.listen(0,'127.0.0.1',resolve));
try {
  const viaProxy = await providerFetch('http://upstream.example/models',{method:'GET'},{mode:'proxy',proxyUrl:`http://127.0.0.1:${exitProxy.address().port}`});
  assert.deepEqual([await viaProxy.text(),proxyPath],['proxy-ok','http://upstream.example/models']);
} finally { exitProxy.closeAllConnections(); await new Promise(resolve=>exitProxy.close(resolve)); }
const key = "TEST_DIRECT_KEY_NOT_A_REAL_SECRET", requests = [];
let aborted = false;
const mock = createServer(async (req, res) => {
  let text = ""; for await (const chunk of req) text += chunk;
  const body = text ? JSON.parse(text) : {}, protocol = req.url.startsWith("/anthropic/") ? "anthropic" : req.url.startsWith("/responses/") ? "openai-responses" : "openai-chat";
  requests.push({ url: req.url, headers: req.headers, body, protocol });
  if (body.model === "empty-reply") { res.setHeader("Content-Type", "application/json"); res.end('{"content":[]}'); return; }
  if (req.url.endsWith("/models")) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ data: [{ id: "fixture-model", supported_reasoning_efforts: ["low", "high"] }] })); return; }
  const messages = body.messages || body.input, prompt = messages?.at(-1)?.content || "";
  if (prompt.startsWith("status-")) { res.writeHead(Number(prompt.slice(7)), { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: key } })); return; }
  if (prompt === "network") { res.destroy(); return; }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const emit = (data) => {
    const bytes = Buffer.from(`event: fixture\r\ndata: ${JSON.stringify(data)}\r\n\r\n`);
    // Split UTF-8 and JSON across arbitrary chunk boundaries.
    res.write(bytes.subarray(0, 7)); res.write(bytes.subarray(7, bytes.length - 3)); res.write(bytes.subarray(bytes.length - 3));
  };
  const delta = (value) => emit(protocol === "anthropic" ? { type: "content_block_delta", delta: { type: "text_delta", text: value } }
    : protocol === "openai-responses" ? { type: "response.output_text.delta", delta: value } : { choices: [{ delta: { content: value } }] });
  if (protocol === "anthropic") emit({ type: "message_start", message: { usage: prompt === "unknown" ? {} : { input_tokens: 16, cache_read_input_tokens: 3, cache_creation_input_tokens: 1 } } });
  delta("你好👋 ");
  if (prompt === "hold") { res.on("close", () => { aborted = true; }); return; }
  if (prompt === "echo-key") { delta(key.slice(0, 12)); delta(key.slice(12)); }
  const timer = setTimeout(() => {
    if (protocol === "anthropic") { emit({ type: "message_delta", usage: prompt === "unknown" ? {} : { output_tokens: 5 } }); emit({ type: "message_stop" }); }
    else if (protocol === "openai-responses") emit({ type: "response.completed", response: { usage: prompt === "unknown" ? {} : { input_tokens: 20, output_tokens: 5, input_tokens_details: { cached_tokens: 3 }, output_tokens_details: { reasoning_tokens: 2 } } } });
    else { emit({ choices: [{ delta: {}, finish_reason: "stop" }], ...(prompt === "unknown" ? {} : { usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25, prompt_tokens_details: { cached_tokens: 3 }, completion_tokens_details: { reasoning_tokens: 2 } } }) }); res.write("data: [DONE]\n\n"); }
    res.end();
  }, 100);
  res.on("close", () => clearTimeout(timer));
});
await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
const mockBase = `http://127.0.0.1:${mock.address().port}`;
const reservation = createServer(); await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port); await new Promise((resolve) => reservation.close(resolve));
const store = await import("../core/store.mjs");
const direct = await import("../core/direct-api.mjs");
const runner = await import("../core/runner.mjs");
const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = async (path, body) => {
  const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
};
const until = async (test) => { for (let n = 0; n < 500; n++) { if (test()) return; await new Promise((resolve) => setTimeout(resolve, 10)); } throw new Error("Fixture timeout"); };
const complete = (id) => until(() => ["completed", "interrupted", "failed"].includes(store.readLiveState(id)?.status));
const protocols = ["anthropic", "openai-responses", "openai-chat"];
let profiles = protocols.map((protocol, i) => ({ id: `direct-${i}`, name: `Fixture ${protocol}`, runMode: "direct", protocol,
  defaultDriver: "", baseUrl: `${mockBase}/${["anthropic", "responses", "chat"][i]}`, apiKey: key, models: ["fixture-model"], standard: { model: "fixture-model", effort: "low" } }));
store.writeSettings({ customProviders: profiles });
const client = mcpClient({ CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", AGENT_BRIDGE_MASTER_SESSION: "" });
try {
  for (const profile of profiles) {
    const result = await post("/api/start", { provider: "direct", customProviderId: profile.id, prompt: "hello", model: "fixture-model", effort: "low" });
    assert.equal(result.status, 200, JSON.stringify(result.data)); const id = result.data.sessionId;
    await until(() => Boolean(store.readLiveState(id)?.stream?.text));
    const detail = await (await fetch(`${base}/api/session?id=${id}`)).json();
    assert.equal(detail.session.runMode, "direct"); assert.match(detail.session.liveStream?.text || detail.session.turns.at(-1)?.finalMessage || "", /你好/);
    await complete(id); assert.equal(store.readLiveState(id).status, "completed");
    const invocation = requests.filter((r) => !r.url.endsWith("/models")).at(-1);
    assert.equal(invocation.protocol, profile.protocol); assert.equal(invocation.body.model, "fixture-model");
    assert.equal(invocation.body.stream, true); assert(!invocation.body.tools && !invocation.body.tool_choice);
    assert.deepEqual(invocation.body.messages || invocation.body.input, [{ role: "user", content: "hello" }]);
    if (profile.protocol === "anthropic") { assert.equal(invocation.headers["x-api-key"], key); assert.equal(invocation.body.max_tokens, 4096); assert.equal(invocation.body.output_config.effort, "low"); }
    else { assert.equal(invocation.headers.authorization, `Bearer ${key}`); assert.equal(profile.protocol === "openai-chat" ? invocation.body.reasoning_effort : invocation.body.reasoning.effort, "low"); }
    const meta = store.getSessionMeta(id);
    assert.equal(meta.nativeSessionId, null); assert(meta.noProject && meta.cwd.startsWith(join(process.env.CLEF_HOME, "scratch") + "/")); assert.equal(meta.permissionMode, "chat"); assert(!meta.dispatchAllowed);
    assert.equal(meta.usage.total, 25); assert.equal(meta.usage.input, 20); assert.equal(meta.usage.output, 5); assert.equal(meta.usage.cacheRead, 3);
    assert.equal(meta.usage.reasoning, profile.protocol === "anthropic" ? null : 2);
    assert.equal(statSync(direct.directHistoryPath(id)).mode & 0o777, 0o600);
    const continuation = await post("/api/reply", { id, prompt: "next" }); assert.equal(continuation.status, 200); await complete(id);
    const history = requests.at(-1).body.messages || requests.at(-1).body.input;
    assert.equal(history.length, 3); assert.equal(history[1].role, "assistant"); assert.equal(history[2].content, "next");
    assert.equal(store.getSessionMeta(id).usage.total, 50);
    // Settings mode changes must not convert a persisted direct conversation.
    store.writeSettings({ customProviders: profiles.map((p) => p.id === profile.id ? { ...p, runMode: "cli", standard: { model: "fixture-model", effort: "" } } : p) });
    assert.equal((await post("/api/reply", { id, prompt: "same mode" })).status, 200); await complete(id);
    assert.equal(store.getSessionMeta(id).runMode, "direct"); assert.equal(requests.at(-1).protocol, profile.protocol);
    store.writeSettings({ customProviders: profiles });
  }
  console.log("PASS direct protocols: real HTTP routes, all three request bodies/auth/SSE, Unicode/chunking, live output, history, persistence, unknown token fields, totals and immutable session mode");

  const profile = profiles[2];
  const start = async (prompt) => { const r = await post("/api/start", { customProviderId: profile.id, prompt, model: "fixture-model" }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.sessionId; };
  const held = await start("hold"); await until(() => Boolean(store.readLiveState(held)?.stream));
  assert(!store.readLiveState(held).pid); assert(store.canQueueSession(store.getSessionMeta(held)));
  assert.equal((await post(`/api/interrupt?id=${held}`, {})).status, 200); await complete(held); await until(() => aborted);
  assert.equal(store.readLiveState(held).status, "interrupted");
  assert.equal((await post("/api/reply", { id: held, prompt: "after stop" })).status, 200); await complete(held);
  assert.equal(requests.at(-1).body.messages[1].role, "assistant");
  for (const status of [401, 429, 503]) {
    const id = await start(`status-${status}`); await complete(id);
    assert.equal(store.readLiveState(id).status, "failed"); assert.match(store.getSessionMeta(id).error, new RegExp(`HTTP ${status}`)); assert(!store.getSessionMeta(id).error.includes(key));
  }
  const network = await start("network"); await complete(network); assert.match(store.getSessionMeta(network).error, /网络/);
  const unknown = await start("unknown"); await complete(unknown); assert.equal(store.getSessionMeta(unknown).usage.total, null); assert.equal(store.getSessionMeta(unknown).usage.input, null);
  const echoed = await start("echo-key"); await complete(echoed); assert.match(store.getSessionMeta(echoed).lastFinalMessage, /REDACTED/);
  assert.equal((await runner.startWorkerSession({ customProviderId: profile.id, prompt: "write files" })).ok, false);
  const rejected = await client.call("agent_start", { custom_provider_id: profile.id, prompt: "write files" }); assert(rejected.isError); assert.match(toolText(rejected), /直接 API.*不能/);
  console.log("PASS direct lifecycle: AbortController stop, partial-text continuation, 401/429/5xx/network errors, absent usage stays unknown, and MCP dispatch rejection");

  const beforeModels = requests.length;
  await (await fetch(`${base}/api/models?customProviderId=${profile.id}`)).json();
  await new Promise((resolve) => setTimeout(resolve, 100)); assert.equal(requests.length, beforeModels, "opening a form does not request a model service");
  const models = await post("/api/provider/models", { provider: profile }); assert.equal(models.status, 200); assert.deepEqual(models.data.models[0].efforts, ["low", "high"]);
  const test = await post("/api/provider/test", { provider: profiles[0] }); assert.equal(test.status, 200, JSON.stringify(test.data)); assert.equal(requests.at(-1).body.max_tokens, 32);
  const cli = await post("/api/provider/test", { provider: { ...profiles[1], runMode: "cli", defaultDriver: "codex", standard: { model: "fixture-model", effort: "" } } });
  assert.equal(cli.status, 200, JSON.stringify(cli.data)); assert.match(cli.data.message, /CLI 请求成功/);
  const invocations = readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert(invocations.at(-1).prompt.includes("只回复 OK")); assert(invocations.at(-1).args.some((arg) => arg === 'sandbox_mode="read-only"'));
  for (const credentialType of ["bearer", "api-key"]) {
    for (const suffix of ["", "/v1", "/v1/models/", "/v1/messages"]) {
      const provider = { ...profiles[0], credentialType, baseUrl: mockBase + "/anthropic" + suffix, models: ["manual-only"] };
      const directory = await post("/api/provider/models", { provider });
      assert.deepEqual(directory.data.models.map(m => m.id), ["fixture-model"]);
      assert.equal(requests.at(-1).url, "/anthropic/v1/models");
      const headers = requests.at(-1).headers;
      const probe = await post("/api/provider/test", { provider });
      assert.equal(probe.data.ok, true); assert.equal(probe.data.model, "fixture-model");
      assert.equal(requests.at(-1).url, "/anthropic/v1/messages");
      for (const h of [headers, requests.at(-1).headers]) {
        assert.equal(h.authorization, credentialType === "bearer" ? "Bearer " + key : undefined);
        assert.equal(h["x-api-key"], credentialType === "api-key" ? key : undefined);
      }
    }
  }
  const empty = await post("/api/provider/test", { provider: { ...profiles[0], modelProfiles: [{ id: "default", alias: "默认", model: "empty-reply" }] } });
  assert.equal(empty.data.ok, false); assert.match(empty.data.error, /空回复/);
  for (const directory of [store.EVENTS_DIR, store.LIVE_DIR, store.LOGS_DIR, store.DIRECT_DIR]) {
    for (const file of readdirSync(directory).filter((name) => !name.endsWith(".lock"))) assert(!readFileSync(join(directory, file), "utf8").includes(key), `${directory}/${file}: API key leaked`);
  }
  assert(!readFileSync(store.SESSIONS_FILE, "utf8").includes(key));
  const list = await (await fetch(`${base}/api/sessions?source=bridge`)).json(); assert(list.sessions.some((session) => session.runMode === "direct")); assert(!JSON.stringify(list).includes(key));
  console.log("PASS direct provider flow: explicit-only model/connection requests; CLI test uses actual adapter and read-only fake CLI; no key in events/logs/live/history/session metadata or HTTP payloads");
} finally {
  client.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
  mock.closeAllConnections(); await new Promise((resolve) => mock.close(resolve));
}
