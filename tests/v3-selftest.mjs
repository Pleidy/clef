#!/usr/bin/env node
// Runs in its own process with every bridge/native home redirected to fixtures.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import { dirname, join } from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { installFakeClis } from "./fixtures/environment.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-v3-test-"));
installFakeClis(root);
os.homedir = () => root;
syncBuiltinESMExports();
delete process.env.CODEX_HOME;
process.env.CLEF_HOME = join(root, ".clef");
process.env.CLEF_CODEX_HOME = join(root, ".clef/codex-home");
process.env.BRIDGE_CODEX_HOME = process.env.CLEF_CODEX_HOME;
const put = (file, data) => { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, data); };
const json = (file, data) => put(file, JSON.stringify(data));
const reservation = createNetServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
process.env.AGENT_BRIDGE_PORT = String(port);
process.env.CLEF_UPDATER_DISABLED = "1";

const { getDescriptor, PROVIDER_IDS, normalizeProvider } = await import("../adapters/index.mjs");
const store = await import("../core/store.mjs");
const { readSettings, writeSettings, sanitizeSettingsForPublic, SETTINGS_FILE, readSessionsIndex } = store;
const { resolveSessionOptions, startWorkerSession } = await import("../core/runner.mjs");
const codex = await import("../adapters/codex.mjs");
const claude = await import("../adapters/claude.mjs");
const agy = await import("../adapters/antigravity.mjs");
const { prepareWorkerCommand } = await import("../core/launch-context.mjs");
const { createModelCatalog, MODEL_CACHE_TTL_MS, readLimitedJson, modelsEndpoint } = await import("../core/models.mjs");
const { createProxyGuard, checkProxyTcp, validateProxyGuard } = await import("../core/proxy-guard.mjs");

// Structured question risk depends on the decision, independent of report prose.
const questionTag = (body, risk = "normal") => `<agent_bridge_question risk="${risk}">${typeof body === "string" ? body : JSON.stringify(body)}</agent_bridge_question>`;
assert.equal(store.classifyFinalMessageQuestion(`报告：已审计密钥与删除相关逻辑。\n${questionTag({ question: "使用哪种布局？", options: ["横向", "网格"], impact: "调整显示" })}`).riskLevel, "normal");
assert.equal(store.classifyFinalMessageQuestion(questionTag({ question: "继续哪一步？", options: ["继续", "rm -rf important"], impact: "执行所选操作" })).riskLevel, "high");
assert.equal(store.classifyFinalMessageQuestion(questionTag({ question: "继续？", risk: "normal" }, "high")).riskLevel, "high");
const recoveredQuestion = store.classifyFinalMessageQuestion(questionTag('{"question":"采用 "横向滚屏" 布局吗？","options":["采用","保留"],"impact":"仅影响显示","risk":"normal"}'));
assert.equal(recoveredQuestion.question, '采用 "横向滚屏" 布局吗？');
assert.deepEqual(recoveredQuestion.options, ["采用", "保留"]); assert.equal(recoveredQuestion.impact, "仅影响显示"); assert.equal(recoveredQuestion.riskLevel, "normal");
assert.equal(store.classifyFinalMessageQuestion(questionTag({ question: "继续？", risk: "high" })).riskLevel, "high");
assert.equal(store.classifyFinalMessageQuestion('<agent_bridge_question>{"question":"继续？"}</agent_bridge_question>').riskLevel, "high");
assert(!store.classifyFinalMessageQuestion(questionTag('{"question":"布局未完整')).question.includes('"question":'));
for (const text of ["已完成审查。\n- 待评审决定：是否继续？", "需要评审确定布局。\n1. 请确认是否采用？", "Done. Please confirm the review notes?", ""]) {
  assert.equal(store.classifyFinalMessageQuestion(text, [{ command: "denied operation" }]).waitingInput, false);
}
console.log("PASS structured questions: report keywords ignored; dangerous options caught; high risk never downgraded; malformed quoted JSON recovered; only bridge tags wait, ordinary reports and denial records complete");

// Legacy migration, independent Plan/Build values, optional advanced inheritance, and explicit empty strings.
json(SETTINGS_FILE, { providers: { codex: { model: "legacy", effort: "high", readOnly: true }, claude: { model: "sonnet", effort: "low" } } });
let settings = readSettings();
assert.equal(settings.providers.codex.modelProfiles.length, 1);
assert.equal(settings.providers.codex.modelProfiles[0].model, "legacy");
assert.equal(settings.providers.codex.modelProfiles[0].effort, "high");
assert.equal(settings.providers.codex.modelProfiles[0].permissionMode, "ask");
assert.equal(settings.providers.claude.authMode, "native_env");
settings = writeSettings({ providers: { codex: { permissionMode: "auto", plan: { model: "plan-model", effort: "high" }, build: { model: "build-model", effort: "low" } } } });
assert.equal(statSync(SETTINGS_FILE).mode & 0o777, 0o600);
assert.equal(resolveSessionOptions({ provider: "codex", taskMode: "plan" }).model, "plan-model");
assert.equal(resolveSessionOptions({ provider: "codex", taskMode: "build" }).model, "build-model");
assert.equal(resolveSessionOptions({ provider: "codex", model: "", effort: "" }).model, "");
assert.equal(resolveSessionOptions({ provider: "codex", model: "", effort: "" }).effort, "");
assert.equal(resolveSessionOptions({ provider: "codex", readOnly: false }).permissionMode, "ask");
assert.equal(resolveSessionOptions({ provider: "codex", permissionMode: "turbo", readOnly: true, role: "master" }).role, "master");
assert.throws(() => resolveSessionOptions({ provider: "codex", taskMode: "bad" }));
assert.throws(() => resolveSessionOptions({ provider: "codex", permissionMode: "bad" }));
const resumed = { provider: "codex", taskMode: "plan", model: "old-plan", effort: "low", permissionMode: "read-only", sessionRole: "master" };
assert.equal(resolveSessionOptions({ provider: "codex", readOnly: false }, { existing: resumed }).permissionMode, "ask");
assert.equal(resolveSessionOptions({ provider: "codex" }, { existing: resumed }).model, "old-plan");
assert.equal(resolveSessionOptions({ provider: "codex" }, { existing: { ...resumed, requestedModel: "", model: "observed-model" } }).model, "");
assert.equal(resolveSessionOptions({ provider: "codex", taskMode: "build" }, { existing: resumed }).model, "build-model");

const secret = "sk-v3-fixture-UNIQUE-DO-NOT-PERSIST-IN-JOBS";
settings = writeSettings({ customProviders: [{ name: "Fixture OpenAI", protocol: "openai", baseUrl: "https://fixture.invalid/v1", apiKey: secret,
  plan: { model: "custom-plan", effort: "" }, build: { model: "custom-build", effort: "" } },
{ name: "Fixture Anthropic", protocol: "anthropic", baseUrl: "https://messages.invalid", apiKey: secret }] });
const [custom, anthropic] = settings.customProviders;
assert.equal(resolveSessionOptions({ customProviderId: custom.id }).provider, "codex");
assert.equal(resolveSessionOptions({ customProviderId: custom.id }).effort, "");
assert.equal(resolveSessionOptions({ customProviderId: custom.id, taskMode: "plan" }).model, "custom-plan");
assert.equal(resolveSessionOptions({ customProviderId: custom.id }, { existing: resumed }).permissionMode, "ask", "switching to an independent proxy selects its configuration");
assert.throws(() => resolveSessionOptions({ customProviderId: anthropic.id }, { existing: resumed }), /协议不匹配/);
assert.throws(() => resolveSessionOptions({ customProviderId: custom.id, model: "" }), /明确指定模型/);
assert.throws(() => resolveSessionOptions({ provider: "claude", customProviderId: custom.id }));
writeSettings({ providers: { codex: { permissionMode: "accept-edits", allowMasterOrchestration: false } } });
assert.equal(resolveSessionOptions({ customProviderId: custom.id }).permissionMode, "ask", "proxy permissions are independent after migration");
assert.equal(resolveSessionOptions({ customProviderId: custom.id, role: "master" }).role, "master");
writeSettings({ providers: { codex: { permissionMode: "auto", allowMasterOrchestration: true } } });
assert(!JSON.stringify(sanitizeSettingsForPublic(readSettings())).includes(secret));
assert(!Object.hasOwn(sanitizeSettingsForPublic(settings).customProviders[0], "apiKey"));
assert.equal(sanitizeSettingsForPublic(settings).customProviders[0].hasApiKey, true);
settings = writeSettings({ customProviders: settings.customProviders.map((p) => ({ ...p, apiKey: "" })) });
assert.equal(settings.customProviders[0].apiKey, secret);
assert.equal(settings.customProviders[0].id, custom.id);
// Updater settings persist across subsequent unrelated settings writes
settings = writeSettings({ updater: { autoCheck: false, autoInstall: true } });
assert.deepEqual(settings.updater, { autoCheck: false, autoInstall: true });
settings = writeSettings({ workspaceConflictPolicy: "queue" });
assert.deepEqual(settings.updater, { autoCheck: false, autoInstall: true });
settings = writeSettings({ updater: { autoCheck: true, autoInstall: false } });
console.log("PASS V3 settings: legacy migration; Plan/Build; undefined vs empty; readonly role; inherited custom defaults; stable IDs; 0600; public redaction and blank-key preservation");

