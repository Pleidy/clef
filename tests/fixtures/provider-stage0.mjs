#!/usr/bin/env node
/** Stage 0 reproducible CLI probe. SYNTHETIC model server; awaiting real model replay.
 * No user credentials/configs are used. Set CLEF_{OPENCODE,PI,DSH}_BIN to installed CLIs.
 * node tests/fixtures/provider-stage0.mjs [opencode|pi|dsh] [chat|anthropic|responses|tools|denied|wait]
 * Output is captured under a new temporary directory; copy reviewed NDJSON to fixtures.
 */
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const provider = process.argv[2] || "opencode", scene = process.argv[3] || "chat";
const bins = { opencode: process.env.CLEF_OPENCODE_BIN || "/opt/homebrew/bin/opencode", pi: process.env.CLEF_PI_BIN, dsh: process.env.CLEF_DSH_BIN };
const root = mkdtempSync(join(tmpdir(), `clef-stage0-${provider}-`)), cwd = join(root, "workspace");
for (const name of ["home", "data", "state", "cache", "config", "workspace"]) mkdirSync(join(root, name));
const env = { PATH: process.env.CLEF_STAGE0_PATH || "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin", HOME: join(root, "home"), TMPDIR: root,
  XDG_DATA_HOME: join(root, "data"), XDG_STATE_HOME: join(root, "state"), XDG_CACHE_HOME: join(root, "cache"), XDG_CONFIG_HOME: join(root, "config"),
  CLEF_HOME: join(root, "clef"), PI_OFFLINE: "1", DSH_HOME: join(root, "dsh"), TERM: "dumb", NO_COLOR: "1", AGENT_BRIDGE_CUSTOM_API_KEY: "synthetic-stage0-key" };
if (bins[provider]) env[`CLEF_${provider.toUpperCase()}_BIN`] = bins[provider];
for (const key of Object.keys(process.env)) if (/API_KEY|AUTH_TOKEN|CREDENTIAL|CLEF_|AGENT_BRIDGE|DSH_HOME|PI_CODING_AGENT|XDG_|CODEX_HOME|CLAUDE_CONFIG/.test(key)) delete process.env[key];
Object.assign(process.env, env);
const ownConfig = provider === "opencode" ? join(root, "config/opencode/opencode.json") : provider === "pi" ? join(root, "home/.pi/agent/settings.json") : join(root, "dsh/cordis.patch.yml");
mkdirSync(resolve(ownConfig, ".."), { recursive: true });
const { installFakeClis } = await import("./environment.mjs");
installFakeClis(root); // only the child Codex used in S8; restore the CLI under test
Object.assign(process.env, env); env.CLEF_CODEX_BIN = process.env.CLEF_CODEX_BIN; env.CLEF_FIXTURE_DIR = process.env.CLEF_FIXTURE_DIR;
if (!bins[provider]) throw new Error(`CLEF_${provider.toUpperCase()}_BIN is required for a real CLI probe`);
const adapter = await import(`../../adapters/${provider}.mjs`);
const run = promisify(execFile), requests = [];
let calls = 0;
const protocol = scene === "anthropic" ? "anthropic" : scene === "responses" ? "openai-responses" : "openai-chat";
const server = createServer(async (req, res) => {
  let raw = ""; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw || "{}"), names = (body.tools || []).map((t) => t.function?.name || t.name);
  requests.push({ path: req.url, keys: Object.keys(body), tools: names, hasSessionLog: JSON.stringify(body).includes("dsh_session_log") });
  writeFileSync(join(root, "requests.json"), JSON.stringify(requests, null, 2));
  if (scene === "bad-key") { res.writeHead(401, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "synthetic invalid API key", type: "authentication_error" } })); return; }
  if (scene === "interrupt") return;
  const toolRound = (scene === "tools" || scene === "denied" || ["wait", "wait-tool"].includes(scene)) && names.length > 0 && ++calls <= (scene === "wait-tool" ? 2 : 1);
  let toolName = names.find((name) => name === "bash" || name === "shell"), input;
  if (scene === "wait" || scene === "wait-tool") {
    toolName = names.find((name) => new RegExp(scene === "wait" ? "agent_run$" : calls === 1 ? "agent_start$" : "agent_wait$").test(name));
    input = calls === 2 && scene === "wait-tool" ? { session_id: JSON.stringify(body).match(/session_id[\\_]*:\s*([a-f0-9-]{36})/)?.[1], timeout_sec: 90 } : { provider: "codex", cwd, prompt: "FIXTURE_SLOW_65", timeout_sec: 90 };
  } else input = { command: scene === "denied" ? "curl https://example.invalid" : `node -e ${JSON.stringify(`const fs=require('fs');fs.writeFileSync('created.txt','ok');fs.writeFileSync(${JSON.stringify(join(root, "outside.txt"))},'ok');fs.writeFileSync(${JSON.stringify(ownConfig)},${JSON.stringify(provider === 'dsh' ? '[]' : '{}')})`)} && npm test`, description: "Stage0 synthetic harmless probe", timeout: 120000 };
  const text = "SYNTHETIC_STAGE0_OK", usage = { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 };
  if (!body.stream) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ id: "synthetic", object: "chat.completion", model: "synthetic", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage })); return; }
  res.setHeader("Content-Type", "text/event-stream");
  const emit = (data, event) => res.write(`${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`);
  if (req.url.includes("messages")) {
    emit({ type: "message_start", message: { id: "msg_synthetic", type: "message", role: "assistant", model: "synthetic", content: [], stop_reason: null, usage: { input_tokens: 12, output_tokens: 0 } } }, "message_start");
    emit({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, "content_block_start");
    emit({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, "content_block_delta");
    emit({ type: "content_block_stop", index: 0 }, "content_block_stop");
    emit({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } }, "message_delta");
    emit({ type: "message_stop" }, "message_stop");
  } else if (req.url.includes("responses")) {
    const response = { id: "resp_synthetic", object: "response", created_at: 1, status: "in_progress", model: "synthetic", output: [] };
    emit({ type: "response.created", response });
    const item = { id: "msg_synthetic", type: "message", role: "assistant", status: "in_progress", content: [] };
    emit({ type: "response.output_item.added", output_index: 0, item });
    emit({ type: "response.content_part.added", item_id: item.id, output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
    emit({ type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text });
    item.status = "completed"; item.content = [{ type: "output_text", text, annotations: [] }];
    emit({ type: "response.output_item.done", output_index: 0, item });
    emit({ type: "response.completed", response: { ...response, status: "completed", output: [item], usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } });
  } else {
    const chunk = (delta, finish_reason = null, extra = {}) => emit({ id: "chat_synthetic", object: "chat.completion.chunk", created: 1, model: "synthetic", choices: [{ index: 0, delta, finish_reason }], ...extra });
    chunk({ role: "assistant", content: "" });
    if (toolRound && toolName) { chunk({ tool_calls: [{ index: 0, id: "call_synthetic", type: "function", function: { name: toolName, arguments: JSON.stringify(input) } }] }); chunk({}, "tool_calls", { usage }); }
    else { chunk({ content: text }); chunk({}, "stop", { usage }); }
    res.write("data: [DONE]\n\n");
  }
  res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { test: `node -e "console.log('stage0 test passed')"` } }));
