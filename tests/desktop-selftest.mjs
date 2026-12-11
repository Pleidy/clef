#!/usr/bin/env node
/** Fixtures write only under a fresh temporary directory; real homes are read-only. */
import { installFakeClis } from "./fixtures/environment.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";
import { createNativeSessions, nativeSessions } from "../core/native-sessions.mjs";
import { createIntegrations, getIntegrations, probeIntegrationVersions, updatePluginDirs } from "../core/integrations.mjs";
import { quoteShell } from "../core/shell.mjs";
import { takeoverCommand as codexTakeover, findCodexRolloutPaths, parseStreamLine as parseCodexStream } from "../adapters/codex.mjs";
import { takeoverCommand as claudeTakeover, parseStreamLine as parseClaudeStream } from "../adapters/claude.mjs";
import { takeoverCommand as agyTakeover, parseStreamLine as parseAgyStream } from "../adapters/antigravity.mjs";
import { resolvePermissionMode } from "../core/permissions.mjs";
import { getDescriptor } from "../adapters/index.mjs";
import { addUsage, normalizeUsage } from "../core/usage.mjs";
import { trackTurnOutput } from "../core/turn-output.mjs";

// Module constants must see the fixture home before they are imported. Keep the
// real OS home available for the explicit read-only native-session assertions.
if (!process.env.CLEF_DESKTOP_TEST_BOOTSTRAPPED) {
  const fixtureState = mkdtempSync(join(tmpdir(), "clef-desktop-state-"));
  installFakeClis(fixtureState);
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, CLEF_HOME: join(fixtureState, ".clef"), CLEF_CODEX_HOME: join(fixtureState, "codex-home"), BRIDGE_CODEX_HOME: join(fixtureState, "codex-home"), CLEF_DESKTOP_TEST_BOOTSTRAPPED: "1" }, stdio: "inherit",
  });
  process.exit(result.status ?? 1);
}

