#!/usr/bin/env node
/** Phase two argv/environment snapshots for all modes of the three existing CLIs. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { installFakeClis } from "./fixtures/environment.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-equivalence-"));
os.homedir = () => root;
syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home") });
installFakeClis(root);
mkdirSync(join(root, ".codex"), { recursive: true });
writeFileSync(join(root, ".codex/config.toml"), "[mcp_servers.clef]\n[mcp_servers.fixture]\n");
const registry = await import("../adapters/index.mjs");
const { prepareWorkerCommand } = await import("../core/launch-context.mjs");
const { normalizeUsage, addUsage } = await import("../core/usage.mjs");
const agyCapabilities = (await import("../adapters/antigravity.mjs")).checkAgyVersion().capabilities;
const nestedFixture = new URL("./fixtures/provider-equivalence-nested.json", import.meta.url);
const { APP_ROOT } = await import("../core/store-base.mjs");
const actual = {};
const snapshotHash = (result, custom) => {
  const childEnv = { ...result.childEnv };
  assert.equal(childEnv.NODE_USE_ENV_PROXY, "1", "C12 enables environment proxies for every driver");
  const noProxy = custom ? "127.0.0.1,localhost,::1" : "127.0.0.1,localhost";
  assert.equal(childEnv.NO_PROXY, noProxy);
  assert.equal(childEnv.no_proxy, noProxy);
  delete childEnv.NODE_USE_ENV_PROXY;
  delete childEnv.NO_PROXY; delete childEnv.no_proxy;
  const snapshot = JSON.stringify({ ...result.cmdSpec, bin: "$BIN", childEnv, envKeys: Object.keys(childEnv).sort(), secrets: result.secrets })
    .replaceAll(root, "$ROOT").replaceAll(process.execPath, "$NODE").replaceAll(APP_ROOT, "$APP_ROOT").replace(/worker-claude-[a-f0-9]{12}-mcp/g, "worker-claude-$CWD-mcp");
  return createHash("sha256").update(snapshot).digest("hex");
};
for (const provider of ["codex", "claude", "antigravity"]) {
  for (const permissionMode of ["read-only", "ask", "auto-review", "full-access"]) {
    for (const mode of ["new", "resume", "fork"]) {
      for (const role of ["master", "worker"]) {
        for (const auth of provider === "claude" ? ["native", "custom", "oauth"] : provider === "codex" ? ["native", "custom"] : ["native"]) {
          const custom = { id: "fixture-provider", protocol: provider === "codex" ? "openai-responses" : "anthropic", baseUrl: "https://fixture.invalid", apiKey: "fixture-key" };
          const settings = { providers: { claude: { authMode: auth === "oauth" ? "oauth" : "native_env", proxyGuard: { enabled: false } } }, customProviders: [custom] };
          const result = await prepareWorkerCommand(registry.getAdapter(provider), {
            provider, capabilities: agyCapabilities, permissionMode, readOnly: permissionMode === "read-only", mode, role, cwd: root, prompt: "fixture prompt", title: "fixture title",
            nativeSessionId: "fixture-session", model: "fixture-model", effort: "high", allowMcp: ["fixture", "clef"],
            customProviderId: auth === "custom" ? custom.id : "",
          }, {
            settingsReader: () => settings, checkSettingsMode: () => {},
            parentEnv: { PATH: "/fixture/bin", ANTHROPIC_API_KEY: "inherited-key", ANTHROPIC_BASE_URL: "https://inherited.invalid", OPENAI_API_KEY: "inherited-openai", OPENAI_BASE_URL: "https://openai.invalid" },
            proxyCheck: async () => ({ env: { HTTPS_PROXY: "http://127.0.0.1:7897" } }),
            run: async () => ({ stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' }),
          });
          const key = [provider, permissionMode, mode, role, auth].join("/");
          if (provider === "claude" && mode === "fork") {
            assert.equal(result.cmdSpec.args[result.cmdSpec.args.indexOf("--resume") + 1], "fixture-session");
            assert(result.cmdSpec.args.includes("--fork-session"));
          }
          if (auth === "custom") assert.equal(result.childEnv.HTTPS_PROXY, undefined, "代理端不继承执行端 proxyGuard");
          actual[key] = snapshotHash(result, auth === "custom");
        }
      }
    }
  }
}
if (process.argv.includes("--update-nested-fixture")) {
  const previous = JSON.parse(readFileSync(nestedFixture, "utf8"));
  for (const [key, value] of Object.entries(actual)) if (!key.endsWith("/custom")) assert.equal(value, previous[key], key);
  writeFileSync(nestedFixture, JSON.stringify(actual, null, 2) + "\n");
}
assert.deepEqual(actual, JSON.parse(readFileSync(nestedFixture, "utf8")));
const raw = { input_tokens: 10, cached_input_tokens: 4, cache_write_input_tokens: 2, cache_read_input_tokens: 3,
  cache_creation_input_tokens: 5, output_tokens: 7, reasoning_output_tokens: 2, output_tokens_details: { thinking_tokens: 6 } };
assert.deepEqual(normalizeUsage("codex", raw), { input: 10, cacheRead: 4, cacheWrite: 2, output: 7, reasoning: 2, total: 17 });
assert.deepEqual(normalizeUsage("claude", raw), { input: 18, cacheRead: 3, cacheWrite: 5, output: 7, reasoning: 6, total: 25 });
assert.equal(normalizeUsage("antigravity", raw), null);
assert.equal(addUsage({ total: 17, estimatedOnly: true }, { total: 25 }).total, 42);
const worker = readFileSync(new URL("../core/worker-exec.mjs", import.meta.url), "utf8");
assert(worker.includes("adapter.descriptor.interruptSignal"));
assert(worker.includes('!ctx.seenResultEvent || ctx.isError'));
assert(worker.includes('ctx.isError || (code !== 0 && !ctx.turnCompleted)'));
assert(worker.includes("adapter.descriptor.mergeUsage(prevMeta, ctx.usage)"));
assert(worker.includes('adapter.descriptor.successRule === "resultEvent"'));
const previous = { usage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 2, reasoning: 0, total: 3 }, rawUsage: { old: true } };
assert.deepEqual(registry.getDescriptor("codex").mergeUsage(previous, raw), { usage: normalizeUsage("codex", raw) });
assert.deepEqual(registry.getDescriptor("claude").mergeUsage(previous, raw), { usage: { input: 19, cacheRead: 3, cacheWrite: 5, output: 9, reasoning: 6, total: 28 } });
assert.deepEqual(registry.getDescriptor("antigravity").mergeUsage(previous, raw), { rawUsage: raw });
for (const id of registry.PROVIDER_IDS) assert.deepEqual(registry.getDescriptor(id).mergeUsage(previous, null), id === "antigravity" ? { rawUsage: previous.rawUsage } : { usage: previous.usage });
console.log(`PASS provider equivalence: 144 phase-two argv/env snapshots; success, signals and usage`);

assert.deepEqual(registry.PROVIDER_IDS.slice(0, 3), ["codex", "claude", "antigravity"]);
assert.deepEqual(registry.visibleProviderIds(), []);
assert.deepEqual(registry.PROVIDER_IDS.slice(0, 3).map((id) => registry.getDescriptor(id).order), [10, 20, 30]);
for (const [id, signal, success, wait, fork, streaming, protocols] of [
  ["codex", "SIGTERM", "exitCode", "blocking", true, "block", ["openai-responses"]],
  ["claude", "SIGTERM", "exitCode", "background-bash", false, "token", ["anthropic"]],
  ["antigravity", "SIGINT", "resultEvent", "background-generic", false, "token", []],
]) {
  const d = registry.getDescriptor(id);
  assert.equal(d.interruptSignal, signal); assert.equal(d.successRule, success);
  assert.equal(d.callerWaitStrategy, wait); assert.equal(d.capabilities.fork, fork);
  assert.equal(d.capabilities.streaming, streaming); assert.equal(d.defaults.permissionMode, "ask");
  assert.deepEqual(d.customProtocols, protocols);
}
assert.equal(registry.normalizeProvider(" AGY "), "antigravity");
assert.equal(registry.getDescriptor("unknown"), null);

const store = await import("../core/store.mjs");
assert.equal(store.DEFAULT_SETTINGS.providers.codex.modelProfiles[0].id, "default");
assert.equal(store.DEFAULT_SETTINGS.providers.codex.modelProfiles[0].model, "");
assert.equal(store.DEFAULT_SETTINGS.providers.claude.modelProfiles[0].effort, "");
for (const id of registry.PROVIDER_IDS) {
  assert.deepEqual(store.readSettings(join(root, "missing-settings.json")).providers[id], store.DEFAULT_SETTINGS.providers[id]);
}
