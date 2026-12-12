#!/usr/bin/env node
/** Simulated MCP client and clock exercise the real JSON-RPC server handlers. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

const home = mkdtempSync(join(tmpdir(), "clef-mcp-progress-"));
Object.assign(process.env, { HOME: home, CLEF_HOME: join(home, ".clef"), CODEX_HOME: join(home, ".codex"), CLEF_CODEX_HOME: join(home, "codex-home"), BRIDGE_CODEX_HOME: join(home, "codex-home") });
const { getDescriptor, PROVIDER_IDS } = await import("../adapters/index.mjs");
const { recordWaitDeliveries, waitProgressMessage } = await import("../core/wait.mjs");
const { workerSilenceNotice } = await import("../core/store-base.mjs");
const source = readFileSync(new URL("../mcp/server.mjs", import.meta.url), "utf8").replace(/^#!.*\n/, "").replace(/^import [\s\S]*?;\n/gm, "");
const output = [], intervals = new Map(), waits = [];
let lineHandler, clockId = 0;
const context = vm.createContext({
  loginShellEnv: async () => ({}),
  process: { env: { AGENT_BRIDGE_CALLER: "codex" }, stdin: {}, stdout: { write: (line) => output.push(JSON.parse(line)) } },
  getDescriptor, PROVIDER_IDS, readSettings: () => ({ providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: true }])) }),
  createInterface: () => ({ on: (_event, fn) => { lineHandler = fn; } }),
  getSessionMeta: () => null, findSessionByNativeId: () => null,
  appendLog: () => {},
  recordWaitDeliveries, waitProgressMessage,
  waitForTargets: (options) => new Promise((resolve, reject) => waits.push({ options, resolve, reject })),
  setInterval: (fn, delay) => { const timer = { id: ++clockId, unref() {} }; intervals.set(timer, { fn, delay }); return timer; },
  clearInterval: (timer) => intervals.delete(timer),
});
vm.runInContext(source, context, { filename: "mcp/server.mjs" });
const request = (id, token, args = { session_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", timeout_sec: 120 }) => lineHandler(JSON.stringify({
  jsonrpc: "2.0", id, method: "tools/call", params: { name: "agent_wait", arguments: args, ...(token !== undefined ? { _meta: { progressToken: token } } : {}) },
}));
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const tick = () => { for (const timer of [...intervals.values()]) { assert.equal(timer.delay, 30000); timer.fn(); } };
const notifications = () => output.filter((message) => message.method === "notifications/progress");

request(1, undefined);
assert.equal(intervals.size, 0); tick(); assert.equal(notifications().length, 0);
waits.shift().resolve({ ok: true, text: "done without progress" }); await flush();
assert.equal(output.at(-1).id, 1);

request(2, "client-progress");
assert.equal(intervals.size, 1); tick(); tick();
assert.deepEqual(notifications().map((message) => message.params), [
  { progressToken: "client-progress", progress: 30, message: "正在等待子会话完成" },
  { progressToken: "client-progress", progress: 60, message: "正在等待子会话完成" },
]);
assert(notifications().every((message) => message.jsonrpc === "2.0" && !Object.hasOwn(message, "id")));
waits.shift().resolve({ ok: true, text: "completed" }); await flush();
assert.equal(output.at(-1).id, 2); assert.equal(intervals.size, 0);
const afterCompletion = output.length; tick(); assert.equal(output.length, afterCompletion);

request(3, 0); tick();
assert.equal(notifications().at(-1).params.progressToken, 0);
waits.shift().reject(new Error("fixture wait failed")); await flush();
assert.equal(output.at(-1).id, 3); assert.equal(output.at(-1).error.code, -32603);
assert.equal(intervals.size, 0);
context.waitProgressMessage = () => `正在等待子会话完成 · ${workerSilenceNotice({ status: "running", updatedAtMs: Date.now() - 12 * 60_000 })}`;
request(7, "stalled"); tick();
assert(notifications().at(-1).params.message.includes("已 12 分钟无输出"));
waits.shift().resolve({ ok: true, text: "still running" }); await flush();
assert.equal(intervals.size, 0);

request(4, ""); request(5, "other", { batch_id: "batch-fixture" });
assert.equal(intervals.size, 2); tick();
assert.deepEqual(notifications().slice(-2).map((message) => message.params.progressToken), ["", "other"]);
waits.shift().resolve({ ok: true, text: "first done" }); await flush();
assert.equal(intervals.size, 1); tick();
assert.equal(notifications().at(-1).params.progressToken, "other");
assert.equal(notifications().at(-1).params.progress, 60);
waits.shift().resolve({ ok: false, text: "batch timeout" }); await flush();
assert.equal(intervals.size, 0); assert.equal(output.at(-1).result.isError, true);
request(6, "invalid-target", {}); await flush();
assert.equal(intervals.size, 0);
console.log("PASS MCP progress: params._meta tokens; 30s heartbeat; no-token silence; monotonic values; request isolation; completion/error/timeout cleanup");