for (const permissionMode of ["read-only", "ask", "auto-review", "full-access"]) {
  const input = { prompt: "fixture", cwd: root, permissionMode, readOnly: permissionMode === "read-only", role: "master", model: "", effort: "" };
  const cx = codex.buildCommand(input), cc = claude.buildCommand(input), ag = agy.buildCommand(input);
  const ccMode = cc.args[cc.args.indexOf("--permission-mode") + 1];
  assert.equal(ccMode, { "read-only": "plan", ask: "default", "auto-review": "default", "full-access": "bypassPermissions" }[permissionMode]);
  assert(!cx.args.includes("-m") && !cx.args.some((x) => x.startsWith("model_reasoning_effort=")));
  if (permissionMode === "full-access") {
    assert(cx.args.includes("--dangerously-bypass-approvals-and-sandbox"));
    assert(!cx.args.some((x) => x.startsWith("sandbox_mode=")));
    assert(ag.args.includes("--dangerously-skip-permissions"));
  } else {
    assert(cx.args.includes(`sandbox_mode="${permissionMode === "read-only" ? "read-only" : "workspace-write"}"`));
    assert(cx.args.includes('approval_policy="never"'));
    assert(ag.args.includes("--sandbox"));
    assert.equal(ag.args[ag.args.indexOf("--mode") + 1], permissionMode === "read-only" ? "plan" : "accept-edits");
    if (permissionMode !== "read-only") assert(ag.args.includes("--settings"));
  }
  assert(!cc.args.includes("--disallowed-tools"));
  const allowed=cc.args[cc.args.indexOf("--allowed-tools")+1];assert(allowed.includes("mcp__clef__*"));
  const worker=claude.buildCommand({...input,role:"worker"});assert(worker.args.includes("--mcp-config"));
}
console.log("PASS V3 adapters: all 12 permission mappings; auto classifier/MCP gating; narrow accept-edits tools; no forced model/effort");

// Dynamic catalogs use fake time and local fixtures; no network/CLI execution.
let clock = 1000, agyCalls = 0, agyFails = false, modelCalls = 0, modelFailure = false;
const cacheFile = join(process.env.BRIDGE_CODEX_HOME, "models_cache.json");
json(cacheFile, { models: [
  { slug: "fixture-codex", display_name: "Actual local model", visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] },
  { slug: "hidden-codex", visibility: "hide", supported_reasoning_levels: [{ effort: "max" }] },
] });
json(join(root, ".codex/models_cache.json"), { models: [{ slug: "fallback-codex", visibility: "list", supported_reasoning_levels: [{ effort: "medium" }] }] });
put(join(root, ".claude/projects/project/recent.jsonl"), JSON.stringify({ type: "assistant", message: { model: "claude-local-actual" } }) + "\n");
const modelFetch = async (url, options) => {
  modelCalls++;
  assert.equal(options.redirect, "error"); assert(options.signal instanceof AbortSignal);
  if (url.startsWith("https://messages")) {
    assert.equal(options.headers["x-api-key"], secret);
    assert.equal(options.headers["anthropic-version"], "2023-06-01");
  } else assert.equal(options.headers.Authorization, `Bearer ${secret}`);
  await Promise.resolve();
  if (modelFailure === "throw") throw new Error(secret);
  return Response.json({ data: modelFailure ? [] : [{ id: "custom-discovered" }] });
};
const catalog = createModelCatalog({ home: root, env: { HOME: root }, now: () => clock, fetchImpl: modelFetch,
  run: async (_bin, args, options) => { agyCalls++; assert.deepEqual(args, ["models"]); assert.equal(options.timeout, 8000); if (agyFails) throw new Error("failed"); return { stdout: "ID\tName\nfixture-agy\tFixture Agy\nfixture-space    Space Label\n" }; } });
assert.deepEqual((await catalog.refresh({ provider: "claude" })).catalog.claude.models.map(m => m.id), [""]);
assert.deepEqual((await catalog.refresh({ provider: "codex" })).catalog.codex.models.map(m => m.id), [""]);
writeSettings({ providers: { codex: { authMode: "oauth" }, claude: { authMode: "oauth" } } });
let cxCatalog = (await catalog.refresh({ provider: "codex" })).catalog.codex;
assert.deepEqual(cxCatalog.models.filter(m => m.id), [{ id: "fixture-codex", label: "Actual local model", efforts: ["low", "high"] }]);
json(cacheFile, { models: [] });
clock += MODEL_CACHE_TTL_MS - 1;
assert.equal(catalog.get({ provider: "codex" }).catalog.codex.stale, false);
clock++;
assert.equal(catalog.get({ provider: "codex" }).catalog.codex.stale, true);
cxCatalog = (await catalog.refresh({ provider: "codex" })).catalog.codex;
assert.equal(cxCatalog.models[1].id, "fallback-codex");
put(join(root, ".codex/models_cache.json"), "invalid");
const oldTime = cxCatalog.updatedAtMs;
cxCatalog = (await catalog.refresh({ provider: "codex" })).catalog.codex;
assert(cxCatalog.error); assert.equal(cxCatalog.models[1].id, "fallback-codex"); assert.equal(cxCatalog.updatedAtMs, oldTime);
let ccCatalog = (await catalog.refresh({ provider: "claude" })).catalog.claude;
assert.deepEqual(ccCatalog.models.slice(0, 4).map((x) => x.id), ["", "opus", "sonnet", "haiku"]);
assert(!ccCatalog.models.some((m) => m.id === "claude-local-actual"));
// Official ~/.claude/cache/model-catalog/*.json takes precedence with display names & per-model efforts
json(join(root, ".claude/cache/model-catalog/test-ccd.json"), {
  version: 2,
  fetchedAt: clock,
  catalog: {
    surface: "ccd",
    config: {
      models: [
        { id: "claude-haiku-4-5-20251001", name: "Haiku 4.5", section: "overflow", runtime: { effort_levels: [] } },
        { id: "claude-opus-5-5", name: "Opus 5.5", section: "main", runtime: { effort_levels: ["low", "medium", "high", "xhigh", "max"] } },
        { id: "claude-fable-5-2", name: "Fable 5.2", section: "main", runtime: { effort_levels: ["low", "high", "max"] } },
      ],
    },
  },
});
ccCatalog = (await catalog.refresh({ provider: "claude" })).catalog.claude;
assert.deepEqual(ccCatalog.models.slice(0, 4).map((x) => x.id), ["", "claude-opus-5-5", "claude-fable-5-2", "claude-haiku-4-5-20251001"]);
assert.equal(ccCatalog.models[1].label, "Opus 5.5");
assert.deepEqual(ccCatalog.models[2].efforts, ["low", "high", "max"]);
assert.deepEqual(ccCatalog.models[3].efforts, []);
assert(!ccCatalog.models.some((m) => m.id === "claude-local-actual"));
await Promise.all([catalog.refresh({ provider: "antigravity" }), catalog.refresh({ provider: "antigravity" })]);
assert.equal(agyCalls, 1);
assert.deepEqual(catalog.get({ provider: "antigravity" }).catalog.antigravity.models.map((m) => m.id), ["", "fixture-agy", "fixture-space"]);
// Antigravity effort-suffixed models group cleanly by family and map back to real variant IDs in buildCommand
const groupedAgy = agy.groupAgyModels([
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
  { id: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)" },
  { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)" },
  { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)" },
]);
assert.deepEqual(groupedAgy.map((m) => m.id), ["gemini-4-neon", "gemini-pro-orchestrator-neon"]);
assert.equal(groupedAgy[0].label, "Gemini 4 Neon");
assert.deepEqual(groupedAgy[0].efforts, ["low", "high", "xhigh"]);
assert.equal(groupedAgy[0].variantIds.xhigh, "gemini-4-neon-xhigh");
assert.deepEqual(groupedAgy[1].efforts, []);
const agyGroupedCmd = agy.buildCommand({ prompt: "hi", cwd: root, permissionMode: "read-only", model: "gemini-4-neon", effort: "xhigh" });
assert.equal(agyGroupedCmd.args[agyGroupedCmd.args.indexOf("--model") + 1], "gemini-4-neon-xhigh");
assert(!agyGroupedCmd.args.includes("--effort"));
const agyDefaultVariantCmd = agy.buildCommand({ prompt: "hi", cwd: root, permissionMode: "read-only", model: "gemini-4-neon", effort: "" });
assert.equal(agyDefaultVariantCmd.args[agyDefaultVariantCmd.args.indexOf("--model") + 1], "gemini-4-neon-high");
const agyLegacyOverrideCmd = agy.buildCommand({ prompt: "hi", cwd: root, permissionMode: "read-only", model: "gemini-4-neon-high", effort: "low" });
assert.equal(agyLegacyOverrideCmd.args[agyLegacyOverrideCmd.args.indexOf("--model") + 1], "gemini-4-neon-low");
clock += MODEL_CACHE_TTL_MS;
agyFails = true;
assert((await catalog.refresh({ provider: "antigravity" })).catalog.antigravity.error);
assert.equal(catalog.get({ provider: "antigravity" }).catalog.antigravity.models[1].id, "fixture-agy");
await catalog.refresh({ provider: "antigravity" }); // joins the background retry
agyFails = false;
const customOptions = { customProviderId: custom.id };
await Promise.all([catalog.refresh(customOptions), catalog.refresh(customOptions), catalog.refresh(customOptions)]);
assert.equal(modelCalls, 1);
clock += MODEL_CACHE_TTL_MS - 1;
assert.equal(catalog.get(customOptions).catalog[custom.id].stale, false);
assert.equal(modelCalls, 1);
modelFailure = "throw";
const oldModels = catalog.get(customOptions).catalog[custom.id];
const failedModels = (await catalog.refresh(customOptions)).catalog[custom.id];
assert(failedModels.error && !JSON.stringify(failedModels).includes(secret));
assert.deepEqual(failedModels.models, oldModels.models); assert.equal(failedModels.updatedAtMs, oldModels.updatedAtMs);
modelFailure = true;
const emptyCatalog = createModelCatalog({ home: root, fetchImpl: modelFetch });
const initialEmpty = (await emptyCatalog.refresh(customOptions)).catalog[custom.id];
assert.equal(initialEmpty.updatedAtMs, null);
assert(initialEmpty.stale && initialEmpty.error);
modelFailure = false;
assert.equal((await emptyCatalog.refresh(customOptions)).catalog[custom.id].models[0].id, "custom-discovered");
await catalog.refresh({ customProviderId: anthropic.id });
assert.throws(() => catalog.get({ customProviderId: "unsaved" }));
assert.throws(() => catalog.get({ provider: "https://arbitrary.invalid" }));
assert.equal(modelsEndpoint({ protocol: "openai", baseUrl: "https://fixture.invalid/v1/" }), "https://fixture.invalid/v1/models");
assert.equal(modelsEndpoint({ protocol: "openai", baseUrl: "https://fixture.invalid" }), "https://fixture.invalid/v1/models");
assert.equal(modelsEndpoint({ protocol: "anthropic", baseUrl: "https://messages.invalid" }), "https://messages.invalid/v1/models");
assert.equal(modelsEndpoint({ protocol: "anthropic", baseUrl: "https://v1" }), "https://v1/v1/models");
const manualProvider = { ...anthropic, models: ["manual-only"] };
const partialCatalog = createModelCatalog({ settingsReader: () => ({ ...settings, customProviders: [manualProvider] }), fetchImpl: modelFetch });
const partial = (await partialCatalog.refresh({ customProviderId: anthropic.id })).catalog[anthropic.id];
assert.deepEqual(partial.models.map(m => m.id), ["custom-discovered", "manual-only"]);
assert.deepEqual(partial.directoryModelIds, ["custom-discovered"]);
await assert.rejects(readLimitedJson(new Response("x".repeat(512 * 1024 + 1))), /512 KB/);
await assert.rejects(readLimitedJson(new Response("{}", { headers: { "Content-Length": String(512 * 1024 + 1) } })), /512 KB/);
console.log("PASS V3 models: exact 24h TTL; in-flight dedup; stale/empty failures never cached as success; Codex precedence/visibility/real efforts; local Claude; async agy; saved IDs/auth/redirect/512KB limits");