const root = mkdtempSync(join(tmpdir(), "agent-bridge-desktop-test-"));
const home = join(root, "fixture-home");
const bridgeRoot = join(root, "bridge");
const cwd = join(root, "cwd '$(touch INJECTED) `touch INJECTED2`");
const put = (path, text) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };
const json = (path, value) => put(path, JSON.stringify(value));
const jsonl = (records) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";
mkdirSync(cwd, { recursive: true });
const hidden = new Set();
const codexId = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const claudeId = (n) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, "0")}`;
const dbPath = join(home, ".codex/state_5.sqlite");
mkdirSync(join(home, ".codex/sessions"), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, archived INTEGER, title TEXT, cwd TEXT, model TEXT, reasoning_effort TEXT, tokens_used INTEGER)");
const insert = db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
for (let i = 0; i < 45; i++) {
  insert.run(codexId(i), join(home, `.codex/sessions/rollout-001-${codexId(i)}.jsonl`), 100, 1000 - i, ["cli", "vscode", "exec"][i % 3], 0, `Codex ${i}`, cwd, "fixture-model", "high", 12_345 + i);
  if (i < 5) hidden.add(codexId(i));
}
for (const [i, source, archived] of [[91, "guardian", 0], [92, "mcp", 0], [93, "thread_spawn", 0], [94, "cli", 1]]) insert.run(codexId(i), "", 100, 3000, source, archived, "NOISE", cwd, "", "", 0);
db.close();
const id = codexId(5);
const segment1 = join(home, `.codex/sessions/rollout-001-${id}.jsonl`);
const segment2 = join(home, `.codex/sessions/rollout-002-paginated-${id}.jsonl`);
put(segment1, jsonl([
  { type: "event_msg", timestamp: "2026-12-01T00:00:00Z", payload: { type: "task_started", turn_id: "turn1" } },
  { type: "event_msg", payload: { type: "item_completed", turn_id: "turn1", item: { type: "UserMessage", content: [{ type: "text", text: "fixture prompt" }] } } },
  { type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 5000, cached_input_tokens: 4000, output_tokens: 500, total_tokens: 5500 } } } },
]));
put(segment2, jsonl([
  { type: "event_msg", payload: { type: "item_completed", turn_id: "turn1", item: { type: "AgentMessage", id: "answer1", text: "paginated answer", phase: "final_answer" } } },
  { type: "event_msg", timestamp: "2026-12-01T00:00:02Z", payload: { type: "task_complete", turn_id: "turn1" } },
  { type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 2000, cached_input_tokens: 1800, cache_write_input_tokens: 10, output_tokens: 200, reasoning_output_tokens: 75, total_tokens: 2200 }, last_token_usage: { total_tokens: 999_999 }, model_context_window: 999_999 } } },
  { type: "event_msg", payload: { type: "token_count", info: null } },
]));
put(segment2 + ".zst", "must never be read");
assert.equal(findCodexRolloutPaths(id, segment1).length, 2);

const projects = join(home, ".claude/projects/-");
const now = Date.now();
for (let i = 0; i < 38; i++) {
  const file = join(projects, `${claudeId(i)}.jsonl`);
  put(file, jsonl([{ type: "user", uuid: `u${i}`, cwd, message: { content: `prompt ${i}` } }]));
  utimesSync(file, new Date(now - i * 1000), new Date(now - i * 1000));
  if (i < 5) hidden.add(claudeId(i));
}
const claudeFile = join(projects, `${claudeId(5)}.jsonl`);
const imageData = Buffer.alloc(240_000, 7).toString("base64");
const records = [
  { type: "custom-title", customTitle: "old title" },
  { type: "user", uuid: "user-image-uuid", cwd, timestamp: "2026-12-01T00:00:00Z", message: { content: [{ type: "text", text: "real prompt" }, { type: "image", source: { type: "base64", media_type: "image/png", data: imageData } }, { type: "image", source: { type: "base64", media_type: "image/svg+xml", data: Buffer.from("<svg/>").toString("base64") } }] } },
  ...["api-request-blob", "data-flow-records", "attachment", "queue-operation", "file-history-snapshot"].map((type) => ({ type, uuid: type, message: { content: "NOISE-MARKER" } })),
  { type: "user", uuid: "meta", isMeta: true, message: { content: "NOISE-MARKER" } },
  { type: "user", uuid: "compact", isCompactSummary: true, message: { content: "NOISE-MARKER" } },
  { type: "user", uuid: "task", message: { content: "<task-notification>NOISE-MARKER</task-notification>" } },
  { type: "assistant", uuid: "a0", message: { id: "shared-assistant", usage: { input_tokens: 100, output_tokens: 0 }, content: [{ type: "thinking", thinking: "", signature: "signature only" }] } },
  { type: "assistant", uuid: "a1", message: { id: "shared-assistant", usage: { input_tokens: 100, cache_read_input_tokens: 700, cache_creation_input_tokens: 200, output_tokens: 10 }, content: [{ type: "text", text: "first part" }, { type: "tool_use", id: "bash1", name: "Bash", input: { command: "pwd" } }] } },
  { type: "user", uuid: "tool-result", message: { content: [{ type: "tool_result", tool_use_id: "bash1", content: [{ type: "text", text: "tool output" }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "aGVsbG8=" } }] }] } },
  { type: "assistant", uuid: "a2", timestamp: "2026-12-01T00:00:02Z", message: { id: "shared-assistant", usage: { input_tokens: 100, cache_read_input_tokens: 700, cache_creation_input_tokens: 200, output_tokens: 40, output_tokens_details: { thinking_tokens: 10 }, iterations: [{ input_tokens: 1e9 }] }, content: [{ type: "text", text: "second part" }] } },
  { type: "last-prompt", lastPrompt: "tail prompt", requestedModel: "fixture-claude", cwd },
  { type: "custom-title", customTitle: "last title wins" },
];
put(claudeFile, jsonl(records));
utimesSync(claudeFile, new Date(now + 1000), new Date(now + 1000));
// Only scan */*.jsonl, never recursive subagents or compressed files.
put(join(projects, `subagents/${claudeId(99)}.jsonl`), jsonl([{ type: "user", message: { content: "NOISE" } }]));

const fixtureNative = createNativeSessions({ home, hiddenReader: () => hidden });
let list = fixtureNative.list();
assert.equal(list.sessions.filter((s) => s.provider === "codex").length, 30);
assert.equal(list.sessions.filter((s) => s.provider === "claude").length, 30);
assert.deepEqual(list.counts, { codex: 40, claude: 33 });
assert(list.sessions.every((s) => !hidden.has(s.sessionId) && s.status === "completed" && s.readonlyNative && s.source === "native"));
assert.equal(fixtureNative.diagnostics.detailBytesRead, 0);
const summaryBytes = fixtureNative.diagnostics.summaryBytesRead;
fixtureNative.list();
assert.equal(fixtureNative.diagnostics.summaryBytesRead, summaryBytes);
assert.equal(fixtureNative.diagnostics.codexQueries, 1);
assert(summaryBytes <= 30 * 80 * 1024);
assert.equal(list.sessions.find((s) => s.sessionId === claudeId(5)).title, "last title wins");
assert.deepEqual(list.sessions.find((s) => s.sessionId === id).usage, { total: 12_350, estimatedOnly: true });
const codexDetail = await fixtureNative.detail(id);
assert.equal(codexDetail.turns.length, 1);
assert.equal(codexDetail.turns[0].userMessage, "fixture prompt");
assert.equal(codexDetail.turns[0].finalMessage, "paginated answer");
assert(!codexDetail.takeoverCommand.includes("CODEX_HOME"));
assert.deepEqual(codexDetail.usage, { input: 2000, cacheRead: 1800, cacheWrite: 10, output: 200, reasoning: 75, total: 2200 });
assert.deepEqual((await fixtureNative.detail(codexId(6))).usage, { total: 12_351, estimatedOnly: true });
assert.deepEqual((await fixtureNative.detail(id)).usage, codexDetail.usage);
appendFileSync(segment2, jsonl([{ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 3000, cached_input_tokens: 2800, output_tokens: 300 } } } }]));
assert.equal((await fixtureNative.detail(id)).usage.total, 3300);
const claudeDetail = await fixtureNative.detail(claudeId(5));
assert.equal(claudeDetail.totalTurns, 1);
assert.equal(claudeDetail.title, "last title wins");
assert.equal(claudeDetail.turns[0].userMessage, "real prompt");
assert.equal(claudeDetail.turns[0].steps.filter((s) => s.kind === "agentMessage").length, 1);
assert.equal(claudeDetail.turns[0].finalMessage, "first part\n\nsecond part");
assert.equal(claudeDetail.turns[0].steps.filter((s) => s.kind === "reasoning").length, 0);
assert.equal(claudeDetail.totalCommands, 1);
assert.deepEqual(claudeDetail.usage, { input: 1000, cacheRead: 700, cacheWrite: 200, output: 40, reasoning: 10, total: 1040, mainThreadOnly: true });
assert.deepEqual(fixtureNative.list().sessions.find((s) => s.sessionId === claudeId(5)).usage, claudeDetail.usage);
assert.equal(claudeDetail.turns[0].steps.find((s) => s.id === "bash1").outputPreview, "tool output");
assert.deepEqual(claudeDetail.turns[0].userImages, [{ kind: "nativeClaudeImage", uuid: "user-image-uuid", idx: 0, mediaType: "image/png" }]);
assert(!JSON.stringify(claudeDetail).includes("NOISE-MARKER"));
assert(!JSON.stringify(claudeDetail).includes(imageData.slice(0, 128)));
const image = await fixtureNative.readImage(claudeId(5), "user-image-uuid", 0);
assert.equal(image.status, 200);
assert.equal(image.body.length, 240_000);
assert.equal((await fixtureNative.readImage(claudeId(5), "user-image-uuid", 1)).status, 404);
assert.equal((await fixtureNative.readImage(claudeId(5), "../bad", 0)).status, 400);
assert.equal((await fixtureNative.detail(claudeId(5))).bytesRead, 0);
const appended = Buffer.from(jsonl([{ type: "user", uuid: "u-next", message: { content: "新增轮次🧭" } }]));
appendFileSync(claudeFile, appended.subarray(0, appended.length - 5));
assert.equal((await fixtureNative.detail(claudeId(5))).totalTurns, 1);
appendFileSync(claudeFile, appended.subarray(appended.length - 5));
const incremented = await fixtureNative.detail(claudeId(5));
assert.equal(incremented.totalTurns, 2);
assert.equal(incremented.turns.at(-1).userMessage, "新增轮次🧭");
assert(incremented.bytesRead <= appended.length);
appendFileSync(claudeFile, jsonl([
  { type: "assistant", uuid: "duplicate-split", message: { id: "shared-assistant", usage: records.find((r) => r.uuid === "a2").message.usage, content: [{ type: "text", text: "second part" }] } },
  { type: "assistant", uuid: "another-message", message: { id: "another-assistant", usage: { input_tokens: 10, output_tokens: 20 }, content: [{ type: "text", text: "new answer" }] } },
]));
assert.equal((await fixtureNative.detail(claudeId(5))).usage.total, 1070);
assert.equal((await fixtureNative.detail(claudeId(5))).usage.total, 1070);
const longClaude = join(projects, `${claudeId(6)}.jsonl`);
put(longClaude, jsonl(Array.from({ length: 55 }, (_, i) => [
  { type: "user", uuid: `long-u-${i}`, message: { content: `turn ${i}` } },
  { type: "assistant", uuid: `long-a-${i}`, message: { id: `long-message-${i}`, usage: { input_tokens: 1, output_tokens: 2 }, content: [{ type: "text", text: "answer" }] } },
]).flat()));
assert.equal((await fixtureNative.detail(claudeId(6))).usage.total, 55 * 3);
hidden.add(claudeId(5));
assert.equal(await fixtureNative.detail(claudeId(5)), null);
assert.equal(fixtureNative.list().sessions.filter((s) => s.provider === "claude").length, 30);
console.log("PASS native fixtures: SQLite estimated totals; Codex latest rollout overrides across segments/null info; Claude message.id usage dedup/main-thread totals after trimming; ordered pagination/incremental UTF-8; caches/images/noise");

assert.equal(normalizeUsage("codex", null), null);
assert.equal(normalizeUsage("codex", {}), null);
assert.equal(normalizeUsage("claude", { input_tokens: -1, output_tokens: "bad" }), null);
assert.equal(normalizeUsage("antigravity", { input_tokens: 100, output_tokens: 50 }), null);
assert.equal(normalizeUsage("antigravity", 100), null);
assert.deepEqual(normalizeUsage("codex", { input_tokens: 100, cached_input_tokens: 80, cache_write_input_tokens: 5, output_tokens: 20, reasoning_output_tokens: 10 }), { input: 100, cacheRead: 80, cacheWrite: 5, output: 20, reasoning: 10, total: 120 });
assert.equal(addUsage(null, null), null);
assert.deepEqual(addUsage({ total: 100, estimatedOnly: true }, codexDetail.usage), { total: 2300, estimatedOnly: true });

// Run the actual worker body with in-memory IO/child processes; never launch a CLI.
const workerSource = readFileSync(new URL("../core/worker-exec.mjs", import.meta.url), "utf8").replace(/^import [\s\S]*?;\n/gm, "").replace(/^#!.*\n/, "");
async function workerUsage(provider, previous, raw, outcome = {}) {
  let metadata = previous || {};
  let terminal;
  const finished = new Promise((resolve) => { terminal = resolve; });
  const child = new EventEmitter(), lines = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdin = { end() {}, on() {} };
  const parseStreamLine = { codex: parseCodexStream, claude: parseClaudeStream, antigravity: parseAgyStream }[provider];
  const noop = () => {};
  await vm.runInNewContext(`(async () => {${workerSource}})()`, {
    process: { argv: ["node", "worker", "fixture-job"], env: {}, pid: 123, on: noop, exit: noop, stdout: { write: noop }, stderr: { write: noop } },
    console: { log: noop, error: noop }, spawn: () => child, createInterface: ({ input }) => input === child.stdout ? lines : new EventEmitter(),
    resolvePermissionMode, trackTurnOutput,
    prepareWorkerCommand: async () => ({ cmdSpec: { bin: "fixture", args: [], cwd: root, stdinText: null, sandbox: "read-only" }, childEnv: {}, secrets: [] }),
    readFileSync: () => JSON.stringify({ provider, sessionId: "fixture-worker", turnId: "turn", cwd: root, prompt: "test" }), unlinkSync: noop,
    normalizeProvider: (p) => p, getAdapter: () => ({ descriptor: getDescriptor(provider), parseStreamLine, buildCommand: () => ({ bin: "fixture", args: [], stdinText: null, sandbox: "read-only" }) }),
    ensureDirs: noop, appendEvent: noop, writeLiveState: (_, state) => { if (["completed", "failed", "interrupted", "waiting_input"].includes(state.status)) terminal(); }, launchNextBatchTasks: noop,
    readLiveState: () => null, appendLog: noop, sanitizeTerminalValue: (v) => v, stripTerminalOsc: (v) => v,
    snapshotDescendants: () => [], signalSnapshot: noop, reapSnapshot: async () => {}, drainSessionQueue: async () => ({}),
    beginCheckpoint: noop, finishCheckpoint: noop,
    classifyStopCause: () => null, cliAuth: { clearCache: noop },
    getSessionMeta: () => metadata, upsertSessionMeta: (_, patch) => { metadata = { ...metadata, ...patch }; },
    truncateText: (value, length) => String(value || "").slice(0, length), classifyFinalMessageQuestion: () => ({ waitingInput: false }),
    batchPath: noop, logPath: noop, readJsonSafe: noop, atomicWriteJson: noop, withDirLock: (_, fn) => fn(),
    normalizeUsage, addUsage, setTimeout: () => ({ unref: noop }), clearTimeout: noop,
  }, { filename: "core/worker-exec.mjs" });
  if (outcome.emit !== false) lines.emit("line", JSON.stringify(outcome.event || (provider === "codex" ? { type: "turn.completed", usage: raw }
    : provider === "claude" ? { type: "result", subtype: "success", result: "done", usage: raw }
    : { event: "result", result: { status: "SUCCESS", response: "done", usage: raw } })));
  child.emit("close", outcome.code ?? 0, outcome.signal || null);
  await finished;
  return JSON.parse(JSON.stringify(metadata));
}
const codexFirst = await workerUsage("codex", null, { input_tokens: 100, cached_input_tokens: 80, output_tokens: 20 });
const codexNext = await workerUsage("codex", codexFirst, { input_tokens: 150, cached_input_tokens: 120, output_tokens: 30 });
assert.equal(codexNext.usage.total, 180);
assert.equal((await workerUsage("codex", codexNext, null)).usage.total, 180);
const claudeRaw = { input_tokens: 10, cache_read_input_tokens: 70, cache_creation_input_tokens: 20, output_tokens: 5 };
const claudeFirst = await workerUsage("claude", null, claudeRaw);
const claudeNext = await workerUsage("claude", claudeFirst, claudeRaw);
assert.deepEqual(claudeNext.usage, { input: 200, cacheRead: 140, cacheWrite: 40, output: 10, reasoning: 0, total: 210 });
assert.deepEqual((await workerUsage("claude", claudeNext, null)).usage, claudeNext.usage);
const agyRaw = { unconfirmed: { input: 123 }, iterations: [1, 2] };
const agyMeta = await workerUsage("antigravity", null, agyRaw);
assert.deepEqual(agyMeta.rawUsage, agyRaw);
assert.equal(agyMeta.usage, undefined);
assert.deepEqual((await workerUsage("antigravity", agyMeta, null)).rawUsage, agyRaw);
for (const provider of ["codex", "claude", "antigravity"]) {
  assert.equal((await workerUsage(provider, null, null, { code: 7 })).status, "completed");
  assert.equal((await workerUsage(provider, null, null, { emit: false })).status, provider === "antigravity" ? "failed" : "completed");
  assert.equal((await workerUsage(provider, null, null, { emit: false, code: 7 })).status, "failed");
  assert.equal((await workerUsage(provider, null, null, { signal: "SIGINT" })).status, "interrupted");
  const event = provider === "antigravity" ? { event: "result", result: { status: "ERROR" } } : provider === "claude" ? { type: "result", is_error: true } : { type: "turn.failed", error: { message: "fixture" } };
  assert.equal((await workerUsage(provider, null, null, { event })).status, "failed");
}
console.log("PASS usage/worker: Codex caches/reasoning included once and cumulative overwrite; Claude per-turn accumulation; invalid/missing usage; estimated aggregation; Antigravity raw-only retention");

for (const takeover of [codexTakeover, claudeTakeover, agyTakeover]) {
  const command = takeover("12345678-abcd-1234-abcd-123456789012", cwd);
  const output = execFileSync("/bin/sh", ["-c", `codex() { printf '%s\\n' "$PWD" "$@"; }; claude() { printf '%s\\n' "$PWD" "$@"; }; agy() { printf '%s\\n' "$PWD" "$@"; }; ${command}`], { cwd: root, encoding: "utf8" });
  assert.equal(output.split("\n")[0], cwd);
}
assert.equal(execFileSync("/bin/sh", ["-c", `printf %s ${quoteShell(cwd)}`], { cwd: root, encoding: "utf8" }), cwd);
assert(!existsSync(join(root, "INJECTED")) && !existsSync(join(root, "INJECTED2")));
console.log("PASS shell: single quotes, $() and backticks remain literal for all takeover adapters");

for (const name of ["codex", "claude", "agy"]) { const file = join(home, ".local/bin", name); put(file, "#!/bin/sh\nexit 0\n"); chmodSync(file, 0o700); }
const settingsFile = join(home, ".claude/settings.json");
const watch = join(bridgeRoot, "mods/clef-watch");
json(settingsFile, { env: { CLAUDE_CODE_PLUGIN_DIRS: `/legacy/codex-watch:/legacy/other:${watch}`, OTHER: "preserve" }, permissions: { allow: ["Read"] } });
json(join(home, ".claude.json"), { mcpServers: { clef: { command: "node" }, unrelated: { command: "keep" } }, unrelated: 42 });
put(join(home, ".claude/skills/agent/SKILL.md"), "fixture skill");
const oldFiles = [".claude/mcp/codex-mcp/server.mjs", ".claude/skills/codex/SKILL.md", ".claude/mods/codex-watch/file"];
for (const file of oldFiles) put(join(home, file), "never change");
put(join(home, ".codex/config.toml"), '# preserve\n[mcp_servers.clef]\ncommand = "node"\n[mcp_servers.other]\ncommand = "keep"\n');
json(join(home, ".gemini/config/mcp_config.json"), { mcpServers: { other: { command: "keep" } }, unrelated: 42 });
const calls = [];
const fixtureIntegrations = createIntegrations({ home, bridgeRoot, environment: { PATH: "" }, nodePath: "/usr/local/bin/node", commandRunner: async (bin, args) => {
  calls.push({ bin, args });
  if (args[0] === "--version") return { stdout: "fixture 1.2.3" };
  if (bin.endsWith("/claude")) {
    const file = join(home, ".claude.json"), value = JSON.parse(readFileSync(file, "utf8"));
    if (args[1] === "remove") delete value.mcpServers.clef;
    else value.mcpServers.clef = { command: "fixture" };
    json(file, value);
  }
  return { stdout: "ok" };
} });
let integrationState = fixtureIntegrations.getState();
assert.equal(integrationState.targets.claude.enabled, true);
assert.equal(integrationState.targets.claude.skill, true);
assert.equal(integrationState.targets.codex.mcp, true);
await fixtureIntegrations.probeVersions();
fixtureIntegrations.getState();
assert.equal(calls.filter((c) => c.args[0] === "--version").length, 3);
await fixtureIntegrations.toggle("claude", false);
let settings = JSON.parse(readFileSync(settingsFile, "utf8"));
assert.equal(settings.env.CLAUDE_CODE_PLUGIN_DIRS, "/legacy/codex-watch:/legacy/other");
assert.equal(settings.env.OTHER, "preserve");
assert.deepEqual(settings.permissions, { allow: ["Read"] });
await fixtureIntegrations.toggle("claude", true);
assert.equal(JSON.parse(readFileSync(settingsFile, "utf8")).env.CLAUDE_CODE_PLUGIN_DIRS, `/legacy/codex-watch:/legacy/other:${watch}`);
assert(calls.some((c) => c.args.join(" ").startsWith("mcp add -s user clef -e AGENT_BRIDGE_CALLER=claude --")));
assert(calls.some((c) => c.args.join(" ") === "mcp remove -s user clef"));
await fixtureIntegrations.toggle("codex", false);
await fixtureIntegrations.toggle("codex", true);
assert(calls.some((c) => c.args.join(" ").startsWith("mcp add clef --env AGENT_BRIDGE_CALLER=codex --")));
assert.equal(statSync(join(home, ".codex/config.toml")).mode & 0o777, 0o600);
await fixtureIntegrations.toggle("antigravity", true);
const agyFile = join(home, ".gemini/config/mcp_config.json");
assert.equal(statSync(agyFile).mode & 0o777, 0o600);
assert.equal(JSON.parse(readFileSync(agyFile, "utf8")).mcpServers.clef.env.AGENT_BRIDGE_CALLER, "antigravity");
await fixtureIntegrations.toggle("antigravity", false);
assert.deepEqual(JSON.parse(readFileSync(agyFile, "utf8")), { mcpServers: { other: { command: "keep" } }, unrelated: 42 });
for (const file of oldFiles) assert.equal(readFileSync(join(home, file), "utf8"), "never change");
assert.equal(updatePluginDirs("/codex-watch", watch, true), `/codex-watch:${watch}`);
assert.equal(updatePluginDirs("", watch, true), watch);
await assert.rejects(fixtureIntegrations.toggle("unknown", true));
console.log("PASS integration fixtures: official CLI arguments; 60s cache; scoped plugin toggles; codex-watch/legacy preservation; atomic JSON and 0600 permissions");

// Native parsing and integration probing above use explicit fixture homes and fake CLIs.
const reservation = createNetServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
const testPort = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
process.env.AGENT_BRIDGE_PORT = String(testPort);
const { server, buildSessionsList, validateStartRequest, validateSettingsUpdate } = await import("../monitor/server.mjs");
const { readSettings, writeSettings, upsertSessionMeta, DATA_ROOT } = await import("../core/store.mjs");
const { buildCommand: buildCodexCmd } = await import("../adapters/codex.mjs");
const { buildCommand: buildClaudeCmd } = await import("../adapters/claude.mjs");

// Settings persistence & 0600 mode check in temp fixture
const testSettingsFile = join(root, "settings.json");
const defSettings = readSettings(testSettingsFile);
assert(!Object.hasOwn(defSettings, "defaultProvider"));
assert.equal(defSettings.providers.codex.allowMasterOrchestration, true);
defSettings.providers.codex.enabled = true;
const savedSettings = writeSettings({ providers: { codex: { effort: "ultra" }, claude: { enabled: true, model: "opus", effort: "xhigh" } } }, testSettingsFile);
assert(!Object.hasOwn(savedSettings, "defaultProvider"));
assert.equal(savedSettings.providers.codex.modelProfiles[0].effort, "ultra");
assert.equal(savedSettings.providers.claude.modelProfiles[0].model, "opus");
assert.equal(statSync(testSettingsFile).mode & 0o777, 0o600);
assert.throws(() => validateSettingsUpdate({ defaultProvider: "bad" }));
assert.throws(() => validateSettingsUpdate({ providers: { codex: { model: "bad model with spaces" } } }));
assert.throws(() => validateSettingsUpdate({ providers: { claude: { effort: "ultra" } } }));
assert.throws(() => validateSettingsUpdate({ providers: { codex: { defaultCwd: join(root, "missing") } } }));

// Master vs Worker adapter MCP gating check
const codexWorker = buildCodexCmd({ prompt: "hi", cwd, role: "worker", allowMcp: ["clef"] });
assert(codexWorker.args.includes("mcp_servers.clef.enabled=true"));
assert(codexWorker.args.includes("mcp_servers.clef.tool_timeout_sec=43200"));
const codexMaster = buildCodexCmd({ prompt: "hi", cwd, role: "master", readOnly: false });
assert(!codexMaster.args.includes("mcp_servers.clef.enabled=false"));
const masterMcpEnvVars = JSON.parse(codexMaster.args.find((value) => value.startsWith("mcp_servers.clef.env_vars=")).split("=", 2)[1]);
assert(masterMcpEnvVars.includes("CLEF_HOME") && masterMcpEnvVars.includes("AGENT_BRIDGE_ROLE"));
for (const key of ["AGENT_BRIDGE_PORT", "AGENT_BRIDGE_MASTER_SESSION", "CLEF_SESSION_ID", "CLEF_ROOT_ID", "CLEF_TURN_ID"]) assert.equal(masterMcpEnvVars.includes(key), Boolean(process.env[key]));
const codexReadOnlyMaster = buildCodexCmd({ prompt: "hi", cwd, role: "master", readOnly: true });
assert(codexReadOnlyMaster.sandbox === "read-only");
assert(codexReadOnlyMaster.args.some((a) => a.includes("mcp_servers.clef.env_vars")));
const claudeWorker = buildClaudeCmd({ prompt: "hi", cwd, role: "worker", readOnly: false });
assert(claudeWorker.args.some((a) => /worker-claude-[a-f0-9]{12}-mcp\.json$/.test(a)));
assert(claudeWorker.args.some((a) => a.includes("mcp__clef__*")));
const claudeMaster = buildClaudeCmd({ prompt: "hi", cwd, role: "master", readOnly: false });
assert(claudeMaster.args.some((a) => a.endsWith("master-mcp.json")));
assert(claudeMaster.args.some((a) => a.includes("mcp__clef__*")));
const claudeRoMaster = buildClaudeCmd({ prompt: "hi", cwd, role: "master", readOnly: true });
assert(JSON.parse(readFileSync(claudeRoMaster.args[claudeRoMaster.args.indexOf("--mcp-config") + 1], "utf8")).mcpServers.clef);

assert.deepEqual(
  validateStartRequest({ provider: "codex", cwd, prompt: " task ", readOnly: true }, defSettings),
  { provider: "codex", cwd, prompt: "task", readOnly: true, title: "", asMaster: true }
);
assert.deepEqual(
  validateStartRequest({ provider: "codex", cwd, prompt: "task", readOnly: false, model: "gpt-6.2-sol", effort: "ultra", asMaster: false }, defSettings),
  { provider: "codex", cwd, prompt: "task", readOnly: false, title: "", model: "gpt-6.2-sol", effort: "ultra", asMaster: false }
);
for (const extra of ["sandbox", "allowMcp", "fork", "batchId", "masterCaller"]) assert.throws(() => validateStartRequest({ provider: "codex", cwd, prompt: "task", readOnly: true, [extra]: "bad" }, defSettings));
for (const bad of [{ provider: "agy" }, { cwd: "." }, { cwd: join(root, "missing") }, { readOnly: "false" }, { prompt: "" }, { model: "bad model!" }, { effort: "bogus" }, { asMaster: "yes" }]) assert.throws(() => validateStartRequest({ provider: "codex", cwd, prompt: "task", readOnly: false, ...bad }, defSettings));
assert.equal(validateStartRequest({ provider: "codex", cwd, prompt: "task", sessionId: "client-created-session", clientMessageId: "client-message" }, defSettings).clientMessageId, "client-message");
const nativeSnapshot = buildSessionsList({ source: "native" });
assert.equal(nativeSnapshot.runningCount, 0);
assert.equal(nativeSnapshot.waitingHighCount, 0);
assert(nativeSnapshot.sessions.every((s) => s.readonlyNative && s.status === "completed"));
assert(nativeSnapshot.counts.all >= nativeSnapshot.sessions.length);
assert.equal(buildSessionsList({ source: "native", statusFilter: "active" }).sessions.length, 0);
await new Promise((resolve) => server.listen(testPort, "127.0.0.1", resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const host = { Host: `127.0.0.1:${process.env.AGENT_BRIDGE_PORT || 43917}` };
const fetchLocal = (path, options = {}) => new Promise((resolve, reject) => {
  const request = httpRequest(base + path, { method: options.method || "GET", headers: { ...host, ...options.headers } }, (response) => {
    const chunks = [];
    response.on("data", (chunk) => chunks.push(chunk));
    response.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers: response.headers })));
    response.on("error", reject);
  });
  request.on("error", reject);
  if (options.body) request.write(options.body);
  request.end();
});
try {
  const index = await (await fetchLocal("/")).text();
  const token = index.match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
  assert.equal((await fetchLocal("/api/health", { headers: { Host: "evil.invalid" } })).status, 403);
  assert.equal((await fetchLocal("/api/sessions?source=invalid")).status, 400);
  assert.equal((await fetchLocal("/api/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 403);
  const mutationHeaders = { "X-Bridge-Token": token, "Content-Type": "application/json" };
  assert.equal((await fetchLocal("/api/start", { method: "POST", headers: { ...mutationHeaders, Origin: "https://evil.invalid" }, body: "{}" })).status, 403);
  assert.equal((await fetchLocal("/api/start", { method: "POST", headers: { ...mutationHeaders, "Sec-Fetch-Site": "cross-site" }, body: "{}" })).status, 403);
  assert.equal((await fetchLocal("/api/start", { method: "POST", headers: { "X-Bridge-Token": token, "Content-Type": "text/plain" }, body: "{}" })).status, 415);
  assert.equal((await fetchLocal("/api/start", { method: "POST", headers: mutationHeaders, body: JSON.stringify({ provider: "codex", cwd, prompt: "never start", readOnly: true, fork: true }) })).status, 400);
  assert.equal((await fetchLocal("/api/settings")).status, 200);
  assert.equal((await fetchLocal("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 403);
  assert.equal((await fetchLocal("/api/settings", { method: "POST", headers: mutationHeaders, body: JSON.stringify({ defaultProvider: "invalid" }) })).status, 400);
  assert.equal((await fetchLocal("/api/integrations/toggle", { method: "POST", headers: mutationHeaders, body: JSON.stringify({ target: "claude", enabled: "yes" }) })).status, 400);
  assert.equal((await fetchLocal("/api/native-image?sessionId=bad&uuid=bad&idx=0", { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
  assert.equal((await fetchLocal("/api/image?sessionId=bad&path=/etc/passwd", { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
  // Frozen from Swift before the acceptance fix: execute no commands, only
  // compare the protected endpoint's results with the old terminal lines.
  const terminalFixtures = JSON.parse(readFileSync(new URL("./fixtures/desktop-terminal-commands.json", import.meta.url), "utf8"));
  const commandRequest = (body, headers = mutationHeaders) => fetchLocal("/api/terminal-command", { method: "POST", headers, body: JSON.stringify(body) });
  assert.equal((await commandRequest({ action: "login", provider: "codex" }, { "Content-Type": "application/json" })).status, 403);
  assert.equal((await commandRequest({ action: "login", provider: "codex" }, { ...mutationHeaders, Origin: "https://evil.invalid" })).status, 403);
  const originalSettings = readSettings(), originalNativeDetail = nativeSessions.detail;
  try {
    for (const fixture of terminalFixtures.login) {
      writeSettings({ providers: { claude: { proxyGuard: fixture.proxyGuard || { enabled: false } } } });
      const response = await commandRequest({ action: "login", provider: fixture.provider });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).command, fixture.command);
    }
    for (const [index, fixture] of terminalFixtures.takeover.entries()) {
      const sessionId = `dddddddd-0000-4000-8000-${String(index).padStart(12, "0")}`;
      const session = { sessionId, provider: fixture.provider, nativeSessionId: fixture.nativeSessionId, cwd, status: "completed", legacy: fixture.legacy };
      if (fixture.source === "native") nativeSessions.detail = async () => ({ ...session, source: "native", readonlyNative: true, turns: [] });
      else upsertSessionMeta(sessionId, session);
      const response = await commandRequest({ action: "takeover", sessionId });
      assert.equal(response.status, 200);
      const expected = fixture.command.replace("'$CWD'", quoteShell(realpathSync(cwd))).replace("'$CODEX_HOME'", quoteShell(join(DATA_ROOT, "codex-home")));
      assert.equal((await response.json()).command, expected);
      nativeSessions.detail = originalNativeDetail;
    }
  } finally {
    nativeSessions.detail = originalNativeDetail;
    writeSettings(originalSettings);
  }
  const swift = readFileSync(new URL("../desktop/Sources/main.swift", import.meta.url), "utf8");
  assert(swift.includes('"api/terminal-command"') && swift.includes('"X-Bridge-Token"'));
  assert(!/switch provider|provider ==|\["codex", "claude", "antigravity"\]/.test(swift));
  assert(!swift.includes("codex resume") && !swift.includes("claude --resume") && !swift.includes("agy --conversation"));
  console.log(`PASS desktop terminal commands: ${terminalFixtures.login.length} frozen logins + ${terminalFixtures.takeover.length} bridge/native/legacy takeovers; existing token/origin auth; provider-free Swift`);
  const bridgeSnapshot = await (await fetchLocal("/api/sessions?source=bridge")).json();
  assert(bridgeSnapshot.sessions.every((s) => s.source === "bridge" && !s.readonlyNative));
  assert.equal(bridgeSnapshot.etag.length, 64);
  const selected = nativeSnapshot.sessions.find((s) => s.provider === "claude");
  if (selected) {
    const detail = await (await fetchLocal(`/api/session?id=${selected.sessionId}`)).json();
    assert.equal(detail.session.readonlyNative, true);
    assert.equal(detail.session.status, "completed");
    assert(!JSON.stringify(detail).includes('"data":"'));
  }
} finally { await new Promise((resolve) => server.close(resolve)); }
console.log("PASS HTTP on isolated random port: source buckets/counts; native completed isolation; start whitelist/cwd; Host/Origin/Fetch-Site/token/JSON defenses; no real mutations");

// A fresh process binds every storage/native/legacy path to a temporary home.
// Patching the Node homedir function avoids changing real HOME/CODEX_HOME/config.
const chainHome = join(root, "chain-home");
const chainState = join(chainHome, ".clef/state");
const chainNow = Date.now();
const chainSessions = [
  ["active-running", "active-master", "running", "claude"],
  ["active-completed", "active-master", "completed", "codex"],
  ["waiting-high", "waiting-master", "waiting_input", "claude"],
  ["waiting-completed", "waiting-master", "completed", "codex"],
  ["starting", "starting-master", "starting", "claude"],
  ["starting-completed", "starting-master", "completed", "codex"],
  ["history-1", "history-master", "completed", "claude"],
  ["history-2", "history-master", "completed", "codex"],
  ["standalone", "", "completed", "claude"],
  ["meta-usage", "", "completed", "claude"],
  ["live-only", "", "completed", "claude"],
  ["agy-raw", "", "completed", "antigravity"],
  ["rollout-usage", "", "completed", "codex"],
].map(([sessionId, masterSessionId, status, provider]) => ({ sessionId, masterSessionId, status, provider, title: sessionId, cwd: root, createdAtMs: chainNow - 1000, updatedAtMs: chainNow, questionInfo: status === "waiting_input" ? { riskLevel: "high" } : null }));
chainSessions.find((s) => s.sessionId === "meta-usage").usage = normalizeUsage("claude", claudeRaw);
chainSessions.find((s) => s.sessionId === "agy-raw").rawUsage = agyRaw;
const rolloutMeta = chainSessions.find((s) => s.sessionId === "rollout-usage");
rolloutMeta.nativeSessionId = codexId(77);
rolloutMeta.usage = { input: 1, cacheRead: 0, cacheWrite: 0, output: 1, reasoning: 0, total: 2 };
json(join(chainState, "sessions.json"), { sessions: Object.fromEntries(chainSessions.map((s) => [s.sessionId, s])) });
for (const sessionId of ["meta-usage", "live-only", "rollout-usage"]) json(join(chainState, `live/${sessionId}.json`), { status: "completed", updatedAtMs: chainNow, usage: { input_tokens: 999_999, output_tokens: 999_999 } });
put(join(chainHome, `.clef/codex-home/sessions/rollout-${codexId(77)}.jsonl`), jsonl([
  { type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 75, output_tokens: 20 } } } },
]));
mkdirSync(join(chainHome, ".codex"), { recursive: true });
const chainDb = new DatabaseSync(join(chainHome, ".codex/state_5.sqlite"));
chainDb.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, model TEXT, reasoning_effort TEXT, created_at INTEGER, updated_at INTEGER, archived INTEGER, tokens_used INTEGER, source TEXT)");
const legacyIds = [codexId(81), codexId(82)];
for (const id of legacyIds) chainDb.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, "Legacy", "Legacy", root, "model", "high", 100, 200, 0, 5432, "exec");
chainDb.close();
put(join(chainHome, ".cache/codex-bridge/claude-runs.jsonl"), jsonl(legacyIds.map((id, i) => ({ id, at: chainNow - 3600_000, claudeSessionId: i ? "ended-legacy-master" : "active-master", claudeTitle: "Legacy master" }))));
const chainEnv = { ...process.env };
delete chainEnv.CODEX_HOME;
delete chainEnv.CLEF_HOME;
delete chainEnv.CLEF_CODEX_HOME;
delete chainEnv.BRIDGE_CODEX_HOME;
const chainOutput = execFileSync(process.execPath, ["--input-type=module", "-e", String.raw`
  import assert from 'node:assert/strict';
  import os from 'node:os';
  import { syncBuiltinESMExports } from 'node:module';
  import { readFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { createServer } from 'node:net';
  os.homedir = () => process.argv[2];
  syncBuiltinESMExports();
  const reservation = createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  process.env.AGENT_BRIDGE_PORT = String(port);
  const { server, buildSessionsList } = await import(process.argv[1]);
  const legacyIds = JSON.parse(process.argv[3]);
  const activeIds = ['active-running', 'active-completed', 'waiting-high', 'waiting-completed', 'starting', 'starting-completed', legacyIds[0]].sort();
  const ids = snapshot => snapshot.sessions.map(s => s.sessionId).sort();
  const all = buildSessionsList({ source: 'bridge' });
  const active = buildSessionsList({ source: 'bridge', statusFilter: 'active' });
  const history = buildSessionsList({ source: 'bridge', statusFilter: 'history' });
  assert.deepEqual(ids(active), activeIds);
  assert.deepEqual(ids(buildSessionsList({ source: 'bridge', statusFilter: 'running' })), activeIds);
  assert.equal(all.counts.active, activeIds.length);
  assert.equal(history.counts.history, history.sessions.length);
  assert(history.sessions.every(s => !activeIds.includes(s.sessionId)));
  assert.equal(all.sessions.some(s => Object.hasOwn(s, 'chain')), false);
  const codexActive = buildSessionsList({ source: 'bridge', provider: 'codex', statusFilter: 'active' });
  assert.deepEqual(ids(codexActive), []);
  assert.deepEqual(ids(buildSessionsList({ source: 'bridge', provider: 'claude', statusFilter: 'active' })), activeIds);
  assert(buildSessionsList({ source: 'bridge', provider: 'claude' }).sessions.some(s => s.sessionId === legacyIds[0]));
  const byId = new Map(all.sessions.map(s => [s.sessionId, s]));
  assert.equal(byId.get('rollout-usage').usage.total, 120);
  assert.equal(byId.get('meta-usage').usage.total, 105);
  assert.equal(byId.get('live-only').usage, null);
  assert.equal(byId.get('agy-raw').usage, null);
  assert.deepEqual(byId.get(legacyIds[1]).usage, { total: 5432, estimatedOnly: true });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + port;
  try {
    const html = await (await fetch(base)).text();
    const token = html.match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
    const headers = { 'X-Bridge-Token': token };
    assert.equal((await fetch(base + '/api/delete?id=active-running', { method: 'POST', headers })).status, 409);
    const cleared = await (await fetch(base + '/api/clear-history', { method: 'POST', headers })).json();
    assert.equal(cleared.clearedCount, history.sessions.length);
    assert.deepEqual(ids(buildSessionsList({ source: 'bridge' })), activeIds);
    const stored = JSON.parse(readFileSync(join(os.homedir(), '.clef/state/sessions.json'), 'utf8'));
    assert(stored.sessions['active-completed'] && stored.sessions['waiting-completed'] && stored.sessions['starting-completed']);
    assert(!stored.sessions['history-1'] && !stored.sessions['history-2']);
    const hidden = JSON.parse(readFileSync(join(os.homedir(), '.clef/state/hidden-legacy.json'), 'utf8'));
    assert(hidden.includes(legacyIds[1]) && !hidden.includes(legacyIds[0]));
    assert.equal((await (await fetch(base + '/api/clear-history', { method: 'POST', headers })).json()).clearedCount, 0);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  console.log('PASS chain HTTP fixtures: whole-chain active/history/counts across providers; running/starting/waiting and legacy cleanup protection; rollout > meta > SQLite; never live.usage; no session.chain field');
`, new URL("../monitor/server.mjs", import.meta.url).href, chainHome, JSON.stringify(legacyIds)], { env: chainEnv, encoding: "utf8", timeout: 30_000 });
process.stdout.write(chainOutput);
console.log(`PASS all desktop self-checks; fixture directory: ${root}`);

// V3 tests run with a fresh fixture-only home in an isolated process.
// v3-selftest.mjs runs separately in the concentrated regression.
