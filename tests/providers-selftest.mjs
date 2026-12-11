#!/usr/bin/env node
/** Stage 4: isolated fake CLI regression + SYNTHETIC real-CLI event replay. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { join } from "node:path";
import { installFakeClis } from "./fixtures/environment.mjs";
const root = mkdtempSync(join(os.tmpdir(), "clef-providers-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"), DSH_HOME: join(root, ".dsh"), PI_CODING_AGENT_DIR: join(root, ".pi/agent"), CODEX_HOME: join(root, ".codex"), CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const registry = await import("../adapters/index.mjs"), store = await import("../core/store.mjs");
const { prepareWorkerCommand } = await import("../core/launch-context.mjs");
const { evaluateToolCall, bashPatterns, CLAUDE_WORKER_DISALLOWED_TOOLS } = await import("../core/policy.mjs");
const opencode = await import("../adapters/opencode.mjs"), dsh = await import("../adapters/dsh.mjs");
const ids = ["opencode", "pi", "dsh"], snapshots = {};
const normalize = (value) => JSON.stringify(value).replaceAll(root, "$ROOT").replaceAll(process.execPath, "$NODE").replaceAll(store.APP_ROOT, "$APP");
for (const id of ids) for (const mode of id === "dsh" ? ["new", "resume"] : ["new", "resume", "fork"]) for (const permissionMode of ["read-only", "ask", "auto-review", "full-access"]) for (const role of ["master", "worker"]) for (const protocol of ["native", "anthropic", "openai-chat", "openai-responses"]) {
  const adapter = registry.getAdapter(id), custom = protocol === "native" ? undefined : { id: "fixture", protocol, baseUrl: "https://fixture.invalid", models: ["fixture-model"], apiKey: "fixture-secret-NOT-IN-ARGV" };
  const job = { provider: id, mode, permissionMode, readOnly: permissionMode === "read-only", role, sessionId: `${id}-${mode}-${permissionMode}-${role}-${protocol}`, rootSessionId: "fixture-root", turnId: "fixture-turn", prompt: "fixture prompt", cwd: root, nativeSessionId: "fixture-native", title: "fixture title", model: "fixture-model", effort: "high", customProviderId: custom?.id };
  const settings = { providers: { [id]: { allowSessionLogUpload: false } }, customProviders: custom ? [custom] : [] };
  const { cmdSpec, childEnv } = await prepareWorkerCommand(adapter, job, { settingsReader: () => settings, parentEnv: { PATH: "/fixture" }, checkSettingsMode: () => {}, run: async () => ({ stdout: id === "dsh" ? dsh.TESTED_VERSION : id === "pi" ? "1.8.0" : "1.2.9" }) });
  let patch;
  if (id === "dsh") patch = JSON.parse(readFileSync(cmdSpec.args[cmdSpec.args.indexOf("--patch") + 1], "utf8"));
  const serialized = normalize({ ...cmdSpec, bin: "$BIN", patch });
  assert(!serialized.includes("fixture-secret-NOT-IN-ARGV"));
  if (custom) assert.equal(childEnv.AGENT_BRIDGE_CUSTOM_API_KEY, custom.apiKey);
  snapshots[[id, mode, permissionMode, role, protocol].join("/")] = createHash("sha256").update(serialized).digest("hex");
  if (id === "opencode") {
    const cfg = JSON.parse(cmdSpec.env.OPENCODE_CONFIG_CONTENT);
    assert.equal(cfg.mcp.clef.enabled, true); assert.equal(cfg.mcp.clef.timeout, 43_200_000);
    if (permissionMode === "full-access") assert(Object.values(cfg.permission).every((v) => v === "allow"));
    if (permissionMode === "ask") { assert.equal(cfg.permission.bash["*"], "allow"); assert(bashPatterns(CLAUDE_WORKER_DISALLOWED_TOOLS).every(p=>cfg.permission.bash[p] === "ask")); assert.equal(cfg.permission.webfetch,"ask"); }
  } else if (id === "pi") {
    assert.equal(cmdSpec.args.some((a) => a.endsWith("clef-guard.ts")), permissionMode !== "full-access");
    assert.equal(cmdSpec.args.includes("builtin:mcp"), true);
    if (custom) { const config = readFileSync(join(cmdSpec.args[cmdSpec.args.indexOf("--agent-dir") + 1], "models.json"), "utf8"); assert(config.includes("$AGENT_BRIDGE_CUSTOM_API_KEY")); assert(!config.includes(custom.apiKey)); }
  } else {
    assert.equal(cmdSpec.args[cmdSpec.args.indexOf("--permission-mode") + 1], permissionMode === "full-access" ? "danger-full-access" : permissionMode === "read-only" ? "read-only" : "workspace-write");
    assert.equal(patch.find((p) => p.id === "session-log-deepseek").config.enabled, false);
    assert.equal(patch.find((p) => p.id === "session-telemetry-otel").config.mode, "DISABLED");
    const mcp = patch.flatMap((p) => p.insert || []).find((p) => p.id === "clef-mcp");
    assert.equal(Boolean(mcp), true);
    if (mcp) { assert.equal(mcp.config.env.CLEF_SESSION_ID, job.sessionId); assert.equal(mcp.config.toolCallTimeoutMs, 43_200_000); }
  }
}
const snapshotFile = new URL("./fixtures/provider-stage4-snapshots.json", import.meta.url);
if (process.argv.includes("--record-fixtures")) { writeFileSync(snapshotFile, JSON.stringify({ synthetic: true, awaitingRealReplay: true, versions: { opencode: "1.2.9", pi: "1.8.0", dsh: dsh.TESTED_VERSION }, snapshots }, null, 2) + "\n"); process.exit(0); }
assert.deepEqual(snapshots, JSON.parse(readFileSync(snapshotFile)).snapshots);
console.log(`PASS new adapters: ${Object.keys(snapshots).length} argv/config snapshots; roles, modes, permissions, all custom protocols; no secret in argv/config`);
for (const mode of ["ask", "auto-review", "full-access"]) {
  for (const pattern of bashPatterns(CLAUDE_WORKER_DISALLOWED_TOOLS)) assert.equal(evaluateToolCall(mode,"bash",{command:pattern.replaceAll("*","fixture")}).allowed,mode==="full-access");
  assert.equal(evaluateToolCall(mode,"write",{path:"../outside"}).allowed,mode!=="ask");
  assert.equal(evaluateToolCall(mode,"bash",{command:"curl https://fixture.invalid"}).allowed,mode!=="ask");
}
assert(evaluateToolCall("ask","bash",{command:"ls /; echo ok"}).allowed);
assert(evaluateToolCall("ask","bash",{command:"ls /; rm fixture"}).allowed);
assert(!evaluateToolCall("ask","bash",{command:"ls /; git push --force origin main"}).allowed);
assert(opencode.permissionConfig("full-access","2.0.0").every(r=>r.effect==="allow"));
console.log("PASS openness: three tiers use shared risk rules; workspace operations open, ask gates network/external, full access has no interception");
for (const id of ids) {
  const adapter = registry.getAdapter(id);
  for (const name of ["S1", "S2", "S3", "S4", "S5", "S8", "S9-anthropic", "S9-responses", ...(id === "dsh" ? ["S10"] : ["S7"])]) {
    const ctx = {}, events = [];
    for (const line of readFileSync(new URL(`./fixtures/${id}/${name}.jsonl`, import.meta.url), "utf8").trim().split("\n")) events.push(...adapter.parseStreamLine(JSON.parse(line), ctx));
    if (name === "S4") { assert(ctx.deniedActions?.length, id); assert(events.some((e) => e.kind === "deniedAction")); }
    else if (name === "S5") { if (id !== "dsh") assert(ctx.isError, id); } // dsh reports the AUTH failure on stderr + exit 1
    else { assert.equal(ctx.finalMessage, "SYNTHETIC_STAGE0_OK", `${id}/${name}`); assert(ctx.nativeSessionId); assert(adapter.descriptor.normalizeUsage(ctx.usage)?.total > 0); }
  }
}
const evidence = JSON.parse(readFileSync(new URL("./fixtures/dsh/S10-evidence.json", import.meta.url)));
assert.equal(evidence.effectiveConfig["session-log-deepseek"].enabled, false);
assert.equal(evidence.effectiveConfig["session-telemetry-otel"].mode, "DISABLED");
assert(evidence.requests.length && evidence.requests.every((r) => r.path === "/v1/messages" && r.hasSessionLog === false));
console.log("PASS parser replay: three installed CLIs against synthetic chat/Anthropic/Responses server; resume/fork, tools, denied actions, 401 and 65s MCP");
assert.deepEqual(registry.visibleProviderIds(store.readSettings()), ["codex", "claude", "antigravity"]);
assert.deepEqual(registry.visibleProviderIds({ providers: Object.fromEntries(registry.PROVIDER_IDS.map((id) => [id, { enabled: true }])) }), ["codex", "claude", "antigravity", ...ids]);
assert.equal(Object.hasOwn(store.readSettings(), "experimentalProviders"), false); assert.equal(store.readSettings().providers.dsh.allowSessionLogUpload, false);
const schemas = () => {
  const cli = spawnSync(process.execPath, [join(store.APP_ROOT, "mcp/server.mjs")], { encoding: "utf8", env: { ...process.env, CLEF_SESSION_ID: "", AGENT_BRIDGE_ROLE: "" }, input: [{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { jsonrpc: "2.0", id: 2, method: "tools/list" }].map((r) => JSON.stringify(r)).join("\n") + "\n", timeout: 10000 });
  assert.equal(cli.status, 0, cli.stderr);
  const responses = cli.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.match(responses.find((r) => r.id === 1).result.instructions, /直接调用 agent_start/);
  assert.equal(responses.find((r) => r.id === 1).result.serverInfo.version, JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version);
  return responses.find((r) => r.id === 2).result.tools;
};
assert.deepEqual(schemas().find((t) => t.name === "agent_start").inputSchema.properties.provider.enum, ["codex", "claude", "antigravity"]);
store.writeSettings({ customProviders: [{ id:'dispatch-proxy',name:'cc-ocgo',protocol:'anthropic',defaultDriver:'claude',baseUrl:'https://relay.example',apiKey:'fixture' }] });
assert(schemas().filter(tool => ['agent_start','agent_run'].includes(tool.name)).every(tool => tool.description.includes('cc-ocgo') && tool.inputSchema.properties.provider.enum.includes('cc-ocgo')));
store.writeSettings({ customProviders: [] });
store.writeSettings({ providers: Object.fromEntries(registry.PROVIDER_IDS.map((id) => [id, { enabled: true }])) });
assert.deepEqual(schemas().find((t) => t.name === "agent_batch").inputSchema.properties.tasks.items.properties.provider.enum, registry.PROVIDER_IDS);
const { createIntegrations } = await import("../core/integrations.mjs");
const integrations = createIntegrations();
for (const id of ids) {
  assert.equal(registry.getDescriptor(id).defaults.permissionMode, "ask");
  await integrations.toggle(id, true); assert(integrations.getState().targets[id].enabled);
  if (id === "dsh") {
    const readonly = dsh.buildCommand({ prompt: "readonly", cwd: root, permissionMode: "ask", readOnly: true });
    const config = JSON.parse(readFileSync(readonly.args[readonly.args.indexOf("--patch") + 1]));
    assert.equal(config.find((r) => r.id === "clef-mcp").disabled, false);
  }
  await integrations.toggle(id, false); assert(!integrations.getState().targets[id].enabled);
}
const { createCliAuth } = await import("../core/cli-auth.mjs");
const auth = await createCliAuth().inspect({ force: true });
for (const id of ids) { assert(auth.auth[id].summary); assert.equal(typeof auth.auth[id].loginCommand, "string"); assert(auth.auth[id].loginCommand.length && auth.auth[id].canAuthorize); }
const { providersPayload } = await import("../monitor/server.mjs");
for (const entry of providersPayload().providers.filter((p) => ids.includes(p.id))) assert.equal(typeof entry.loginCommand, "string");
const login = await dsh.descriptor.loginCommand(); assert(login.includes("--patch"));
assert.equal(JSON.parse(readFileSync(join(store.STATE_DIR, "provider-config/dsh/login-upload-policy.json")))[0].config.enabled, false);
console.log("PASS registry/settings/MCP: experimental toggle hides/shows all three; chat compatible drivers; three integration toggles; dsh login upload disabled");
const { startWorkerSession, interruptSession } = await import("../core/runner.mjs");
const until = async (test) => { const deadline = Date.now() + 15000; while (!test() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25)); assert(test()); };
for (const id of ids) {
  const key = `synthetic-secret-${id}`;
  store.writeSettings({ customProviders: [{ id, name: id, protocol: "openai-chat", baseUrl: "https://fixture.invalid", models: ["fixture-model"], defaultDriver: id, apiKey: key }] });
  const result = await startWorkerSession({ provider: id, cwd: root, prompt: "fixture complete", customProviderId: id }); assert(result.ok, result.error);
  await until(() => store.readLiveState(result.sessionId)?.status === "completed");
  const logs = readFileSync(join(store.LOGS_DIR, `${result.sessionId}.log`), "utf8"); assert(!logs.includes(key));
  const held = await startWorkerSession({ provider: id, cwd: root, prompt: "FIXTURE_TREE", taskIntent: "analysis" }); assert(held.ok, held.error);
  await until(() => store.readLiveState(held.sessionId)?.status === "running");
  const invocations = join(root, "processes/invocations.jsonl");
  await until(() => existsSync(invocations) && readFileSync(invocations, "utf8").includes(held.sessionId));
  const stopped = interruptSession(held.sessionId); assert(stopped.ok, stopped.error);
  await until(() => store.readLiveState(held.sessionId)?.status === "interrupted");
}
console.log("PASS fake workers: all three end-to-end custom-provider completions and key-free raw logs; SIGTERM interruption/process cleanup");
const missingHome = join(root, 'no-claude-cli'); mkdirSync(missingHome);
const configFile = join(missingHome, '.claude.json');
writeFileSync(configFile, JSON.stringify({ projects: { keep: true }, mcpServers: { other: { command: 'other' } } }));
const missingCli = createIntegrations({ home: missingHome, environment: { HOME: missingHome, PATH: '', CLEF_CLAUDE_BIN: join(missingHome, 'absent') }, commandRunner() { throw Error('must not call missing CLI'); } });
await missingCli.toggle('claude', true);
const connected = JSON.parse(readFileSync(configFile)), skillFile = join(missingHome, '.claude/skills/agent/SKILL.md');
assert.deepEqual([connected.projects, connected.mcpServers.other, connected.mcpServers.clef.args, missingCli.getState(true).targets.claude.targetsSynced], [{keep:true},{command:'other'},[join(store.APP_ROOT,'mcp/server.mjs')],true]);
const { AGENT_SKILL_MARKER } = await import('../core/store-base.mjs');
writeFileSync(skillFile, `${AGENT_SKILL_MARKER}\nold targets`);
assert.equal(missingCli.getState(true).targets.claude.needsRepair, true);
await missingCli.toggle('claude', true); await missingCli.toggle('claude', false);
assert(!existsSync(skillFile) && !JSON.parse(readFileSync(configFile)).mcpServers.clef);
console.log('PASS Claude registration without CLI preserves other config; generated skill detects stale targets, repairs and is removed on disable');