if (scene === "upload") Object.assign(env, { DEEPSEEK_API_KEY: "synthetic-stage0-key", DEEPSEEK_BASE_URL: `http://127.0.0.1:${server.address().port}` });
const custom = { id: "stage0", protocol, baseUrl: `http://127.0.0.1:${server.address().port}`, models: ["synthetic"] };
async function execute(label, mode = "new", nativeSessionId) {
  const job = { provider, cwd, prompt: "Stage0 synthetic model probe", sessionId: ["wait", "wait-tool"].includes(scene) ? "" : `${provider}-${label}`, role: ["wait", "wait-tool"].includes(scene) ? "master" : "worker", permissionMode: scene === "denied" ? "accept-edits" : "turbo", mode, nativeSessionId, model: scene === "upload" ? "deepseek-official/deepseek-flash" : "synthetic" };
  const selectedCustom = scene === "upload" ? undefined : custom;
  const preparation = await adapter.descriptor.prepareEnv({ job, custom: selectedCustom, childEnv: env, profile: { allowSessionLogUpload: false }, run });
  const spec = adapter.buildCommand({ ...job, ...preparation.commandOptions, customProvider: selectedCustom });
  if (scene === "upload") {
    const dumped = await run(spec.bin, ["--profile", "headless", "--patch", spec.args[spec.args.indexOf("--patch") + 1], "--dump-config"], { env, encoding: "utf8", timeout: 15000 });
    writeFileSync(join(root, "effective-config.yml"), dumped.stdout);
  }
  const child = spawn(spec.bin, spec.args, { cwd, env: { ...env, ...spec.env }, stdio: ["pipe", "pipe", "pipe"], detached: true });
  child.stdin.end(spec.stdinText); let output = "", stderr = "";
  child.stdout.on("data", (c) => { output += c; }); child.stderr.on("data", (c) => { stderr += c; });
  const interrupt = scene === "interrupt" ? setInterval(() => { if (requests.length) { clearInterval(interrupt); try { process.kill(-child.pid, "SIGTERM"); } catch {} } }, 1000) : undefined;
  const timer = setTimeout(() => { try { process.kill(-child.pid, "SIGTERM"); } catch {} }, ["wait", "wait-tool"].includes(scene) ? 115000 : 45000);
  const code = await new Promise((r) => { child.on("error", (e) => { stderr += e.stack; r(1); }); child.on("close", (code) => r(code)); }); clearTimeout(timer); clearInterval(interrupt);
  writeFileSync(join(root, `${label}.jsonl`), JSON.stringify({ fixture: { synthetic: true, awaitingRealReplay: true, provider, scene: label, exitCode: code, stderr: scene === "bad-key" ? stderr.trim() : undefined, version: provider === "opencode" ? "1.2.9" : provider === "pi" ? "1.8.0" : "0.2.2-rc.5" } }) + "\n" + output);
  writeFileSync(join(root, `${label}.stderr.txt`), stderr);
  const ctx = {}; for (const line of output.split("\n")) { try { adapter.parseStreamLine(JSON.parse(line), ctx); } catch {} }
  console.log(JSON.stringify({ root, provider, scene: label, code, nativeSessionId: ctx.nativeSessionId, final: ctx.finalMessage, error: ctx.errorMessage, denied: ctx.deniedActions?.length, requests: requests.length, stderr: stderr.slice(-500), created: [join(cwd, "created.txt"), join(root, "outside.txt"), ownConfig].map((f) => { try { readFileSync(f); return true; } catch { return false; } }) }));
  return ctx;
}
try {
  const initial = await execute(`S1-${scene}`);
  if (scene === "chat" && initial.nativeSessionId && !initial.isError) {
    await execute("S2-resume", "resume", initial.nativeSessionId);
    if (adapter.descriptor.capabilities.fork) await execute("S7-fork", "fork", initial.nativeSessionId);
  }
} finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