let proxyCalls = 0, tcpCalls = 0, tcpFails = false, proxyFails = false;
const proxyCheck = createProxyGuard({ now: () => clock,
  tcpCheck: async () => { tcpCalls++; if (tcpFails) throw new Error("no port"); },
  run: async (bin, args) => {
    proxyCalls++; assert.equal(bin, "/usr/bin/curl");
    assert.deepEqual(args, ["-q", "--noproxy", "", "--proxy", "http://127.0.0.1:7897", "--connect-timeout", "2", "--max-time", "3", "-fsS", "https://www.cloudflare.com/cdn-cgi/trace"]);
    if (proxyFails) throw new Error("proxy failed");
    return { stdout: "ip=127.0.0.1\nloc=US\n" };
  } });
const guard = { enabled: true, proxyUrl: "http://127.0.0.1:7897", allowedRegions: ["US"], blockedRegions: [] };
assert.throws(() => validateProxyGuard({ ...guard, proxyUrl: "socks5://127.0.0.1:7897" }));
assert.throws(() => validateProxyGuard({ ...guard, allowedRegions: ["USA"] }));
let checked = await proxyCheck(guard);
assert.equal(checked.region, "US");
for (const key of ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"]) assert.equal(checked.env[key], guard.proxyUrl);
for (const key of ["NO_PROXY", "no_proxy"]) assert.equal(checked.env[key], "127.0.0.1,localhost,::1");
await proxyCheck(guard); assert.equal(proxyCalls, 1); assert.equal(tcpCalls, 2);
await assert.rejects(proxyCheck({ ...guard, blockedRegions: ["US"] }), /地区 US/);
tcpFails = true;
await assert.rejects(proxyCheck(guard), /不会回落直连/);
assert.equal(proxyCalls, 1); tcpFails = false;
clock += 60_000; await proxyCheck(guard); assert.equal(proxyCalls, 2);
clock += 60_000; proxyFails = true;
await assert.rejects(proxyCheck(guard), /不会回落直连/); proxyFails = false;
const tcpServer = createNetServer((socket) => socket.end());
await new Promise((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
const tcpPort = tcpServer.address().port;
await checkProxyTcp(new URL(`http://127.0.0.1:${tcpPort}`));
await new Promise((resolve) => tcpServer.close(resolve));
const tcpStart = Date.now();
await assert.rejects(checkProxyTcp(new URL(`http://127.0.0.1:${tcpPort}`)));
assert(Date.now() - tcpStart <= 2100);
console.log('PASS V3 proxy: HTTP(S) only; TCP refusal <=2s; -q --noproxy ""; 60s region cache with live policy/TCP recheck; exact uppercase/lowercase env; no direct fallback');

writeSettings({ providers: { claude: { authMode: "oauth", proxyGuard: guard } } });
const parentEnv = { PATH: process.env.PATH, ANTHROPIC_API_KEY: "old-key", ANTHROPIC_AUTH_TOKEN: "old-token", ANTHROPIC_BASE_URL: "https://old.invalid", ANTHROPIC_CUSTOM_HEADERS: "Authorization: Bearer stale", CLAUDE_CODE_PLUGIN_DIRS: "/keep/plugins", NO_PROXY: "*" };
let authRuns = 0;
const authJob = { provider: "claude", cwd: root, prompt: "fixture", permissionMode: "auto", role: "worker" };
const oauthContext = await prepareWorkerCommand(claude, authJob, { parentEnv, proxyCheck, run: async (_bin, args, options) => {
  authRuns++; assert.deepEqual(args.slice(-2), ["auth", "status"]);
  assert.equal(options.cwd, root); assert.equal(options.env.NO_PROXY, "127.0.0.1,localhost,::1");
  assert.equal(options.env.ANTHROPIC_CUSTOM_HEADERS, undefined);
  assert.equal(options.env.ANTHROPIC_API_KEY, undefined); assert.equal(options.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(options.env.CLAUDE_CODE_PLUGIN_DIRS, "/keep/plugins");
  const override = JSON.parse(args[args.indexOf("--settings") + 1]);
  assert.equal(override.apiKeyHelper, "");
  assert.equal(override.env.ANTHROPIC_BASE_URL, "https://api.anthropic.com");
  assert.equal(override.env.ANTHROPIC_API_KEY, ""); assert.equal(override.env.ANTHROPIC_AUTH_TOKEN, "");
  return { stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' };
} });
assert.equal(authRuns, 1); assert.equal(oauthContext.childEnv.CLAUDE_CODE_PLUGIN_DIRS, "/keep/plugins");
await assert.rejects(prepareWorkerCommand(claude, authJob, { parentEnv, proxyCheck, run: async () => ({ stdout: '{"loggedIn":false}' }) }), /claude auth login/);
await assert.rejects(prepareWorkerCommand(claude, authJob, { parentEnv, proxyCheck, run: async () => ({ stdout: '{"loggedIn":true,"authMethod":"api_key_helper","apiKeySource":"apiKeyHelper"}' }) }), /claude auth login/);
writeSettings({ providers: { claude: { authMode: "native_env" } } });
const nativeContext = await prepareWorkerCommand(claude, authJob, { parentEnv, proxyCheck, run: async () => { throw new Error("native must not preflight OAuth"); } });
assert.equal(nativeContext.childEnv.ANTHROPIC_API_KEY, "old-key");
const restoredNative = await prepareWorkerCommand(claude, authJob, { parentEnv: { ...parentEnv, AGENT_BRIDGE_CUSTOM_API_KEY: secret, ANTHROPIC_AUTH_TOKEN: secret, ANTHROPIC_API_KEY: "", ANTHROPIC_BASE_URL: "https://custom.invalid" }, proxyCheck });
assert.equal(restoredNative.childEnv.AGENT_BRIDGE_CUSTOM_API_KEY, undefined);
assert.equal(restoredNative.childEnv.ANTHROPIC_AUTH_TOKEN, undefined);
assert.equal(restoredNative.childEnv.ANTHROPIC_BASE_URL, undefined);
const customContext = await prepareWorkerCommand(codex, { ...authJob, provider: "codex", customProviderId: custom.id, model: "custom-build", effort: "" }, { parentEnv });
assert.equal(customContext.childEnv.AGENT_BRIDGE_CUSTOM_API_KEY, secret);
assert(!JSON.stringify(customContext.cmdSpec.args).includes(secret));
assert(customContext.cmdSpec.args.includes('model_providers.' + customContext.cmdSpec.args.find((x) => x.startsWith('model_provider=')).split('"')[1] + '.requires_openai_auth=false'));
assert(customContext.cmdSpec.args.some((arg) => arg.endsWith('.wire_api="responses"')));
assert(!customContext.cmdSpec.args.some((arg) => arg.startsWith("model_reasoning_effort=")));
const tomlFlags = customContext.cmdSpec.args.filter((_, i, args) => args[i - 1] === "-c");
assert(tomlFlags.every((arg) => !arg.startsWith("-c ")));
assert.equal(JSON.parse(codex.tomlString('quoted"\\path\nnext\u007f')), 'quoted"\\path\nnext\u007f');
const sameKey = codex.customProviderConfig({ id: custom.id, name: 'renamed"evil', baseUrl: "https://fixture.invalid/v1" });
assert.deepEqual(sameKey, codex.customProviderConfig(custom));
const rootOpenAI = codex.customProviderConfig({ id: custom.id, baseUrl: "https://fixture.invalid" });
assert(rootOpenAI.some((arg) => arg.endsWith('.base_url="https://fixture.invalid/v1"')));
const messagesContext = await prepareWorkerCommand(claude, { ...authJob, customProviderId: anthropic.id }, { parentEnv, proxyCheck });
assert.equal(messagesContext.childEnv.ANTHROPIC_AUTH_TOKEN, secret);
assert(!JSON.stringify(messagesContext.cmdSpec.args).includes(secret));
assert(JSON.parse(messagesContext.cmdSpec.args[messagesContext.cmdSpec.args.indexOf("--settings") + 1]).apiKeyHelper.includes("AGENT_BRIDGE_CUSTOM_API_KEY"));
for (const credentialType of ["api-key", "bearer"]) {
  const config = { ...anthropic, credentialType, baseUrl: "https://fixture.invalid/my-gateway/v1/messages" };
  const { cmdSpec, childEnv } = await prepareWorkerCommand(claude, { ...authJob, customProviderId: config.id }, {
    parentEnv, proxyCheck, settingsReader: () => ({ ...settings, customProviders: [config] }),
  });
  const active = credentialType === "bearer" ? "ANTHROPIC_AUTH_TOKEN" : "ANTHROPIC_API_KEY";
  const other = credentialType === "bearer" ? "ANTHROPIC_API_KEY" : "ANTHROPIC_AUTH_TOKEN";
  const overrides = JSON.parse(cmdSpec.args[cmdSpec.args.indexOf("--settings") + 1]);
  assert.equal(childEnv.ANTHROPIC_BASE_URL, "https://fixture.invalid/my-gateway");
  assert.equal(childEnv[active], secret); assert.equal(childEnv[other], "");
  assert.equal(overrides.env[other], ""); assert.equal(overrides.apiKeyHelper, "");
  assert(!JSON.stringify(cmdSpec).includes(secret));
}
chmodSync(SETTINGS_FILE, 0o644);
await assert.rejects(prepareWorkerCommand(codex, { ...authJob, provider: "codex", customProviderId: custom.id, model: "m" }), /0600/);
chmodSync(SETTINGS_FILE, 0o600);
const { testProviderConnection } = await import("../core/provider-test.mjs");
const probeBin = join(root, "probe-claude"), previousBin = process.env.CLEF_CLAUDE_BIN;
try {
  process.env.CLEF_CLAUDE_BIN = probeBin;
  const result = (text, error = false) => ({ type: "result", subtype: "success", is_error: error, result: text });
  for (const [frames, exitCode, ok, error] of [
    [[result("OK")], 0, true],
    [[result("")], 0, false],
    [[{ type: "assistant", message: { content: [{ type: "text", text: "partial" }] } }], 0, false],
    [["not JSON"], 0, false],
    [[{ type: "assistant", isApiErrorMessage: true, apiErrorStatus: 404, error: "model_not_found" }, result(secret, true)], 1, false, /HTTP 404/],
    [[result("API Error: 400 " + secret, true)], 0, false, /HTTP 400/],
  ]) {
    put(probeBin, "#!/bin/sh\ncat >/dev/null\ncat <<'FRAMES'\n" + frames.map(f => typeof f === "string" ? f : JSON.stringify(f)).join("\n") + "\nFRAMES\nexit " + exitCode + "\n");
    chmodSync(probeBin, 0o700);
    const probe = await testProviderConnection({ ...anthropic, models: ["fixture-probe"], modelProfiles: [] });
    assert.equal(probe.ok, ok, JSON.stringify(probe));
    if (error) assert.match(probe.error, error);
    assert(!JSON.stringify(probe).includes(secret));
  }
} finally {
  if (previousBin) process.env.CLEF_CLAUDE_BIN = previousBin;
  else delete process.env.CLEF_CLAUDE_BIN;
}
console.log("PASS V3 launch: native env preserved; OAuth final cwd/env/status/login error; plugin env retained; custom credentials only in childEnv; secret-free argv; independent safe TOML flags/stable provider key/responses/no forced effort; 0600 enforced");

// Actual worker persistence/logging, including a failed guard and escaped secrets in CLI output.
const workerSource = readFileSync(new URL("../core/worker-exec.mjs", import.meta.url), "utf8").replace(/^#!.*\n/, "").replace(/^import [\s\S]*?;\n/gm, "");
const { resolvePermissionMode } = await import("../core/permissions.mjs");
const { trackTurnOutput } = await import("../core/turn-output.mjs");
async function exerciseWorker(preflightError = "") {
  const child = new EventEmitter(), stdout = new EventEmitter(), stderr = new EventEmitter();
  child.stdout = {}; child.stderr = {}; child.stdin = { end() {}, on() {} };
  const log = [], events = [], states = []; let metadata = {}, spawns = 0;
  let terminal;
  const finished = new Promise((resolve) => { terminal = resolve; });
  const escapedSecret = 'sk-escaped"\\secret';
  const noop = () => {};
  const exit = new Error("fixture exit");
  const context = {
    process: { argv: ["node", "worker", "fixture-job"], env: {}, pid: 123, on: noop, exit: () => { throw exit; },
      stdout: { write: (s) => log.push(s) }, stderr: { write: (s) => log.push(s) } },
    console: { log: (s) => log.push(s), error: (s) => log.push(s) },
    readFileSync: () => JSON.stringify({ provider: "codex", sessionId: "fixture-worker", turnId: "t", cwd: root, prompt: "fixture", permissionMode: "auto", customProviderId: custom.id }), unlinkSync: noop,
    resolvePermissionMode, trackTurnOutput, normalizeProvider: (p) => p, getAdapter: () => codex,
    readLiveState: () => null, appendLog: (_, text) => log.push(text), sanitizeTerminalValue: (v) => v, stripTerminalOsc: (v) => v,
    snapshotDescendants: () => [], signalSnapshot: noop, reapSnapshot: async () => {}, drainSessionQueue: () => new Promise(() => {}),
    beginCheckpoint: noop, finishCheckpoint: noop,
    classifyStopCause: () => null, cliAuth: { clearCache: noop },
    ensureDirs: noop, truncateText: store.truncateText, classifyFinalMessageQuestion: store.classifyFinalMessageQuestion,
    appendEvent: (_, event) => events.push(event), writeLiveState: (_, state) => { states.push(state); if (["completed", "failed", "interrupted", "waiting_input"].includes(state.status)) terminal(); },
    upsertSessionMeta: (_, patch) => { metadata = { ...metadata, ...patch }; }, getSessionMeta: () => metadata,
    prepareWorkerCommand: async () => { if (preflightError) throw new Error(preflightError); return { cmdSpec: { bin: "fixture", args: [], cwd: root, stdinText: null, sandbox: "workspace-write" }, childEnv: { AGENT_BRIDGE_CUSTOM_API_KEY: secret }, secrets: [secret, escapedSecret] }; },
    spawn: () => { spawns++; return child; }, createInterface: ({ input }) => input === child.stdout ? stdout : stderr,
    launchNextBatchTasks: noop, batchPath: noop, readJsonSafe: noop, atomicWriteJson: noop, withDirLock: (_, fn) => fn(),
    normalizeUsage: () => null, addUsage: () => null,
  };
  try { await vm.runInNewContext(`(async () => {${workerSource}})()`, context); } catch (error) { if (error !== exit) throw error; }
  if (!preflightError) {
    stdout.emit("line", JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: `CLI echo ${secret} and ${escapedSecret}\n已完成实现。\n- 需要评审确定：是否继续？` } }));
    stderr.emit("line", `CLI stderr ${secret}`);
    stdout.emit("line", JSON.stringify({ type: "turn.completed", usage: {} }));
    try { child.emit("close", 0, null); } catch (error) { if (error !== exit) throw error; }
    await finished;
    const persisted = JSON.stringify({ metadata, events, states, log });
    assert(!persisted.includes(secret) && !persisted.includes(escapedSecret) && !persisted.includes(JSON.stringify(escapedSecret).slice(1, -1)));
    assert(persisted.includes("[REDACTED]"));
    assert.equal(metadata.status, "completed");
  } else {
    assert.equal(spawns, 0); assert.equal(metadata.status, "failed");
    assert.equal(metadata.error, preflightError); assert.equal(states.at(-1).status, "failed");
  }
}
await exerciseWorker();
await exerciseWorker("Claude 代理端口不可达，已拒绝启动（不会回落直连）");
console.log("PASS V3 worker: failed preflight never spawns a CLI; terminal failed state; plain/JSON-escaped secrets redacted from raw logs, events, live state and session metadata");

// Real HTTP handlers use an isolated ephemeral port and isolated settings.
const { server, buildSessionsList } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${port}`;
try {
  const page = await (await fetch(base)).text();
  const token = page.match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
  const headers = { "X-Bridge-Token": token, "Content-Type": "application/json" };
  const post = (path, body, h = headers) => fetch(base + path, { method: "POST", headers: h, body: JSON.stringify(body) });
  for (const path of ["/api/models/refresh", "/api/proxy-test"]) {
    assert.equal((await post(path, {}, { "Content-Type": "application/json" })).status, 403);
    assert.equal((await post(path, {}, { ...headers, Origin: "https://evil.invalid" })).status, 403);
    assert.equal((await post(path, {}, { ...headers, "Content-Type": "text/plain" })).status, 415);
  }
  assert.equal((await fetch(base + "/api/models?url=https://evil.invalid")).status, 400);
  assert.equal((await post("/api/models/refresh", { customProviderId: "unsaved" })).status, 400);
  assert.equal((await post("/api/proxy-test", { proxyGuard: { enabled: true, proxyUrl: "socks5://127.0.0.1:1" } })).status, 400);
  json(cacheFile, { models: [{ slug: "api-local", visibility: "list", supported_reasoning_levels: [{ effort: "low" }] }] });
  assert.equal((await post("/api/models/refresh", { provider: "codex" })).status, 200);
  assert.equal((await (await fetch(base + "/api/models?provider=codex")).json()).catalog.codex.models[1].id, "api-local");
  const publicGet = await (await fetch(base + "/api/settings")).text();
  assert(!publicGet.includes(secret) && publicGet.includes('"hasApiKey":true'));
  const publicPost = await (await post("/api/settings", { customProviders: readSettings().customProviders.map(({ apiKey, ...p }) => ({ ...p, apiKey: "" })) })).text();
  assert(!publicPost.includes(secret) && publicPost.includes('"hasApiKey":true'));
  assert.equal(readSettings().customProviders[0].apiKey, secret);

  // Observe real runner jobs without launching an external CLI or touching 43917.
  const originalSpawn = childProcess.spawn, jobs = [];
  childProcess.spawn = (bin, args) => {
    assert.equal(bin, process.execPath);
    assert(args[0].endsWith("worker-exec.mjs"));
    assert.equal(dirname(args[1]), store.JOBS_DIR);
    const raw = readFileSync(args[1], "utf8");
    assert(!raw.includes(secret) && !raw.includes('"apiKey"'));
    assert.equal(statSync(args[1]).mode & 0o777, 0o600);
    jobs.push(JSON.parse(raw)); unlinkSync(args[1]);
    return { pid: 999999, unref() {} };
  };
  syncBuiltinESMExports();
  try {
    const started = await startWorkerSession({ provider: "codex", customProviderId: custom.id, cwd: root, prompt: "fixture", title: "fixture", role: "master" });
    assert(started.ok); assert.equal(jobs.at(-1).customProviderId, custom.id); assert.equal(jobs.at(-1).model, "custom-build");
    // Simulate an active worker still in preflight (`starting` before a Worker PID is registered): duplicate resume must be rejected.
    const liveDuringPreflight = store.readLiveState(started.sessionId);
    assert.equal(liveDuringPreflight.status, "starting");
    store.writeLiveState(started.sessionId, { ...liveDuringPreflight, status: "starting", pid: null });
    const dup = await startWorkerSession({ sessionId: started.sessionId, prompt: "dup-during-preflight", title: "dup" });
    assert.equal(dup.ok, false);
    assert(dup.error.includes("运行中或排队"));
    assert.equal(buildSessionsList({}).sessions.find((s) => s.sessionId === started.sessionId)?.status, "starting");
    store.writeLiveState(started.sessionId, { ...liveDuringPreflight, status: "completed", pid: 999999 });
    store.upsertSessionMeta(started.sessionId, { status: "completed" });
    const reply = await startWorkerSession({ sessionId: started.sessionId, prompt: "reply", title: "reply" });
    assert(reply.ok); assert.equal(jobs.at(-1).customProviderId, custom.id); assert.equal(jobs.at(-1).role, "master");
    const fork = await startWorkerSession({ sessionId: started.sessionId, prompt: "fork", title: "fork", fork: true, permissionMode: "read-only" });
    assert(fork.ok); assert.equal(jobs.at(-1).customProviderId, custom.id); assert.equal(jobs.at(-1).mode, "fork"); assert.equal(jobs.at(-1).role, "master");
    assert(!JSON.stringify(readSessionsIndex()).includes(secret));
    // Busy replies are durably accepted into the shared command queue.
    store.writeLiveState(started.sessionId, { ...store.readLiveState(started.sessionId), pid: null });
    const busyReply = await post("/api/reply", { id: started.sessionId, prompt: "http busy" });
    assert.equal(busyReply.status, 200); assert.equal((await busyReply.json()).queued, true);
    const queuedId = store.readQueuedMessages(started.sessionId).find((q) => q.prompt === "http busy").id;
    assert.equal((await post("/api/queue/remove", { sessionId: started.sessionId, id: queuedId })).status, 200);
    store.writeLiveState(started.sessionId, { ...store.readLiveState(started.sessionId), status: "completed" });
    store.upsertSessionMeta(started.sessionId, { status: "completed" });
    const httpReply = await post("/api/reply", { id: started.sessionId, prompt: "http fixture", fork: true });
    assert.equal(httpReply.status, 200); assert.equal(jobs.at(-1).customProviderId, custom.id);
    assert.equal((await post("/api/start", { provider: "codex", customProviderId: custom.id, cwd: root, prompt: "http start", title: "http fixture", taskMode: "plan", permissionMode: "read-only", asMaster: true })).status, 200);
    assert.equal(jobs.at(-1).modelTier, "deep"); assert.equal(jobs.at(-1).model, "custom-plan"); assert.equal(jobs.at(-1).role, "master");
  } finally { childProcess.spawn = originalSpawn; syncBuiltinESMExports(); }

  const { nativeSessions } = await import("../core/native-sessions.mjs");
  const originalList = nativeSessions.list;
  const rootId = "11111111-1111-4111-8111-111111111111", nativeChild = "22222222-2222-4222-8222-222222222222";
  const records = [
    { sessionId: rootId, provider: "codex", masterSessionId: rootId, masterCaller: "claude", sessionRole: "master" },
    { sessionId: "mixed-child", nativeSessionId: nativeChild, provider: "claude", masterSessionId: rootId, masterCaller: "claude" },
    { sessionId: "mixed-agy", provider: "antigravity", masterSessionId: rootId },
    { sessionId: "orphan-a", provider: "codex", masterSessionId: "missing-root", masterCaller: "claude" },
    { sessionId: "orphan-b", provider: "antigravity", masterSessionId: "missing-root" },
    { sessionId: "lone-agy", provider: "antigravity" },
  ];
  json(store.SESSIONS_FILE, { sessions: Object.fromEntries(records.map((r) => [r.sessionId, { ...r, title: r.sessionId, cwd: root, status: "completed", updatedAtMs: Date.now() }])) });
  nativeSessions.list = ({ excludeIds, provider }) => {
    assert(excludeIds.has(nativeChild) && excludeIds.has(rootId));
    const all = [{ sessionId: "native-only", provider: "claude", source: "native", readonlyNative: true, status: "completed" },
      { sessionId: nativeChild, provider: "claude", source: "native", readonlyNative: true, status: "completed" }];
    const sessions = all.filter((s) => !excludeIds.has(s.sessionId) && (provider === "all" || s.provider === provider));
    return { sessions, counts: { codex: 0, claude: sessions.length } };
  };
  try {
    const cx = buildSessionsList({ provider: "codex" });
    assert.deepEqual(cx.sessions.map((s) => s.sessionId).sort(), [rootId, "mixed-child", "mixed-agy"].sort());
    assert(cx.sessions.every((s) => s.chainOwner === "codex"));
    const cc = buildSessionsList({ provider: "claude" });
    assert.deepEqual(cc.sessions.map((s) => s.sessionId).sort(), ["orphan-a", "orphan-b", "native-only"].sort());
    assert(!cc.sessions.some((s) => s.sessionId === nativeChild));
    assert.equal(buildSessionsList({ provider: "antigravity" }).sessions[0].sessionId, "lone-agy");
    assert.notEqual(cx.etag, cc.etag);
  } finally { nativeSessions.list = originalList; }
} finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
console.log("PASS V3 HTTP/runner/chains: auth protected refresh/proxy-test; GET+POST redaction; settings/job permissions; start/reply/fork ID inheritance; no secrets in job/session data; master-root ownership wins; orphan masterCaller; whole chains; full-set native dedup; ETags");

// Exercise MCP routing and link formatting without starting any worker.
const mcpSource = readFileSync(new URL("../mcp/server.mjs", import.meta.url), "utf8").replace(/^#!.*\n/, "").replace(/^import [\s\S]*?;\n/gm, "");
const { dispatchTargets, dispatchInstructions } = await import("../core/dispatch-targets.mjs");
const { resolveMasterIdentity } = await import("../core/master-identity.mjs");
const { recordTurnDeliveries } = await import("../core/runs.mjs");
const { recordWaitDeliveries, normalizeTimeoutSec, MAX_WAIT_TIMEOUT_SEC, waitForTargets } = await import("../core/wait.mjs");
const routed = [], output = [];
const mcpContext = vm.createContext({ loginShellEnv: async () => ({}), getDescriptor, PROVIDER_IDS, normalizeProvider, readSettings, process: { env: {}, stdin: {}, stdout: { write: (text) => output.push(text) } },
  dispatchTargets, dispatchInstructions, resolveMasterIdentity,
  recordTurnDeliveries, recordWaitDeliveries,
  createInterface: () => ({ on() {} }), getSessionMeta: () => null, findSessionByNativeId: () => null,
  updater: {
    getStatus: () => ({ repo: "Pleidy/clef", currentVersion: "1.0.0", latestVersion: "1.1.0", hasUpdate: true, installMode: "bundle", arch: "arm64", canSelfUpdate: true, releaseUrl: "https://github.com/Pleidy/clef/releases", releaseNotes: "Fix streaming" }),
    checkForUpdates: async (opts) => { routed.push({ updateCheck: opts }); return { repo: "Pleidy/clef", currentVersion: "1.0.0", latestVersion: "1.1.0", hasUpdate: true, installMode: "bundle", arch: "arm64", canSelfUpdate: true, releaseUrl: "https://github.com/Pleidy/clef/releases", releaseNotes: "Fix streaming" }; },
    applyUpdate: async (opts) => { routed.push({ updateApply: opts }); return { ok: true, message: "正在更新" }; },
  },
  waitForTargets: async (opts) => { routed.push({ waitOpts: opts }); return { ok: true, text: "=== AGENT_WAIT_DONE sessions=1 done=1" }; },
  startWorkerSession: async (options) => { routed.push(options); return { ok: true, sessionId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", turnId: "fixture-turn", provider: "codex", title: "fixture", cwd: root, status: "completed", monitorUrl: "http://127.0.0.1:43917/?sessionId=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", waitCommand: "wait" }; },
});
vm.runInContext(mcpSource + "\nglobalThis.invoke = callTool; globalThis.schemas = visibleTools();", mcpContext);
assert.deepEqual(Array.from(mcpContext.schemas, (tool) => tool.name), ["agent_start", "agent_run", "agent_reply", "agent_resolve_waiting", "agent_review", "agent_batch", "agent_finish_run", "agent_wait", "agent_view", "agent_list_sessions", "agent_name_session", "agent_interrupt", "agent_merge_worktree", "agent_discard_worktree", "agent_check_update"]);
for (const tool of mcpContext.schemas) {
  const enumeration = tool.inputSchema.properties.provider?.enum;
  if (enumeration) assert.deepEqual([...enumeration].slice(0, 3), ["codex", "claude", "antigravity"]);
}
assert.deepEqual([...mcpContext.schemas.find((tool) => tool.name === "agent_list_sessions").inputSchema.properties.provider.enum], ["codex", "claude", "antigravity"]);
assert([...mcpContext.schemas.find((tool) => tool.name === "agent_start").inputSchema.properties.provider.enum].includes(custom.name), "dispatch enum lists enabled proxy names");
await mcpContext.invoke(1, "agent_start", { provider: "codex", prompt: "fixture", custom_provider_id: custom.id });
assert.equal(routed.at(-1).supersedeWaiting, true);
assert.equal(routed.at(-1).modelTier, undefined); assert.equal(routed.at(-1).model, undefined); assert.equal(routed.at(-1).effort, undefined);
assert.equal(routed.at(-1).customProviderId, custom.id);
await mcpContext.invoke(2, "agent_review", { provider: "codex", prompt: "fixture", model: "", effort: "" });
assert.equal(routed.at(-1).supersedeWaiting, true);
assert.equal(routed.at(-1).modelTier, "deep"); assert.equal(routed.at(-1).permissionMode, undefined);
assert.equal(routed.at(-1).model, ""); assert.equal(routed.at(-1).effort, "");
await mcpContext.invoke(3, "agent_run", { provider: "codex", prompt: "fixture" });
assert.equal(routed.at(-1).supersedeWaiting, true);
assert.equal(routed.at(-1).modelTier, undefined);
for (const line of output) {
  const text = JSON.parse(line).result.content[0].text;
  assert(text.includes("[桌面端打开](clef://session/") && text.includes("[浏览器查看](http://127.0.0.1:43917/"));
}
assert.equal(routed.at(-1).modelTier, undefined);
await mcpContext.invoke(30, "agent_reply", { session_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", prompt: "resume" });
assert.equal(routed.at(-1).supersedeWaiting, undefined);
assert.equal(routed.at(-1).modelTier, undefined);
assert.equal(routed.at(-1).taskIntent, undefined);
await mcpContext.invoke(31, "agent_start", { prompt: "scoped", model_tier: "deep", isolation: "worktree", conflict_policy: "queue", task_intent: "analysis", label: "R1", run_id: "r1", run_title: "Run", workflow_stage: "design" });
assert.equal(routed.at(-1).modelTier, "deep"); assert.equal(routed.at(-1).runId, "r1"); assert.equal(routed.at(-1).roleLabel, "R1");
assert.equal(routed.at(-1).taskIntent, "analysis"); assert.equal(routed.at(-1).conflictPolicy, "queue");
await mcpContext.invoke(4, "agent_wait", { session_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", timeout_sec: 3600 });
assert.deepEqual([...routed.at(-1).waitOpts.ids], ["aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"]);
assert.equal(routed.at(-1).waitOpts.timeoutSec, 3600);
assert.equal(routed.at(-1).waitOpts.checkParent, false);
await mcpContext.invoke(5, "agent_check_update", {});
assert.equal(routed.at(-1).updateCheck.force, true);
assert(JSON.parse(output.at(-1)).result.content[0].text.includes("v1.1.0"));
await mcpContext.invoke(6, "agent_check_update", { apply: true });
assert.equal(routed.at(-1).updateApply.relaunchApp, true);
assert(JSON.parse(output.at(-1)).result.content[0].text.includes("已启动 Clef 更新"));
assert.equal(normalizeTimeoutSec(0), MAX_WAIT_TIMEOUT_SEC);
assert.equal(normalizeTimeoutSec(NaN), MAX_WAIT_TIMEOUT_SEC);
assert.equal(normalizeTimeoutSec(7000), 7000);
assert.equal(normalizeTimeoutSec(999999), MAX_WAIT_TIMEOUT_SEC);
// Early wake on batch high-risk waiting_input while another task is still running
const hrBatchId = "batch-early-hr";
const hrSid = "33333333-3333-4333-8333-333333333333";
const runSid = "44444444-4444-4444-8444-444444444444";
store.writeLiveState(hrSid, { sessionId: hrSid, provider: "codex", status: "waiting_input", questionInfo: { riskLevel: "high", question: "Delete?", recommendedAction: "ask_user_first" }, turnStartedAtMs: Date.now() });
store.writeLiveState(runSid, { sessionId: runSid, provider: "codex", status: "running", pid: null, updatedAtMs: Date.now(), turnStartedAtMs: Date.now() });
json(store.batchPath(hrBatchId), {
  id: hrBatchId,
  createdAtMs: Date.now(),
  maxParallel: 2,
  tasks: [
    { index: 0, label: "task-hr", provider: "codex", state: "waiting_input", sessionId: hrSid, startedAtMs: Date.now() },
    { index: 1, label: "task-run", provider: "codex", state: "running", sessionId: runSid, startedAtMs: Date.now() },
  ],
});
const earlyRes = await waitForTargets({ batchId: hrBatchId, timeoutSec: 5, pollMsFast: 20 });
assert.equal(earlyRes.ok, true);
assert.equal(earlyRes.earlyHighRisk, true);
assert.equal(earlyRes.pendingCount, 1);
assert(earlyRes.text.includes("early_high_risk=1"));
const swift = readFileSync(new URL("../desktop/Sources/main.swift", import.meta.url), "utf8");
const plist = readFileSync(new URL("../desktop/Info.plist", import.meta.url), "utf8");
assert(plist.includes("CFBundleURLTypes") && plist.includes("<string>clef</string>"));
assert(swift.includes('guard window != nil else { pendingSelection = id; return }'));
assert(swift.includes('userInfo: ["sessionId": id]'));
assert(swift.includes('parts.query == nil, parts.fragment == nil'));
assert(swift.includes('makeMenuBarIcon()') && swift.includes('img.isTemplate = true') && !swift.includes('point.3.connected.trianglepath.dotted'));
assert(swift.includes('"launchCliAuth": ["action", "provider"]'));
assert(!existsSync(join(root, "INJECTED")));

// Standalone 3-CLI auth status & login command checks (zero desktop dependency, zero secret leakage).
const { createCliAuth, buildClaudeOAuthLoginCommand } = await import("../core/cli-auth.mjs");
const relaySecret = "sk-relay-secret-NEVER-LEAK";
json(join(root, ".claude/settings.json"), { env: { ANTHROPIC_BASE_URL: "https://relay.invalid", ANTHROPIC_AUTH_TOKEN: relaySecret } });
let ensuredCodex = 0;
const cliAuthFixture = createCliAuth({
  home: root, env: { ...process.env, CLAUDE_CONFIG_DIR: join(root, ".claude") },
  settingsReader: () => ({ providers: { codex: { enabled: true }, antigravity: { enabled: true }, claude: { enabled: true, authMode: "native_env", proxyGuard: { enabled: true, proxyUrl: "http://127.0.0.1:7897" } } } }),
  ensureCodexHome: () => { ensuredCodex++; },
  run: async (bin, args) => {
    if (args[0] === "--version") return { stdout: "1.5.25" };
    if (args[0] === "login" && args[1] === "status") return { stdout: "Logged in using ChatGPT\n" };
    if (args[0] === "usage") return { stdout: "Gemini Models\tWeekly Limit Remaining\t85%\nGemini Models\tFive Hour Limit Remaining\t42%\n" };
    if (args.includes("auth") && args.includes("status")) return { stdout: '{"loggedIn":false,"authMethod":"none"}' };
    throw new Error(`unexpected ${bin} ${args.join(" ")}`);
  },
});
const authRes = await cliAuthFixture.inspect({ force: true });
assert.equal(authRes.auth.codex.status, "ok");
assert.equal(ensuredCodex, 1);
assert.equal(authRes.auth.claude.status, "ok");
assert.equal(authRes.auth.claude.method, "relay");
assert.equal(authRes.auth.claude.relayHost, "relay.invalid");
assert(!JSON.stringify(authRes).includes(relaySecret));
assert(authRes.auth.claude.loginCommand.includes("HTTP_PROXY='http://127.0.0.1:7897'") && authRes.auth.claude.loginCommand.includes("auth login"));
assert.equal(authRes.auth.antigravity.status, "ok");
assert(authRes.auth.antigravity.summary.includes("85%") && authRes.auth.antigravity.summary.includes("42%"));
// Transient timeout on agy usage must NOT falsely mark an authorized Antigravity CLI as unauthenticated
json(join(root, ".gemini/antigravity-cli/cache/onboarding.json"), { onboardingComplete: true });
const agyTimeoutFixture = createCliAuth({
  home: root,
  settingsReader: () => ({ providers: {} }),
  run: async (_bin, args) => {
    if (args[0] === "usage") {
      const err = new Error("Command failed: timed out");
      err.killed = true;
      err.signal = "SIGTERM";
      throw err;
    }
    return { stdout: "" };
  },
});
const agyTimeoutRes = await agyTimeoutFixture.inspect({ provider: "antigravity", force: true });
assert.equal(agyTimeoutRes.auth.antigravity.status, "ok");
assert.equal(agyTimeoutRes.auth.antigravity.loggedIn, true);
assert(buildClaudeOAuthLoginCommand({ enabled: false }).includes("claude --settings"));
assert(!readFileSync(new URL("../monitor/index.html", import.meta.url), "utf8").includes("本机态"));
assert(!readFileSync(new URL("../monitor/app.js", import.meta.url), "utf8").includes("本机态"));
// Auto-updater checks: semver, tag validation, URL/host allowlist, SHA-256, update.lock, ETag 304, HTTP repo lock
const {
  compareSemver,
  readCurrentVersion,
  isValidReleaseTag,
  validateAssetUrl,
  isAllowedDownloadHost,
  parseSha256Sums,
  detectInstallContext,
  acquireUpdateLock,
  releaseUpdateLock,
  isUpdateLocked,
  createUpdater,
} = await import("../core/updater.mjs");
const productVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
assert.equal(readCurrentVersion(), productVersion);
const productPlist = readFileSync(new URL("../desktop/Info.plist", import.meta.url), "utf8");
assert.equal(productPlist.match(/<key>CFBundleShortVersionString<\/key><string>([^<]+)<\/string>/)[1], productVersion);
const [major, minor, patch] = productVersion.split(".");
assert.equal(productPlist.match(/<key>CFBundleVersion<\/key><string>([^<]+)<\/string>/)[1], `${Number(major)}${minor.padStart(2, "0")}${patch.padStart(2, "0")}`);
// Historical versions below are deliberate semver/update simulations, not the product version.
assert.equal(compareSemver("1.0.1", "1.0.0"), 1);
assert.equal(compareSemver("1.0.0", "1.0.0"), 0);
assert.equal(compareSemver("0.9.9", "1.0.0"), -1);
assert.equal(isValidReleaseTag("v1.2.3"), true);
assert.equal(isValidReleaseTag("--flag"), false);
assert.equal(validateAssetUrl("https://github.com/Pleidy/clef/releases/download/v1.0.1/Clef-v1.0.1-macos-arm64.zip", "Pleidy/clef", "v1.0.1"), true);
assert.equal(validateAssetUrl("https://evil.invalid/Clef-v1.0.1-macos-arm64.zip", "Pleidy/clef", "v1.0.1"), false);
assert.equal(isAllowedDownloadHost("https://objects.githubusercontent.com/abc"), true);
assert.equal(isAllowedDownloadHost("https://evil.invalid/abc"), false);
assert.equal(parseSha256Sums(`${"a".repeat(64)}  Clef-v1.0.1-macos-arm64.zip\n`, "Clef-v1.0.1-macos-arm64.zip"), "a".repeat(64));
assert.equal(detectInstallContext({ appRoot: "/private/var/folders/x/AppTranslocation/ABC/d/Clef.app/Contents/Resources/clef" }).mode, "translocated");
const testLock = join(root, "update.lock");
acquireUpdateLock({ targetVersion: "1.0.1" }, testLock);
assert.equal(isUpdateLocked(testLock), true);
releaseUpdateLock(testLock);
assert.equal(isUpdateLocked(testLock), false);
const { validateSettingsUpdate } = await import("../monitor/server.mjs");
assert.throws(() => validateSettingsUpdate({ updater: { repo: "evil/repo" } }));
let checkCount = 0;
const fakeUpdater = createUpdater({
  appRoot: root,
  arch: "arm64",
  env: { CLEF_UPDATE_REPO: "Pleidy/clef" },
  cacheFile: join(root, "updater-cache.json"),
  statusFile: join(root, "apply-status.json"),
  lockFile: testLock,
  updatesDir: join(root, "updates"),
  batchesDir: join(root, "batches"),
  settingsReader: () => ({ updater: { autoCheck: true, autoInstall: false } }),
  curlJson: async (_url, { etag }) => {
    checkCount += 1;
    if (etag === '"etag-1"') return { status: 304, etag: '"etag-1"', data: null };
    return {
      status: 200,
      etag: '"etag-1"',
      data: {
        tag_name: "v1.2.0",
        name: "Clef v1.2.0",
        html_url: "https://github.com/Pleidy/clef/releases/tag/v1.2.0",
        body: "Release notes",
        assets: [
          { name: "Clef-v1.2.0-macos-arm64.zip", browser_download_url: "https://github.com/Pleidy/clef/releases/download/v1.2.0/Clef-v1.2.0-macos-arm64.zip" },
          { name: "SHA256SUMS.txt", browser_download_url: "https://github.com/Pleidy/clef/releases/download/v1.2.0/SHA256SUMS.txt" },
        ],
      },
    };
  },
});
json(join(root, "package.json"), { name: "clef", version: "1.0.0" });
const up1 = await fakeUpdater.checkForUpdates({ force: true });
assert.equal(up1.hasUpdate, true);
assert.equal(up1.latestVersion, "1.2.0");
assert.equal(up1.assetName, "Clef-v1.2.0-macos-arm64.zip");
assert.equal(checkCount, 1);
const up2 = await fakeUpdater.checkForUpdates({ force: false });
assert.equal(checkCount, 1);
assert.equal(up2.latestVersion, "1.2.0");
console.log("PASS V3 MCP/deep links + V4 CLI auth/redesign + auto-updater: standalone 3-CLI auth, menu bar Option C, zero legacy labels, updater security & ETag");

// Real-time dual-layer streaming regression checks (Claude + Antigravity + worker-exec throttle/redaction)
const { buildCommand: buildClaudeCmd, parseStreamLine: parseClaudeLine } = await import("../adapters/claude.mjs");
const { parseStreamLine: parseAgyLine } = await import("../adapters/antigravity.mjs");
assert(buildClaudeCmd({ prompt: "hi", cwd: root }).args.includes("--include-partial-messages"), "Claude must enable --include-partial-messages");
const claudeCtx = { nativeSessionId: "", lastMessage: "", deniedActions: [] };
assert.deepEqual(parseClaudeLine({ type: "system", subtype: "thinking_tokens", estimated_tokens: 180 }, claudeCtx), [{ type: "stream_delta", thinkingTokens: 180 }]);
// Subagent stream_event must be ignored
assert.deepEqual(parseClaudeLine({ type: "stream_event", parent_tool_use_id: "toolu_sub", event: { type: "content_block_delta", delta: { type: "text_delta", text: "subagent" } } }, claudeCtx), []);
// Main stream_event text_delta + content_block_start + assistant reset + refined Read/Grep labels
assert.deepEqual(parseClaudeLine({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name: "Read" } } }, claudeCtx), [{ type: "stream_delta", activeTool: "Read", reset: ["thinking", "thinkingTokens"] }]);
assert.deepEqual(parseClaudeLine({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hello " } } }, claudeCtx), [{ type: "stream_delta", textDelta: "Hello " }]);
const readEvs = parseClaudeLine({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/tmp/demo/app.js", offset: 10, limit: 20 } }] } }, claudeCtx);
assert.equal(readEvs[0].type, "stream_delta");
assert.equal(readEvs[1].label, "读取文件: app.js");
const grepEvs = parseClaudeLine({ type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Grep", input: { pattern: "liveStream" } }] } }, claudeCtx);
assert.equal(grepEvs[1].label, "搜索代码: liveStream");
const emptyThinkEvs = parseClaudeLine({ type: "assistant", message: { content: [{ type: "thinking", thinking: "", signature: "sig" }] } }, claudeCtx);
assert.deepEqual(emptyThinkEvs, [{ type: "stream_delta", reset: ["thinking", "thinkingTokens"] }]);
const textFinEvs = parseClaudeLine({ type: "assistant", message: { content: [{ type: "text", text: "Hello world" }] } }, claudeCtx);
assert.equal(textFinEvs[0].type, "stream_delta");
assert.deepEqual(textFinEvs[0].reset, ["text"]);
assert.equal(textFinEvs[1].type, "message");
// Antigravity text_delta streaming + DONE reset
const agyCtx = { nativeSessionId: "", lastMessage: "", deniedActions: [] };
assert.deepEqual(parseAgyLine({ event: "step_update", step_update: { step_type: "agent_response", step_index: 1, state: "ACTIVE", text_delta: "Hi " } }, agyCtx), [{ type: "stream_delta", textDelta: "Hi " }]);
const agyDone = parseAgyLine({ event: "step_update", step_update: { step_type: "agent_response", step_index: 1, state: "DONE", text_delta: "there" } }, agyCtx);
assert.equal(agyDone[0].type, "stream_delta");
assert.equal(agyDone[1].type, "message");
assert.equal(agyDone[1].text, "Hi there");
// Worker-exec stream_delta never hits events.jsonl, stream_event skipped from raw.log, split-secret redacted in live.stream
const workerSrc = readFileSync(new URL("../core/worker-exec.mjs", import.meta.url), "utf8").replace(/^import [\s\S]*?;\n/gm, "").replace(/^#!.*\n/, "");
const { EventEmitter: EE } = await import("node:events");
const wChild = new EE(), wLines = new EE();
wChild.stderr = new EE(); wChild.stdout = new EE(); wChild.stdin = { end() {}, on() {} };
const appendedEvs = [], liveWrites = [], stdoutLogs = [];
const pendingTimers = [];
let streamTerminal;
const streamFinished = new Promise((resolve) => { streamTerminal = resolve; });
await vm.runInNewContext(`(async () => {${workerSrc}})()`, {
  process: { argv: ["node", "worker", "j"], env: {}, pid: 99, on() {}, exit() {}, stdout: { write: (s) => stdoutLogs.push(s) }, stderr: { write() {} } },
  console: { log() {}, error() {} }, spawn: () => wChild, createInterface: ({ input }) => input === wChild.stdout ? wLines : new EE(),
  resolvePermissionMode: () => "read-only", trackTurnOutput,
  prepareWorkerCommand: async () => ({ cmdSpec: { bin: "claude", args: [], cwd: root, stdinText: null, sandbox: "plan" }, childEnv: {}, secrets: ["sk-split-secret-9999"] }),
  readFileSync: () => JSON.stringify({ provider: "claude", sessionId: "s-stream", turnId: "t-1", cwd: root, prompt: "test" }), unlinkSync() {},
  normalizeProvider: () => "claude", getAdapter: () => ({ descriptor: claude.descriptor, parseStreamLine: parseClaudeLine, buildCommand: buildClaudeCmd }),
  readLiveState: () => null, appendLog: (_, text) => stdoutLogs.push(text), sanitizeTerminalValue: (v) => v, stripTerminalOsc: (v) => v,
  snapshotDescendants: () => [], signalSnapshot() {}, reapSnapshot: async () => {}, drainSessionQueue: () => new Promise(() => {}),
  beginCheckpoint() {}, finishCheckpoint() {},
  classifyStopCause: () => null, cliAuth: { clearCache() {} },
  ensureDirs() {}, appendEvent: (_id, ev) => appendedEvs.push(ev), writeLiveState: (_id, st) => { liveWrites.push(JSON.parse(JSON.stringify(st))); if (["completed", "failed", "interrupted"].includes(st.status)) streamTerminal(); },
  launchNextBatchTasks() {}, getSessionMeta: () => ({}), upsertSessionMeta() {},
  truncateText: (v, n) => String(v || "").slice(0, n), classifyFinalMessageQuestion: () => ({ waitingInput: false }),
  batchPath() {}, logPath() {}, readJsonSafe() {}, atomicWriteJson() {}, withDirLock: (_, fn) => fn(),
  normalizeUsage: () => null, addUsage: () => null,
  setTimeout: (fn) => { const h = { fn, cleared: false, unref() {} }; pendingTimers.push(h); return h; },
  clearTimeout: (h) => { if (h) h.cleared = true; },
}, { filename: "core/worker-exec.mjs" });
wLines.emit("line", JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "token=sk-split-" } } }));
wLines.emit("line", JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "secret-9999 done" } } }));
for (const t of pendingTimers) if (!t.cleared) t.fn();
assert(appendedEvs.every((e) => e.type !== "stream_delta"), "stream_delta must never be persisted to events.jsonl");
assert(stdoutLogs.every((s) => !s.includes("stream_event")), "stream_event must be excluded from raw.log");
const streamWrite = liveWrites.at(-1);
assert(streamWrite.stream && streamWrite.stream.text.includes("[REDACTED]") && !streamWrite.stream.text.includes("sk-split-secret-9999"), "split secrets must be redacted in live.stream");
wChild.emit("close", 0, null);
await streamFinished;
// Any remaining timer must be cleared and never overwrite finalized status
assert(pendingTimers.every((t) => t.cleared || t.fn() === undefined));
assert.equal(liveWrites.at(-1).stream, null);
assert.notEqual(liveWrites.at(-1).status, "running");
console.log("PASS STREAMING: Claude --include-partial-messages + thinking_tokens + refined labels + Antigravity text_delta + worker-exec dual-layer throttle & split-secret redaction");

// Run optimization-selftest.mjs separately so the concentrated regression never duplicates it.

const pinnedCalls = [];
let releaseWaitSlot;
const waitSlot = new Promise((resolve) => { releaseWaitSlot = resolve; });
const pinned = vm.createContext({ loginShellEnv: async () => ({}), getDescriptor, PROVIDER_IDS, normalizeProvider, readSettings, process: { env: { CLEF_SESSION_ID: "owned-master", AGENT_BRIDGE_ROLE: "master", AGENT_BRIDGE_MASTER_SESSION: "owned-master", AGENT_BRIDGE_CALLER: "claude" }, stdin: {}, stdout: { write: (value) => pinnedCalls.push(JSON.parse(value)) } },
  dispatchTargets, dispatchInstructions, resolveMasterIdentity, recordWaitDeliveries,
  createInterface: () => ({ on() {} }), getSessionMeta: () => ({ sessionId: "owned-master", rootSessionId: "owned-master", sessionRole: "master", activeTurnId: "owned-turn" }), findSessionByNativeId: () => null,
  checkDispatchActor: () => ({ ok: true }), checkDispatchTarget: () => null, setDispatchWaiting: async (_actor, waiting) => { if (!waiting) await waitSlot; },
  waitForTargets: async (opts) => { pinnedCalls.push(opts); return { ok: true, text: "done" }; },
  startBatch: async (opts) => { pinnedCalls.push(opts); return { ok: true, exhausted: true, message: "allowed platform master" }; }, updater: {},
});
vm.runInContext(mcpSource + "\nglobalThis.invoke = callTool; globalThis.toolSchemas = visibleTools();", pinned);
const waitingCall = pinned.invoke(100, "agent_wait", { session_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee:turn_1" });
await new Promise((resolve) => setImmediate(resolve));
assert(!pinnedCalls.some((call) => call.result), "wait response must follow concurrency bookkeeping, since a headless CLI can exit immediately on receipt");
releaseWaitSlot(); await waitingCall;
assert.deepEqual([...pinnedCalls[0].ids], ["aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee:turn_1"]);
await pinned.invoke(101, "agent_batch", { master_session_id: "forged", tasks: [{ session_id: "foreign", prompt: "allowed" }] });
assert.equal(pinnedCalls.at(-1).result.isError, false);
assert.equal(pinnedCalls.at(-2).masterSessionId, "owned-master");
assert.equal(pinnedCalls.at(-2).dispatchFrom.turnId, "owned-turn");
assert(pinned.toolSchemas.find((tool) => tool.name === "agent_start").inputSchema.properties.model_tier);
assert(!pinned.toolSchemas.find((tool) => tool.name === "agent_start").inputSchema.properties.task_mode);
console.log("PASS V3 MCP: model_tier schema/undefined resume; server-owned identity; platform master can operate any session; headless blocking waits");
