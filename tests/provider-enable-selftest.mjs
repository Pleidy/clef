#!/usr/bin/env node
/** Per-driver state and registered installer lifecycle; no network or real installs. */
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { installFakeClis } from "./fixtures/environment.mjs";

const root = mkdtempSync(join(tmpdir(), "clef-provider-enable-"));
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLEF_UPDATER_DISABLED: "1" });
const socket = createServer(); await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(socket.address().port); await new Promise((resolve) => socket.close(resolve));
const store = await import("../core/store.mjs");
const { PROVIDER_IDS, visibleProviderIds } = await import("../adapters/index.mjs");
const { resolveSessionOptions, startWorkerSession, startBatch } = await import("../core/runner.mjs");
const { CLI_INSTALL } = await import("../core/cli-install.mjs");
const { createProviderInstaller } = await import("../core/provider-install.mjs");
const freshPath = join(root, "fresh.json");
assert(PROVIDER_IDS.every((id) => store.readSettings(freshPath).providers[id].enabled === false));
assert(!Object.hasOwn(store.readSettings(freshPath), "defaultProvider"));
assert(!existsSync(freshPath), "reading a new installation does not create an enabled legacy file");
const legacyPath = join(root, "legacy.json");
writeFileSync(legacyPath, JSON.stringify({ defaultProvider: "claude", providers: { codex: { model: "kept-model", permissionMode: "turbo" } }, customProviders: [
  { id: "kept", name: "Kept", protocol: "openai", baseUrl: "https://fixture.invalid", apiKey: "kept-key", model: "kept-custom" },
] }));
let migrated = store.readSettings(legacyPath);
assert.deepEqual(visibleProviderIds(migrated), ["codex", "claude", "antigravity"]);
assert.equal(migrated.providers.codex.modelProfiles[0].model, "kept-model"); assert.equal(migrated.providers.codex.modelProfiles[0].permissionMode, "full-access");
assert.equal(migrated.customProviders[0].apiKey, "kept-key"); assert(!Object.hasOwn(migrated, "defaultProvider"));
assert(!Object.hasOwn(JSON.parse(readFileSync(legacyPath)), "experimentalProviders"));
writeFileSync(legacyPath, JSON.stringify({ experimentalProviders: true, providers: {} }));
assert.deepEqual(visibleProviderIds(store.readSettings(legacyPath)), PROVIDER_IDS);
store.writeSettings({ providers: { pi: { enabled: false } } }, legacyPath);
assert.equal(store.readSettings(legacyPath).providers.pi.enabled, false, "migration is applied once");
writeFileSync(legacyPath, JSON.stringify({ experimentalProviders: true, providers: { codex: { enabled: false } } }));
assert.deepEqual(visibleProviderIds(store.readSettings(legacyPath)), [], "any existing per-driver field ends legacy migration");
console.log("PASS enable migration: fresh all-off, old stable/experimental intent, one-time persistence, models/permissions/custom secrets retained");

installFakeClis(root);
store.writeSettings({ providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: false }])) });
assert.throws(() => resolveSessionOptions({}), /在 Clef 设置 → 执行端中开启/);
assert.throws(() => resolveSessionOptions({ provider: "codex" }), /尚未启用/);
assert.equal(resolveSessionOptions({}, { existing: { provider: "codex", customProviderId: "" } }).provider, "codex");
assert.equal((await startWorkerSession({ provider: "codex", cwd: root, prompt: "disabled" })).ok, false);
assert.equal((await startBatch({ cwd: root, tasks: [{ provider: "codex", prompt: "disabled batch" }] })).ok, false);
store.writeSettings({ providers: { claude: { enabled: true } } });
assert(!Object.hasOwn(store.readSettings(), "defaultProvider"));
assert.equal(resolveSessionOptions({}).provider, "claude");
assert(!Object.hasOwn(store.writeSettings({ defaultProvider: "codex" }), "defaultProvider"));
store.writeSettings({ providers: { antigravity: { enabled: true } } });
store.writeSettings({ providers: { claude: { enabled: false } } });
assert(!Object.hasOwn(store.readSettings(), "defaultProvider")); assert.equal(resolveSessionOptions({}).provider, "antigravity");
assert.throws(() => store.writeSettings({ customProviders: [{ id: "disabled", name: "Disabled", protocol: "anthropic", defaultDriver: "claude" }] }), /未启用/);

