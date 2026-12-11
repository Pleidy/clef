#!/usr/bin/env node
/** Provider protocol/default-driver migration uses only a temporary home. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { installFakeClis } from "./fixtures/environment.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-provider-migration-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const store = await import("../core/store.mjs");
const { driversForProtocol } = await import("../adapters/index.mjs");
const { resolveSessionOptions } = await import("../core/runner.mjs");
const reserve = createServer();
await new Promise((resolve) => reserve.listen(0, "127.0.0.1", resolve));
const port = reserve.address().port;
await new Promise((resolve) => reserve.close(resolve));
process.env.AGENT_BRIDGE_PORT = String(port);
const { server, validateSettingsUpdate } = await import("../monitor/server.mjs");
mkdirSync(store.STATE_DIR, { recursive: true });
store.atomicWriteJson(store.SETTINGS_FILE, { defaultProvider: "claude", providers: { codex: { model: "legacy-model", effort: "high" } }, customProviders: [
  { id: "legacy-openai", name: "Legacy", protocol: "openai", baseUrl: "https://fixture.invalid", apiKey: "fixture-key", model: "legacy-custom" },
  { id: "messages", name: "Messages", protocol: "anthropic", baseUrl: "https://messages.invalid", apiKey: "fixture-key" },
] });
let settings = store.readSettings();
assert.deepEqual(settings.customProviders.map(p => p.network), [{mode:'system'},{mode:'system'}]);
assert.equal(settings.customProviders[0].protocol, "openai-responses");
assert.equal(settings.customProviders[0].defaultDriver, "codex");
assert.equal(settings.customProviders[1].defaultDriver, "claude");
assert(!Object.hasOwn(settings, "defaultProvider"));
assert(!Object.hasOwn(JSON.parse(readFileSync(store.SETTINGS_FILE, "utf8")), "defaultProvider"));
assert.equal(settings.providers.codex.modelProfiles[0].model, "legacy-model");
assert.equal(settings.providers.codex.modelProfiles[0].effort, "high");
assert.equal(resolveSessionOptions({ customProviderId: "legacy-openai" }).provider, "codex");
settings = store.writeSettings({});
const persisted = JSON.parse(readFileSync(store.SETTINGS_FILE, "utf8"));
assert.equal(persisted.customProviders[0].protocol, "openai-responses");
assert.equal(persisted.customProviders[1].defaultDriver, "claude");
assert.deepEqual(driversForProtocol("openai-responses"), ["codex", "opencode", "pi", "dsh"]);
assert.deepEqual(driversForProtocol("anthropic"), ["claude", "opencode", "pi", "dsh"]);
assert.deepEqual(driversForProtocol("openai-chat"), ["opencode", "pi", "dsh"]);
const patch = validateSettingsUpdate({ customProviders: [...settings.customProviders, {
  id: "chat", name: "Chat compatible", protocol: "openai-chat", baseUrl: "https://chat.invalid", apiKey: "", models: ["chat-model"], defaultDriver: "",
}] });
settings = store.writeSettings(patch);
assert.equal(settings.customProviders.at(-1).protocol, "openai-chat");
assert.equal(settings.customProviders.at(-1).defaultDriver, "");
assert.throws(() => resolveSessionOptions({ customProviderId: "chat" }), /Clef 设置 → 执行端中开启/);
assert(!JSON.stringify(store.sanitizeSettingsForPublic(settings)).includes("fixture-key"));
assert.equal(store.normalizeProviderBaseUrl("https://chat.invalid", "openai-chat"), "https://chat.invalid/v1");
console.log("PASS provider migration: openai to responses; legacy defaultDriver; persisted migration; descriptor defaults; chat resolves a compatible driver");

for (const protocol of ["anthropic", "openai-responses", "openai-chat"]) {
  assert.throws(() => validateSettingsUpdate({ customProviders: [{ id: "invalid", name: "Invalid", protocol, defaultDriver: "antigravity", baseUrl: "https://fixture.invalid" }] }), /协议不匹配/);
}
assert.throws(() => store.writeSettings({ customProviders: [{ id: "invalid", name: "Invalid", protocol: "anthropic", defaultDriver: "codex", baseUrl: "https://fixture.invalid" }] }), /协议不匹配/);
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
try {
  const base = `http://127.0.0.1:${port}`;
  const metadata = await (await fetch(base + "/api/providers")).json();
  assert.deepEqual(metadata.protocols.map((protocol) => protocol.id), ["anthropic", "openai-responses", "openai-chat"]);
  assert.deepEqual(metadata.templates, [], "add provider no longer starts with template selection");
  assert(settings.customProviders.every((provider) => provider.runMode === "cli"), "legacy profiles keep CLI mode");
  const token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
  const response = await fetch(base + "/api/settings", { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify({ customProviders: settings.customProviders }) });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.warnings.length, 1);
  assert.equal((await (await fetch(base + "/api/settings")).json()).warnings.length, 1);
  assert.deepEqual(metadata.protocols.find((p) => p.id === "openai-chat").drivers, []);
  store.writeSettings({ providers: Object.fromEntries(["opencode", "pi", "dsh"].map((id) => [id, { enabled: true }])) });
  const enabled = await (await fetch(base + "/api/providers")).json();
  assert.deepEqual(enabled.protocols.find((p) => p.id === "openai-chat").drivers, ["opencode", "pi", "dsh"]);
} finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
console.log("PASS provider compatibility: stored and HTTP validation; chat has compatible drivers; incompatible defaults rejected");
const phaseOne = validateSettingsUpdate({ onboarding: { completedAt:123, integrationSkippedAt:100, promptedTargets:['codex'] }, customProviders:[{id:'phase-one',name:'cc-ocgo',protocol:'anthropic',baseUrl:'https://relay.example',defaultDriver:'claude',modelMap:{haiku:'flash',sonnet:'',opus:'pro'},network:{mode:'proxy',proxyUrl:'http://127.0.0.1:7897'}}] });
const saved = store.writeSettings(phaseOne);
assert.deepEqual([saved.onboarding,saved.customProviders[0].modelMap,saved.customProviders[0].network], [{completedAt:123,integrationSkippedAt:100,promptedTargets:['codex']},{haiku:'flash',sonnet:'',opus:'pro'},{mode:'proxy',proxyUrl:'http://127.0.0.1:7897'}]);
console.log('PASS onboarding, Anthropic model map and provider network survive validated settings roundtrip');
