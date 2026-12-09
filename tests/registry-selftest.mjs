#!/usr/bin/env node
/** Add exactly one adapter file to a temporary source fixture; no registry edits. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:net";
import { installFakeClis } from "./fixtures/environment.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-registry-")), project = join(root, "fixture-project");
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
mkdirSync(project);
for (const dir of ["adapters", "core", "mcp", "monitor"]) cpSync(new URL(`../${dir}`, import.meta.url), join(project, dir), { recursive: true });
cpSync(new URL("../package.json", import.meta.url), join(project, "package.json"));
writeFileSync(join(project, "adapters", "fake.mjs"), `
import { parseStreamLine, normalizeUsage, descriptor as codex } from "./codex.mjs";
import { quoteShell } from "../core/shell.mjs";
export { parseStreamLine };
export const calls = { preflight: 0, prepareEnv: 0, auth: 0, integration: 0, quota: 0, models: 0, timeline: 0 };
export function buildCommand({ prompt, cwd }) { return { bin: process.env.CLEF_CODEX_BIN, args: [], stdinText: prompt, cwd }; }
export const descriptor = {
  id: "fake", aliases: ["faux"], label: "Fixture Driver", color: "#123456", binName: "fake", binEnv: "CLEF_CODEX_BIN",
  catalog: { models: ["fake-model"], efforts: ["low"], defaultModel: "fake-model", defaultEffort: "low" },
  defaults: { permissionMode: "auto", guardrails: { enabled: true, text: "fixture guard" }, extraProfileFields: {} },
  customProtocols: ["anthropic", "openai-chat"], capabilities: { fork: true, master: true, takeover: "tui", nativeSessions: false, quota: "passive", streaming: "block", permissionModes: ["read-only", "accept-edits", "auto", "turbo"] },
  successRule: "exitCode", interruptSignal: "SIGTERM", callerWaitStrategy: "blocking", normalizeUsage,
  mergeUsage: codex.mergeUsage,
  preflight() { calls.preflight++; return { ok: true }; },
  prepareEnv({ childEnv }) { calls.prepareEnv++; childEnv.FAKE_PREPARED = "yes"; },
  authProbe: async () => { calls.auth++; return { provider: "fake", installed: true, loggedIn: true, status: "ok" }; },
  loginCommand: () => "fake login",
  takeoverCommand: (nativeId, cwd) => ["cd", quoteShell(cwd), "&& fake resume", quoteShell(nativeId)].join(" "),
  integration: { files: () => ({}), state: () => ({ mcp: true, enabled: true }), change: async () => { calls.integration++; } },
  quota() { calls.quota++; },
  listModels: async () => { calls.models++; return [{ id: "fake-model", label: "Fixture model", efforts: ["low"] }]; },
  liveTimeline() { calls.timeline++; return { turns: [], usage: null }; },
};
`);
const reserve = createServer();
await new Promise((resolve) => reserve.listen(0, "127.0.0.1", resolve));
const port = reserve.address().port;
await new Promise((resolve) => reserve.close(resolve));
process.env.AGENT_BRIDGE_PORT = String(port);
const moduleAt = (file) => import(pathToFileURL(join(project, file)));
const registry = await moduleAt("adapters/index.mjs");
const { calls } = await moduleAt("adapters/fake.mjs");
assert.deepEqual(registry.PROVIDER_IDS, ["codex", "claude", "antigravity", "opencode", "pi", "dsh", "fake"]);
assert.equal(registry.getDescriptor("fake").order, undefined);
assert.equal(registry.normalizeProvider(" FAUX "), "fake");
assert.equal(registry.PROVIDER_CATALOG.fake.label, "Fixture Driver");
assert(registry.driversForProtocol("anthropic").includes("fake"));
const store = await moduleAt("core/store.mjs");
assert.equal(store.readSettings().providers.fake.modelProfiles[0].permissionMode, "auto");
store.writeSettings({ providers: { fake: { enabled: true, deep: { model: "another" } } } });
assert.equal(store.readSettings().providers.fake.modelProfiles.find((p) => p.id === "deep").model, "another");
const runner = await moduleAt("core/runner.mjs");
assert.equal(runner.resolveSessionOptions({}).provider, "codex");
assert.equal(runner.resolveSessionOptions({ provider: "fake" }).provider, "fake");
store.writeSettings({ customProviders: [{ id: "shared", name: "Shared Messages", protocol: "anthropic", defaultDriver: "fake", baseUrl: "https://fixture.invalid", apiKey: "fixture-key" }] });
assert.equal(runner.resolveSessionOptions({ customProviderId: "shared" }).provider, "fake");
assert.equal(runner.resolveSessionOptions({ customProviderId: "shared", provider: "claude" }).provider, "claude");
assert.throws(() => runner.resolveSessionOptions({ customProviderId: "shared", provider: "codex" }), /协议不匹配/);
assert.equal(runner.resolveSessionOptions({ customProviderId: "shared" }, { existing: { provider: "claude", customProviderId: "shared" } }).provider, "claude");
const { prepareWorkerCommand } = await moduleAt("core/launch-context.mjs");
const prepared = await prepareWorkerCommand(registry.getAdapter("fake"), { provider: "fake", prompt: "fixture", cwd: root });
assert.equal(prepared.childEnv.FAKE_PREPARED, "yes");
const { createCliAuth } = await moduleAt("core/cli-auth.mjs");
assert.equal((await createCliAuth().inspect({ provider: "fake" })).auth.fake.loggedIn, true);
const { createIntegrations } = await moduleAt("core/integrations.mjs");
const integrations = createIntegrations();
assert.equal(integrations.getState().targets.fake.label, "Fixture Driver");
await integrations.toggle("fake", true);
const { createModelCatalog } = await moduleAt("core/models.mjs");
assert.equal((await createModelCatalog().refresh({ provider: "fake" })).catalog.fake.models[0].id, "fake-model");
const { createQuotaReader } = await moduleAt("core/quota.mjs");
createQuotaReader({ homes: [] }).inspect();
assert(calls.auth && calls.integration && calls.models && calls.quota);
const { server, validateSettingsUpdate, validateStartRequest, buildSingleDetail } = await moduleAt("monitor/server.mjs");
assert.throws(() => validateSettingsUpdate({ defaultProvider: "fake" }), /非法字段/);
assert.equal(validateStartRequest({ provider: "fake", prompt: "fixture", cwd: root }).provider, "fake");
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
try {
  const metadata = await (await fetch(`http://127.0.0.1:${port}/api/providers`)).json();
  assert.deepEqual(metadata.providers.map((provider) => provider.id), ["codex", "claude", "antigravity", "fake"]);
  assert(metadata.providers.some((provider) => provider.id === "fake" && provider.color === "#123456"));
  assert.equal(metadata.providers.find((provider) => provider.id === "antigravity").shortLabel, "Agy");
  assert.equal(metadata.providers.find((provider) => provider.id === "fake").shortLabel, undefined);
  assert(metadata.protocols.find((protocol) => protocol.id === "openai-chat").drivers.includes("fake"));
  assert(!JSON.stringify(metadata).includes("fixture-key"));
  const base = `http://127.0.0.1:${port}`;
  const page = await (await fetch(base)).text();
  const token = page.match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
  const commandFor = async (body) => {
    const response = await fetch(base + "/api/terminal-command", { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await commandFor({ action: "login", provider: "faux" })).command, "fake login");
  const session = await runner.startWorkerSession({ provider: "faux", prompt: "registry fixture", cwd: root, taskIntent: "analysis" });
  assert(session.ok, session.error);
  const deadline = Date.now() + 10000;
  while (store.readLiveState(session.sessionId)?.status !== "completed" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(store.readLiveState(session.sessionId).status, "completed");
  assert.equal(store.getSessionMeta(session.sessionId).usage.total, 11);
  store.upsertSessionMeta(session.sessionId, { nativeSessionId: "fixture-native" });
  await buildSingleDetail(session.sessionId);
  const takeover = await commandFor({ action: "takeover", sessionId: session.sessionId });
  assert(takeover.command.endsWith("&& fake resume 'fixture-native'"));
  assert(calls.preflight && calls.prepareEnv && calls.timeline);
} finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
const child = spawnSync(process.execPath, [join(project, "mcp/server.mjs")], {
  env: { ...process.env, AGENT_BRIDGE_ROLE: "", AGENT_BRIDGE_CALLER: "fake" }, encoding: "utf8",
  input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n", timeout: 10000,
});
assert.equal(child.status, 0, child.stderr);
const tools = JSON.parse(child.stdout.trim()).result.tools;
const dispatchProvider = tools.find((tool) => tool.name === "agent_start").inputSchema.properties.provider;
assert.equal(dispatchProvider.type, "string"); assert.deepEqual(dispatchProvider.enum, ["codex", "claude", "antigravity", "fake", "Shared Messages"]);
assert(dispatchProvider.description.includes("代理端名称"));
assert.deepEqual(tools.find((tool) => tool.name === "agent_list_sessions").inputSchema.properties.provider.enum, ["codex", "claude", "antigravity", "fake"]);
assert(tools.find((tool) => tool.name === "agent_start").description.includes("阻塞等待"));
console.log("PASS registry: one added file registers alias/catalog/defaults/settings/auth/integration/models/quota/preflight/env/timeline/worker/MCP schema");