const until = async (fn) => { const deadline = Date.now() + 10_000; while (!fn() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20)); assert(fn(), "fixture timed out"); };
// Run a real fake worker, then disable its driver and resume the same managed session.
const { server, validateSettingsUpdate } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
try {
  store.writeSettings({ providers: { codex: { enabled: true } } });
  const created = await startWorkerSession({ provider: "codex", cwd: root, prompt: "fixture complete", taskIntent: "analysis" });
  assert(created.ok, created.error); await until(() => store.readLiveState(created.sessionId)?.status === "completed");
  store.writeSettings({ providers: { codex: { enabled: false } } });
  const resumed = await startWorkerSession({ sessionId: created.sessionId, prompt: "fixture resume", taskIntent: "analysis" });
  assert(resumed.ok, resumed.error); await until(() => store.readLiveState(created.sessionId)?.status === "completed");
  assert.equal((await startWorkerSession({ sessionId: created.sessionId, fork: true, prompt: "disabled fork" })).ok, false);
  assert.throws(() => validateSettingsUpdate({ providers: { codex: { enabled: "yes" } } }), /布尔/);
  assert.throws(() => validateSettingsUpdate({ experimentalProviders: true }), /非法字段/);
  const base = `http://127.0.0.1:${server.address().port}`, token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
  const post = async (path, body) => { const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) }); return { response, data: await response.json() }; };
  const enabled = await post("/api/providers/enable", { provider: "codex", enabled: true }); assert.equal(enabled.response.status, 200); assert(enabled.data.enabled);
  assert.equal((await post("/api/providers/install-plan", { provider: "codex", methodId: "npm", action: "install", command: "echo unregistered" })).response.status, 400);
  assert.equal((await post("/api/providers/install", { provider: "codex", methodId: "not-registered", action: "install" })).response.status, 400);
  assert.equal((await (await fetch(base + "/api/providers/tasks")).json()).tasks.length, 0);
} finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
console.log("PASS enable sessions/API: disabled new/batch/fork rejected, managed resume allowed, registration-order fallback without a global default, enabled custom drivers, strict HTTP ID/field validation");

let status = { status: "missing", summary: "fixture missing", detail: "fixture", requirements: [], installSource: "npm" };
let envRefreshes = 0;
let clears = 0, resets = 0, npmQueries = 0, nodeVersion = "24.10.0";
const marker = join(root, "installed"), secret = "fixture-install-api-key";
const auth = { clearCache() { clears++; }, async inspect({ provider }) { return { auth: { [provider]: existsSync(marker) ? { ...status, status: "unauthenticated", summary: "fixture installed", version: "1.2.3" } : { ...status } } }; } };
const run = async (_bin, args, options) => {
  if (args[1].startsWith("npm view ")) { npmQueries++; assert(options.timeout > 0); throw new Error("offline fixture"); }
  if (["npm prefix -g", "brew --prefix"].includes(args[1])) return { stdout: "/fixture/prefix" };
  if (args[1].startsWith("command -v ")) return { stdout: "/fixture/tool" };
  assert.equal(args[1], "node -p process.versions.node"); return { stdout: nodeVersion };
};
const installer = createProviderInstaller({ auth, probeEnv: async (options) => { if (options?.refresh) envRefreshes++; }, resetIntegrations: () => resets++, run, env: { PATH: process.env.PATH, SHELL: "/bin/sh", INSTALL_API_KEY: secret } });
store.writeSettings({ providers: { codex: { enabled: false } } });
for (const state of ["missing", "version-unmet"]) {
  status.status = state; const result = await installer.enable({ provider: "codex", enabled: true });
  assert(!result.ok && !result.enabled); assert(result.installationHelp.includes("npm install"));
}
for (const state of ["unauthenticated", "warn", "ok"]) {
  status.status = state; const result = await installer.enable({ provider: "codex", enabled: true }); assert(result.ok && result.enabled);
  if (state === "unauthenticated") assert(result.authNotice);
  await installer.enable({ provider: "codex", enabled: false });
}
assert(clears > 0 && resets > 0);
await assert.rejects(installer.plan({ provider: "codex", methodId: "npm", action: "install", command: "echo bad" }), /非法字段/);
await assert.rejects(installer.plan({ provider: "codex", methodId: "arbitrary", action: "install" }), /无效/);
nodeVersion = "20.0.0";
for (const methodId of ["npm", "script"]) await assert.rejects(installer.plan({ provider: "pi", methodId, action: "install" }), /Node 前置依赖不满足/);
nodeVersion = "24.10.0"; status.status = "ok";
assert.equal((await installer.plan({ provider: "opencode", methodId: "script", action: "install" })).scriptRisk, true);
assert.equal((await installer.plan({ provider: "codex", methodId: "homebrew", action: "install" })).source, "homebrew");
await assert.rejects(installer.plan({ provider: "codex", methodId: "homebrew", action: "update" }), /检测到的安装来源不一致/);
status.installSource = "script";
await assert.rejects(installer.plan({ provider: "codex", methodId: "npm", action: "update" }), /检测到的安装来源不一致/);
status.installSource = "npm";
assert.equal((await installer.plan({ provider: "codex", methodId: "npm", action: "update" })).command, CLI_INSTALL.codex.commands.find((method) => method.id === "npm").updateCommand);
assert.equal((await installer.latest("codex")).message, "最新版暂未确认"); await installer.latest("codex"); assert.equal(npmQueries, 1);
await installer.latest("antigravity"); assert.equal(npmQueries, 1);
console.log("PASS enable/install planning: missing/version-unmet blocked, unauthenticated/warn allowed, registered IDs only, Node blocks all pi methods, source-matched registered updates, cached offline latest fallback");

