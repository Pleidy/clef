#!/usr/bin/env node
/** v9 migration/options/queue integration. Every CLI and state path is a temporary fixture. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-v9-data-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"),
  CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const reservation = createServer(); await new Promise((r) => reservation.listen(0, "127.0.0.1", r));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port); await new Promise((r) => reservation.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs");
const { validateSettingsUpdate, validateStartRequest, buildSingleDetail, server } = await import("../monitor/server.mjs");
const { PROVIDER_IDS, getAdapter, driversForProtocol } = await import("../adapters/index.mjs");
const { prepareWorkerCommand } = await import("../core/launch-context.mjs");
const agyCapabilities = (await import("../adapters/antigravity.mjs")).checkAgyVersion().capabilities;
const { normalizeModelProfiles } = await import("../core/model-profiles.mjs");
const profile = (id, alias, model, effort, fast = false, permissionMode = "auto") => ({ id, alias, model, effort, fast, permissionMode, guardrails: { enabled: true, text: `配置约束 ${alias}` } });
const presets = [profile("default", "默认", "fixture-default", "low"), profile("deep", "深度", "fixture-deep", "high"), profile("orchestrator", "编排模型", "fixture-orchestrator", "high", true, "accept-edits")];
const legacy = { providers: {
  codex: { enabled: true, standard: { model: "fixture-default", effort: "low" }, deep: { model: "fixture-default", effort: "low" }, permissionMode: "turbo", binPath: "/ignored", defaultCwd: "/ignored", guardrails: { enabled: true, text: "保留规则" } },
  claude: { enabled: true, build: { model: "sonnet", effort: "medium" }, plan: { model: "opus", effort: "high" }, permissionMode: "read-only", guardrails: { enabled: false, text: "旧规则" }, authMode: "oauth", proxyGuard: { enabled: false } },
  antigravity: { enabled: true, model: "gemini-fixture", effort: "medium", deep: { effort: "high" }, permissionMode: "turbo" },
}, customProviders: [{ id: "proxy", name: "opencodego", defaultDriver: "codex", protocol: "openai", baseUrl: "https://fixture.invalid", apiKey: "fixture-only-key", standard: { model: "proxy-model", effort: "" }, deep: { model: "", effort: "" }, guardrails: { enabled: true, text: "" }, models: ["proxy-model"] }] };
const migrated = store.normalizeSettings(legacy);
assert.equal(migrated.providers.codex.modelProfiles.length, 1);
for (const id of ["claude", "antigravity"]) assert.deepEqual(migrated.providers[id].modelProfiles.map((p) => [p.id, p.alias]), [["default", "默认"], ["deep", "深度"]]);
assert(migrated.providers.claude.modelProfiles.every((p) => p.permissionMode === "ask" && p.guardrails.text === "旧规则" && !p.guardrails.enabled));
for (const p of Object.values(migrated.providers)) { assert(!Object.hasOwn(p, "binPath")); assert(!Object.hasOwn(p, "defaultCwd")); }
assert.deepEqual(migrated.customProviders[0].modelProfiles.map((p) => [p.model, p.effort, p.permissionMode, p.guardrails.text]), [["proxy-model", "", "full-access", ""], ["", "", "full-access", ""]]);
assert.deepEqual(migrated.customProviders[0].models, [{ id: "proxy-model", label: "proxy-model", contextWindow: null, efforts: [] }]);
assert.equal(migrated.customProviders[0].enabled, true);
assert.deepEqual(store.normalizeSettings(migrated), migrated);
assert(store.normalizeSettings({ ...legacy, customProviders: [{ ...legacy.customProviders[0], modelProfiles: presets }] }).customProviders[0].modelProfiles.every((p) => p.fast === false));
assert(!JSON.stringify(store.sanitizeSettingsForPublic(migrated)).includes("fixture-only-key"));
const path = join(root, "migration.json"); writeFileSync(path, JSON.stringify(legacy));
store.readSettings(path); assert.equal(JSON.parse(readFileSync(path,"utf8")).permissionVersion,3); const before=readFileSync(path,"utf8");store.readSettings(path);assert.equal(readFileSync(path,"utf8"),before,"permission migration persists once, subsequent reads do not write");
console.log("PASS v9 migration: legacy tiers/top-level, shared constraints, independent proxy values/empty strings, model records, stable ids and idempotency");

let settings = store.writeSettings({ providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: true, modelProfiles: presets }])) });
const resolve = (input = {}, existing = null) => runner.resolveSessionOptions({ provider: "codex", ...input }, { settings, existing });
assert.equal(resolve({ modelProfile: " 编 排 模 型 " }).model, "fixture-orchestrator");
assert.equal(resolve({ modelProfile: "orchestrator", modelTier: "deep" }).modelProfileId, "orchestrator");
assert.equal(resolve({ modelTier: "deep" }).modelProfileId, "deep");
assert.equal(resolve({ modelTier: "standard" }).modelProfileId, "default");
assert.equal(resolve({}, { provider: "codex", taskMode: "plan", model: "legacy-model" }).modelTier, "deep");
assert.equal(resolve({ modelProfile: "编排模型", model: "", effort: "", fast: false }).fast, false);
assert.equal(resolve({ modelProfile: "编排模型", model: "", effort: "", fast: false }).model, "");
const prior = { provider: "codex", sessionRole: "master", ...resolve({ modelProfile: "编排模型" }), requestedModel: "override-model", requestedEffort: "max", permissionMode: "turbo" };
const edited = structuredClone(settings); edited.providers.codex.modelProfiles = [profile("default", "默认", "changed-default", "low")];
const retained = runner.resolveSessionOptions({}, { settings: edited, existing: prior });
assert.equal(retained.model, "override-model"); assert.equal(retained.effort, "max"); assert.equal(retained.fast, true); assert.equal(retained.permissionMode, "full-access"); assert.equal(retained.modelProfileId, "orchestrator");
assert.deepEqual(retained.guardrails, prior.guardrails);
assert.equal(runner.resolveSessionOptions({ modelTier: "deep" }, { settings: edited, existing: prior }).model, "changed-default");
assert.throws(() => resolve({ modelProfile: "不存在" }), /可用别名.*编排模型/);
assert.throws(() => validateSettingsUpdate({ providers: { codex: { modelProfiles: [presets[0], profile("a", "编排 模型", "", ""), profile("b", "编 排模型", "", "")] } } }), /别名/);
assert.throws(() => store.writeSettings({ providers: { codex: { modelProfiles: presets.slice(1) } } }), /默认/);
const custom = { ...migrated.customProviders[0], modelProfiles: [profile("default", "默认", "proxy-model", "", true, "accept-edits"), presets[2]] };
settings = store.writeSettings({ customProviders: [custom] });
assert(settings.customProviders[0].modelProfiles.every((p) => p.fast === false));
assert(JSON.parse(readFileSync(store.SETTINGS_FILE, "utf8")).customProviders[0].modelProfiles.every((p) => p.fast === false));
assert.equal(resolve({ customProviderId: "proxy", modelProfile: "编排模型", fast: true }).fast, false);
assert.equal(resolve({ fast: true }, { ...prior, customProviderId: "proxy", fast: true }).fast, false);
settings.providers.codex.modelProfiles[0].permissionMode = "read-only";
assert.equal(resolve({ customProviderId: "proxy" }).permissionMode, "ask");
settings.customProviders[0].enabled = false;
assert.throws(() => resolve({ customProviderId: "proxy" }), /尚未启用/);
assert.equal(resolve({}, { ...prior, customProviderId: "proxy" }).permissionMode, "full-access");
settings.customProviders[0].enabled = true;
assert.equal(resolve({ provider: "opencode", customProviderId: "proxy" }).provider, "opencode");
const independentNew = store.writeSettings({ providers: { codex: { enabled: true, permissionMode: "turbo" } },
  customProviders: [{ id: "new-proxy", name: "新建代理端", protocol: "openai-responses", defaultDriver: "codex", baseUrl: "https://fixture.invalid", apiKey: "fixture-new-proxy" }] }, join(root, "new-proxy.json"));
assert.equal(independentNew.customProviders[0].modelProfiles[0].permissionMode, "ask", "new proxy defaults do not inherit the driver permission");
console.log("PASS v9 resolver: alias/tier precedence, explicit empty/false, profile reset, immutable resume, enabled state and alternate compatible drivers");

const proxyId = "11111111-1111-4111-8111-111111111111";
const namedProxy = { ...custom, id: proxyId, name: "ocgo" };
const proxySettings = store.normalizeSettings({ ...settings, customProviders: [namedProxy,
  { ...custom, id: "id-name-collision", name: proxyId, defaultDriver: "opencode" },
  { ...custom, id: "disabled-proxy", name: "暂停代理", enabled: false },
  { ...custom, id: "direct-proxy", name: "直连代理", runMode: "direct" },
] });
const resolveProxy = (input, options = {}) => runner.resolveSessionOptions(input, { settings: proxySettings, ...options });
const noProxySecrets = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  assert(!text.includes(namedProxy.apiKey)); assert(!text.includes('"apiKey"'));
};
for (const value of ["ocgo", " O c G O\t", proxyId]) {
  const resolved = resolveProxy({ customProviderId: value });
  assert.equal(resolved.customProviderId, proxyId); assert.equal(resolved.provider, "codex");
  noProxySecrets(resolved);
}
assert.equal(resolveProxy({ provider: " O c G O " }).customProviderId, proxyId);
assert.equal(resolveProxy({ provider: "ocgo" }).provider, "codex");
const officialCollision = { ...proxySettings, customProviders: [...proxySettings.customProviders,
  { ...namedProxy, id: "official-name", name: "codex" }, { ...namedProxy, id: "official-alias", name: "agy" }] };
assert.equal(runner.resolveSessionOptions({ provider: "Codex" }, { settings: officialCollision }).customProviderId, "");
const officialAlias = runner.resolveSessionOptions({ provider: " AGY " }, { settings: officialCollision });
assert.equal(officialAlias.provider, "antigravity"); assert.equal(officialAlias.customProviderId, "");
const duplicateSettings = { ...proxySettings, customProviders: [...proxySettings.customProviders, { ...namedProxy, id: "duplicate-name", name: " O C G O " }] };
assert.equal(runner.resolveSessionOptions({ customProviderId: proxyId }, { settings: duplicateSettings }).customProviderId, proxyId);
for (const input of [{ customProviderId: "ocgo" }, { provider: "ocgo" }]) assert.throws(() => runner.resolveSessionOptions(input, { settings: duplicateSettings }), (error) => {
  assert.match(error.message, /名称.*重复/); assert(error.message.includes(proxyId) && error.message.includes("duplicate-name")); noProxySecrets(error.message); return true;
});
for (const input of [{ customProviderId: "missing" }, { provider: "missing" }, { customProviderId: " 暂 停 代 理 " }, { provider: "暂停代理" }]) assert.throws(() => resolveProxy(input), (error) => {
  assert.match(error.message, /可用代理端：ocgo（Codex 驱动）/);
  if (JSON.stringify(input).includes("missing")) assert.match(error.message, /找不到/);
  else assert.match(error.message, /尚未启用/);
  assert(!error.message.split("可用代理端：")[1].includes("暂停代理")); noProxySecrets(error.message); return true;
});
assert.equal(resolveProxy({ customProviderId: "暂停代理" }, { existing: { ...prior, customProviderId: "disabled-proxy" } }).customProviderId, "disabled-proxy");
for (const input of [{ modelProfile: " O c G O " }, { model_profile: "ocgo" }]) assert.throws(() => resolveProxy({ provider: "codex", ...input }), (error) => {
  assert.match(error.message, /可用别名.*编排模型/); assert.match(error.message, /ocgo.*代理端名称.*custom_provider_id 或 provider/); noProxySecrets(error.message); return true;
});
for (const input of [{ customProviderId: "直连代理" }, { provider: "直连代理" }]) {
  assert.throws(() => resolveProxy(input), /直接 API 仅支持/);
  const request = validateStartRequest({ ...input, prompt: "fixture direct routing" }, proxySettings);
  assert.equal(request.provider, "direct"); assert.equal(request.customProviderId, "direct-proxy");
}
for (const input of [{ customProviderId: " O c G O " }, { provider: "ocgo" }, { customProviderId: proxyId }]) {
  const request = validateStartRequest({ ...input, prompt: "fixture proxy routing", cwd: root }, proxySettings);
  assert.equal(request.provider, "codex"); assert.equal(request.customProviderId, proxyId); noProxySecrets(request);
}
console.log("PASS v9 proxy identity: id/name precedence, whitespace/case, official alias priority, duplicate conflicts, disabled/resume, direct routing, profile hints and secret-free errors");

const codexAdapter = await import("../adapters/codex.mjs");
const sourceHome = process.env.CODEX_HOME;
mkdirSync(join(sourceHome, "cache", "codex_apps_tools"), { recursive: true });
mkdirSync(join(sourceHome, "skills"), { recursive: true });
mkdirSync(join(sourceHome, "plugins"), { recursive: true });
writeFileSync(join(sourceHome, "auth.json"), '{"fixture":"account-only"}');
const sourceConfig = '[features]\napps = true\n[mcp_servers.personal]\ncommand = "user-tool"\n[plugins."personal@local"]\nenabled = true\n';
writeFileSync(join(sourceHome, "config.toml"), sourceConfig);
writeFileSync(join(sourceHome, "skills", "portable.md"), "portable skill");
for (const mode of ["new", "resume", "fork"]) {
  const spec = codexAdapter.buildCommand({ mode, nativeSessionId: "api-home-fixture", cwd: root, customProvider: namedProxy, model: "fixture-model", prompt: "fixture" });
  assert.equal(spec.env.CODEX_HOME, codexAdapter.API_KEY_CODEX_HOME);
  assert(spec.args.includes("features.apps=false"));
  const home = spec.env.CODEX_HOME, config = readFileSync(join(home, "config.toml"), "utf8");
  assert(config.includes("apps = false") && !config.includes("apps = true"));
  assert(config.includes("mcp_servers.personal") && config.includes('plugins."personal@local"'));
  assert.equal(readFileSync(join(home, "skills", "portable.md"), "utf8"), "portable skill");
  assert(existsSync(join(home, "plugins")));
  assert(!existsSync(join(home, "auth.json")) && !existsSync(join(home, "cache", "codex_apps_tools")));
  const native = (await import("../core/session-protocols.mjs")).persistentCommand("codex", spec, root, { permissionMode: "auto" });
  assert(native.args.includes("features.apps=false")); assert.equal(native.env.CODEX_HOME, home);
}
const official = codexAdapter.buildCommand({ cwd: root, prompt: "fixture" });
assert.equal(official.env.CODEX_HOME, codexAdapter.BRIDGE_CODEX_HOME);
assert(!official.args.includes("features.apps=false"));
assert.equal(readFileSync(join(sourceHome, "config.toml"), "utf8"), sourceConfig);
assert(existsSync(join(official.env.CODEX_HOME, "auth.json")));
const rolloutDir = join(codexAdapter.BRIDGE_CODEX_HOME, "sessions", "fixture"); mkdirSync(rolloutDir, { recursive: true });
const oldRollout = join(rolloutDir, "rollout-api-home-fixture.jsonl"); writeFileSync(oldRollout, '{"type":"session_meta"}\n');
codexAdapter.buildCommand({ mode: "resume", nativeSessionId: "api-home-fixture", cwd: root, customProvider: namedProxy, model: "fixture-model", prompt: "fixture" });
const rolloutFile = join(codexAdapter.API_KEY_CODEX_HOME, "sessions", "fixture", "rollout-api-home-fixture.jsonl");
assert.equal(readFileSync(rolloutFile, "utf8"), readFileSync(oldRollout, "utf8"));
assert.equal(codexAdapter.findCodexRolloutPath("api-home-fixture"), rolloutFile);
assert(codexAdapter.takeoverCommand("api-home-fixture", root).includes(codexAdapter.API_KEY_CODEX_HOME));
assert((await import("../core/codex-lock.mjs")).codexHomes().includes(codexAdapter.API_KEY_CODEX_HOME));
store.upsertSessionMeta("api-home-fixture", { provider: "codex", nativeSessionId: "api-home-fixture", cwd: root, status: "completed" });
assert(store.deleteBridgeSession("api-home-fixture")); assert(!existsSync(rolloutFile));
console.log("PASS API Codex home disables Apps and omits ChatGPT auth/cache, retains user MCP/skills/plugins; official login, app-server, native history/takeover/deletion stay consistent");

for (const provider of PROVIDER_IDS) {
  for (const fast of [false, true]) {
    for (const mode of provider === "codex" ? ["new", "resume", "fork"] : ["new", "resume"]) {
      const result = await prepareWorkerCommand(getAdapter(provider), { provider, fast, mode, role: "worker", permissionMode: "auto", model: "fixture-model", effort: "high", cwd: root, nativeSessionId: "fixture-native", prompt: "fixture" }, {
        settingsReader: () => settings, parentEnv: { PATH: process.env.PATH }, checkSettingsMode() {},
        run: async () => ({ stdout: provider === "opencode" ? "1.2.9" : provider === "dsh" ? "0.2.2-rc.5" : '{"loggedIn":true,"authMethod":"claude.ai"}' }), proxyCheck: async () => ({ env: {} }),
      });
      if (provider === "codex") assert(result.cmdSpec.args.includes(`service_tier="${fast ? "fast" : "default"}"`));
      if (provider === "claude") {
        const config = JSON.parse(result.cmdSpec.args[result.cmdSpec.args.indexOf("--settings") + 1]);
        assert.equal(config.fastMode, fast);
      }
      if (provider === "dsh") {
        const patch = JSON.parse(readFileSync(result.cmdSpec.args[result.cmdSpec.args.indexOf("--patch") + 1], "utf8"));
        assert.equal(patch.find((p) => p.id === "session-log-deepseek").config.enabled, false);
        assert.equal(patch.find((p) => p.id === "session-telemetry-otel").config.mode, "DISABLED");
      }
    }
  }
}
for (const authMode of ["oauth", "native_env"]) {
  const config = { providers: { claude: { ...settings.providers.claude, authMode, proxyGuard: { enabled: true, proxyUrl: "http://127.0.0.1:7897", allowedRegions: [], blockedRegions: [] } } }, customProviders: [custom] };
  for (const customProviderId of ["", "proxy"]) {
    const proxy = { ...custom, protocol: "anthropic", defaultDriver: "claude" }; config.customProviders = [proxy];
    const result = await prepareWorkerCommand(getAdapter("claude"), { provider: "claude", mode: "new", fast: true, cwd: root, model: "fixture-model", prompt: "fixture", customProviderId }, { settingsReader: () => config, parentEnv: {}, checkSettingsMode() {}, run: async () => ({ stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' }), proxyCheck: async () => ({ env: { HTTPS_PROXY: "http://127.0.0.1:7897" } }) });
    const json = JSON.parse(result.cmdSpec.args[result.cmdSpec.args.indexOf("--settings") + 1]); assert.equal(json.fastMode, !customProviderId); assert.equal(json.env.HTTPS_PROXY, customProviderId ? undefined : "http://127.0.0.1:7897");
    if (customProviderId || authMode === "oauth") assert.equal(typeof json.apiKeyHelper, "string");
    assert(!JSON.stringify(result.cmdSpec.args).includes("fixture-only-key"));
  }
}
console.log("PASS v9 argv/config: six fake drivers, Codex new/resume/fork fast/default, merged Claude fastMode/auth/proxy, no secret argv");

// Keep the resolved configuration and argv/env fingerprint together for every driver/route.
const snapshots = {}, { APP_ROOT } = await import("../core/store-base.mjs");
const cases = { default: {}, standard: { modelTier: "standard" }, deep: { modelTier: "deep" },
  alias: { modelProfile: "编 排 模 型" }, profileWins: { modelProfile: "编排模型", modelTier: "standard" },
  override: { modelProfile: "编排模型", model: "explicit-model", effort: "low", permissionMode: "turbo", fast: false } };
for (const provider of PROVIDER_IDS) {
  const protocol = provider === "claude" ? "anthropic" : "openai-responses";
  for (const route of ["native", ...(driversForProtocol(protocol).includes(provider) ? ["proxy"] : [])]) {
    const cfg = store.normalizeSettings({ providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: true, modelProfiles: presets }])),
      customProviders: [{ ...custom, protocol, defaultDriver: provider, modelProfiles: presets }] });
    for (const [name, input] of Object.entries(cases)) {
      const resolved = runner.resolveSessionOptions({ provider, ...(route === "proxy" ? { customProviderId: "proxy" } : {}), ...input }, { settings: cfg });
      const prepared = await prepareWorkerCommand(getAdapter(provider), { ...resolved, capabilities: agyCapabilities, mode: "new", sessionId: "fixture-snapshot", cwd: root, prompt: "fixture snapshot" }, {
        settingsReader: () => cfg, parentEnv: { PATH: "/fixture/bin" }, checkSettingsMode() {}, proxyCheck: async () => ({ env: {} }),
        run: async () => ({ stdout: provider === "opencode" ? "1.2.9" : provider === "dsh" ? "0.2.2-rc.5" : '{"loggedIn":true,"authMethod":"claude.ai"}' }),
      });
      if (route === "proxy") {
        assert.equal(resolved.fast, false);
        if (provider === "codex") assert(!prepared.cmdSpec.args.some((arg) => arg.startsWith("service_tier=")));
        if (provider === "claude") assert.equal(JSON.parse(prepared.cmdSpec.args[prepared.cmdSpec.args.indexOf("--settings") + 1]).fastMode, false);
      }
      const payload = JSON.stringify({ cmdSpec: { ...prepared.cmdSpec, bin: "$BIN" }, childEnv: prepared.childEnv })
        .replaceAll(root, "$ROOT").replaceAll(process.execPath, "$NODE").replaceAll(APP_ROOT, "$APP_ROOT").replace(/worker-claude-[a-f0-9]{12}-mcp/g, "worker-claude-$CWD-mcp");
      snapshots[`${provider}/${route}/${name}`] = { profile: resolved.modelProfileId, model: resolved.model, effort: resolved.effort,
        permissionMode: resolved.permissionMode, fast: resolved.fast, argvEnvSha256: createHash("sha256").update(payload).digest("hex") };
    }
  }
}
const snapshotFile = new URL("./fixtures/provider-v9-options.json", import.meta.url);
if (process.argv.includes("--record-fixtures")) {
  const previous = JSON.parse(readFileSync(snapshotFile, "utf8"));
  for (const [key, value] of Object.entries(snapshots)) if (key.includes("/native/")) assert.deepEqual(value, previous[key], key);
  writeFileSync(snapshotFile, JSON.stringify(snapshots, null, 2) + "\n");
}
assert.deepEqual(snapshots, JSON.parse(readFileSync(snapshotFile, "utf8")));
console.log(`PASS v9 argv/env snapshots: ${Object.keys(snapshots).length} native/proxy cases across six drivers`);

await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const lines = () => existsSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl")) ? readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
const until = async (fn, label) => { const end = Date.now() + 45000; while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 40)); } throw new Error(label); };
const completed = (id) => until(() => store.readLiveState(id)?.status === "completed", `finish ${id}`);
try {
  store.writeSettings({ providers: { codex: { modelProfiles: presets } } });
  const started = await runner.startWorkerSession({ provider: "codex", role: "master", cwd: root, prompt: "FIXTURE_GATE v9 参数队列", modelProfile: "编排模型" }); assert(started.ok, started.error);
  await until(() => store.readLiveState(started.sessionId)?.status === "running", "initial running");
  await runner.queueSessionMessage({ sessionId: started.sessionId, prompt: "参数相同第一条", modelProfile: "默认", fast: false });
  await runner.queueSessionMessage({ sessionId: started.sessionId, prompt: "参数相同第二条", modelProfile: "默认", fast: false });
  await runner.queueSessionMessage({ sessionId: started.sessionId, prompt: "参数不同第三条", modelProfile: "编排模型", model: "queued-override", effort: "high", permissionMode: "turbo", fast: true });
  const queue = store.readQueuedMessages(started.sessionId); assert(queue.every((q) => q.options && typeof q.options.fast === "boolean"));
  store.writeSettings({ providers: { codex: { modelProfiles: [presets[0]] } } });
  writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${started.sessionId}.release`), "go");
  await until(() => lines().filter((x) => x.session === started.sessionId).length === 3 && store.readLiveState(started.sessionId)?.status === "completed", "ordered snapshots");
  const calls = lines().filter((x) => x.session === started.sessionId);
  assert(calls[1].prompt.includes("参数相同第一条\n\n参数相同第二条")); assert(!calls[1].prompt.includes("第三条"));
  assert(calls[1].args.includes('service_tier="default"')); assert(calls[2].args.includes('service_tier="fast"')); assert(calls[2].args.includes("queued-override"));
  const meta = store.getSessionMeta(started.sessionId); assert.equal(meta.modelProfileId, "orchestrator"); assert.equal(meta.requestedModel, "queued-override"); assert.equal(meta.fast, true);
  const detail = (await buildSingleDetail(started.sessionId)).session;
  assert.equal(detail.modelProfileId, "orchestrator"); assert.equal(detail.fast, true);
  assert.equal(detail.turns.at(-1).fast, true); assert.equal(detail.turns.at(-1).modelProfileId, "orchestrator");
  const events = readFileSync(store.eventsPath(started.sessionId), "utf8").split("\n").filter(Boolean).map(JSON.parse).filter((e) => e.type === "turn_start");
  assert.equal(events.at(-1).modelProfileId, "orchestrator"); assert.equal(events.at(-1).permissionMode, "full-access"); assert.equal(events.at(-1).fast, true);
  const immediate = await runner.startWorkerSession({ provider: "codex", role: "master", cwd: root, prompt: "FIXTURE_GATE v9 立即重发" }); assert(immediate.ok, immediate.error);
  await until(() => store.readLiveState(immediate.sessionId)?.status === "running", "immediate running");
  await runner.queueSessionMessage({ sessionId: immediate.sessionId, prompt: "立即重发新参数", immediate: true, model: "immediate-model", effort: "high", permissionMode: "turbo", fast: true });
  await until(() => lines().filter((x) => x.session === immediate.sessionId).length === 2 && store.readLiveState(immediate.sessionId)?.status === "completed", "immediate snapshot");
  assert(lines().filter((x) => x.session === immediate.sessionId).at(-1).args.includes("immediate-model"));
  const old = await runner.startWorkerSession({ provider: "codex", role: "master", cwd: root, prompt: "FIXTURE_GATE v9 旧队列", model: "legacy-model", fast: false }); assert(old.ok, old.error);
  await until(() => store.readLiveState(old.sessionId)?.status === "running", "legacy running");
  store.enqueueMessage(old.sessionId, { prompt: "没有参数的旧队列" });
  writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${old.sessionId}.release`), "go");
  await until(() => lines().filter((x) => x.session === old.sessionId).length === 2 && store.readLiveState(old.sessionId)?.status === "completed", "legacy continuation");
  assert(lines().filter((x) => x.session === old.sessionId).at(-1).args.includes("legacy-model"));
  store.writeSettings({ providers: { codex: { modelProfiles: presets } } });
  const batch = await runner.startBatch({ provider: "codex", cwd: root, taskIntent: "analysis", modelTier: "standard", modelProfile: "编排模型", fast: true, maxParallel: 2, tasks: [{ prompt: "批次默认参数" }, { prompt: "任务级参数覆盖", modelTier: "standard", model: "task-model", fast: false }, { prompt: "旧任务档位覆盖批次档位", taskMode: "plan" }] });
  assert(batch.ok, batch.error);
  await until(() => store.readJsonSafe(store.batchPath(batch.batch.id)).tasks.every((t) => ["done", "completed"].includes(t.state)), "batch snapshots");
  const tasks = store.readJsonSafe(store.batchPath(batch.batch.id)).tasks;
  assert.equal(tasks[0].modelProfileId, "orchestrator"); assert.equal(tasks[0].fast, true); assert.equal(tasks[1].modelProfileId, "default"); assert.equal(tasks[1].fast, false);
  assert.equal(tasks[2].modelProfileId, "deep");
  assert(lines().find((x) => x.session === tasks[1].sessionId).args.includes("task-model"));
  const proxySnapshot = { ...runner.resolveSessionOptions({ provider: "codex", customProviderId: "proxy", modelProfile: "编排模型" }), fast: true };
  const cachedProxy = await runner.startWorkerSession({ provider: "codex", cwd: root, prompt: "旧代理端参数快照", sessionOptions: proxySnapshot }); assert(cachedProxy.ok, cachedProxy.error);
  await completed(cachedProxy.sessionId);
  assert.equal(store.getSessionMeta(cachedProxy.sessionId).fast, false);
  assert(!lines().find((x) => x.session === cachedProxy.sessionId).args.some((arg) => arg.startsWith("service_tier=")));
  console.log("PASS v9 fake process/API: queue snapshot/coalescing/order, deleted profiles, old text queue/proxy snapshots, immediate resend, batch overrides and turn metadata");

  store.writeSettings(proxySettings);
  const dispatchEnv = { AGENT_BRIDGE_ROLE: "", AGENT_BRIDGE_MASTER_SESSION: "", AGENT_BRIDGE_CALLER: "cli", CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", CLEF_READ_ONLY: "0" };
  const client = mcpClient(dispatchEnv);
  const canonicalProxySession = async (id) => {
    await completed(id);
    const meta = store.getSessionMeta(id);
    assert.equal(meta.customProviderId, proxyId); assert.equal(meta.provider, "codex");
    assert(!lines().find((x) => x.session === id).args.some((arg) => arg.startsWith("service_tier=")));
  };
  try {
    const schema = (await client.request("tools/list")).tools;
    for (const name of ["agent_start", "agent_run", "agent_review", "agent_batch"]) {
      const properties = schema.find((t) => t.name === name).inputSchema.properties;
      assert.equal(properties.provider.type, "string"); assert(properties.provider.enum.includes("codex") && properties.provider.enum.includes("ocgo"), "dispatch enum lists enabled proxy names");
      assert.match(properties.custom_provider_id.description, /id 或名称（优先 id）/);
    }
    assert.match(schema.find((t) => t.name === "agent_reply").inputSchema.properties.custom_provider_id.description, /id 或名称/);
    assert.match(schema.find((t) => t.name === "agent_batch").inputSchema.properties.tasks.items.properties.custom_provider_id.description, /id 或名称/);
    const listResult = await client.call("agent_list_sessions", {}); noProxySecrets(listResult);
    const discovered = JSON.parse(toolText(listResult)); assert(discovered.modelProfiles);
    assert.deepEqual(discovered.proxies, proxySettings.customProviders.map((p) => ({ id: p.id, name: p.name, driver: p.defaultDriver, enabled: p.enabled, models: p.models.map((m) => m.id) })));
    const callProxy = async (tool, args) => {
      const result = await client.call(tool, { prompt: "fixture proxy name dispatch", cwd: root, task_intent: "analysis", ...args });
      noProxySecrets(result); assert(!result.isError, toolText(result));
      const id = toolText(result).match(/^session_id: (\S+)/m)[1]; await canonicalProxySession(id); return id;
    };
    const mcpStarted = await callProxy("agent_start", { custom_provider_id: "ocgo" });
    await callProxy("agent_run", { provider: " O c G O " });
    await callProxy("agent_reply", { session_id: mcpStarted, custom_provider_id: " O C G O " });
    await callProxy("agent_review", { custom_provider_id: proxyId, background: true });
    const batchResult = await client.call("agent_batch", { cwd: root, task_intent: "analysis", tasks: [
      { prompt: "fixture proxy by name", custom_provider_id: " o c g o " },
      { prompt: "fixture proxy provider alias", provider: "ocgo" },
    ] });
    noProxySecrets(batchResult); assert(!batchResult.isError, toolText(batchResult));
    const ids = [...toolText(batchResult).matchAll(/session_id: (\S+)/g)].map((m) => m[1]); assert.equal(ids.length, 2);
    for (const id of ids) await canonicalProxySession(id);
    for (const [args, pattern] of [[{ custom_provider_id: "missing" }, /可用代理端：ocgo（Codex 驱动）/],
      [{ custom_provider_id: "暂停代理" }, /尚未启用.*可用代理端：ocgo/],
      [{ model_profile: "ocgo" }, /custom_provider_id 或 provider/]]) {
      const result = await client.call("agent_start", { cwd: root, prompt: "fixture proxy error", ...args });
      assert(result.isError); assert.match(toolText(result), pattern); noProxySecrets(result);
    }
    store.writeSettings(duplicateSettings);
    const duplicate = await client.call("agent_start", { cwd: root, prompt: "fixture duplicate", custom_provider_id: "ocgo" });
    assert(duplicate.isError); assert.match(toolText(duplicate), /名称.*重复.*duplicate-name/); noProxySecrets(duplicate);
  } finally { client.close(); store.writeSettings(proxySettings); }

  const cli = spawn(process.execPath, [join(store.APP_ROOT, "cli.mjs"), "start", "--custom-provider-id", " O c G O ", "--cwd", root, "--prompt", "fixture CLI proxy name", "--task-intent", "analysis", "--sync"], { env: { ...process.env, ...dispatchEnv }, stdio: ["ignore", "pipe", "pipe"] });
  let cliOutput = "", cliError = "";
  cli.stdout.on("data", (data) => { cliOutput += data; }); cli.stderr.on("data", (data) => { cliError += data; });
  const cliCode = await new Promise((resolve, reject) => { cli.once("error", reject); cli.once("exit", resolve); });
  assert.equal(cliCode, 0, cliError); noProxySecrets(cliOutput); await canonicalProxySession(JSON.parse(cliOutput).sessionId);

  const base = `http://127.0.0.1:${server.address().port}`, token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
  const post = async (path, body) => {
    const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) });
    const result = await response.json(); noProxySecrets(result); return result;
  };
  let httpSession;
  for (const input of [{ customProviderId: " O c G O " }, { provider: "ocgo" }]) {
    const result = await post("/api/start", { ...input, cwd: root, prompt: "fixture HTTP proxy name", asMaster: false, taskIntent: "analysis" });
    assert(result.ok, result.error); httpSession = result.sessionId; await canonicalProxySession(httpSession);
  }
  store.writeSettings({ customProviders: proxySettings.customProviders.map((p) => ({ ...p, enabled: p.id === proxyId ? false : p.enabled })) });
  const disabledStart = await post("/api/start", { provider: "ocgo", cwd: root, prompt: "fixture disabled proxy" });
  assert(!disabledStart.ok); assert.match(disabledStart.error, /尚未启用.*可用代理端/);
  const resumed = await post("/api/reply", { id: httpSession, customProviderId: " O C G O ", prompt: "fixture disabled proxy resume" });
  assert(resumed.ok, resumed.error); await canonicalProxySession(httpSession);
  console.log("PASS v9 proxy entry points: MCP start/run/reply/review/batch, secret-free discovery/errors, CLI name, HTTP start/reply, disabled continuation and canonical IDs");
} finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