const quote = (text) => "'" + text.replaceAll("'", "'\\''") + "'";
const method = CLI_INSTALL.codex.commands.find((item) => item.id === "script"), original = method.command;
const helper = join(root, "install-fixture.mjs");
writeFileSync(helper, `import { writeFileSync } from 'node:fs';
process.stdout.write('fixture output\\n');
process.stderr.write(process.env.INSTALL_API_KEY.slice(0, 9));
setTimeout(() => { process.stderr.write(process.env.INSTALL_API_KEY.slice(9) + '\\n'); writeFileSync(${JSON.stringify(marker)}, 'installed'); }, 40);
`);
try {
  method.command = `${quote(process.execPath)} ${quote(helper)}`;
  const task = await installer.start({ provider: "codex", methodId: "script", action: "install", enableAfter: true });
  await assert.rejects(installer.start({ provider: "codex", methodId: "script", action: "install" }), /进行中/);
  await until(() => installer.get(task.id).completedAtMs);
  const done = installer.get(task.id); assert(envRefreshes > 0, "install completion refreshes the login-shell cache"); assert.equal(done.state, "succeeded"); assert.equal(done.exitCode, 0);
  assert(done.log.includes("fixture output") && done.log.includes("[REDACTED]") && !done.log.includes(secret));
  assert(store.readSettings().providers.codex.enabled); assert.equal(done.auth.status, "unauthenticated");
  assert.equal(installer.list().at(-1).id, task.id, "reopening settings can read final logs");
  status = { ...status, status: "version-unmet", summary: "still too old", requirements: [] };
  const blockedAuth = { ...auth, async inspect({ provider }) { return { auth: { [provider]: status } }; } };
  const blockedInstaller = createProviderInstaller({ auth: blockedAuth, probeEnv: async () => {}, resetIntegrations() {}, run, env: { PATH: process.env.PATH, SHELL: "/bin/sh", INSTALL_API_KEY: secret } });
  store.writeSettings({ providers: { codex: { enabled: false } } });
  const bad = await blockedInstaller.start({ provider: "codex", methodId: "script", action: "install", enableAfter: true });
  await until(() => blockedInstaller.get(bad.id).completedAtMs); assert.equal(blockedInstaller.get(bad.id).state, "failed"); assert(!store.readSettings().providers.codex.enabled);
  const held = join(root, "held-fixture.mjs"); writeFileSync(held, "setInterval(() => {}, 1000);\n");
  method.command = `${quote(process.execPath)} ${quote(held)}`;
  const cancelled = await installer.start({ provider: "codex", methodId: "script", action: "install" });
  installer.cancel(cancelled.id); await until(() => installer.get(cancelled.id).completedAtMs); assert.equal(installer.get(cancelled.id).state, "cancelled");
  const fastTimeout = createProviderInstaller({ auth, probeEnv: async () => {}, resetIntegrations() {}, run, env: { PATH: process.env.PATH, SHELL: "/bin/sh" }, timeoutMs: 80 });
  const timed = await fastTimeout.start({ provider: "codex", methodId: "script", action: "install" });
  await until(() => fastTimeout.get(timed.id).completedAtMs); assert.equal(fastTimeout.get(timed.id).state, "timed-out");
  assert(!store.readSettings().providers.codex.enabled);
} finally { method.command = original; }
console.log("PASS install tasks: fake registered shell execution, streamed redacted logs, provider exclusivity, post-install probe and enable, incompatible success stays off, cancellation and timeout");
