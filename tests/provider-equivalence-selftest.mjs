#!/usr/bin/env node
/** Frozen before P1: argv, environment and usage of the three existing CLIs. */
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
const fixture = new URL("./fixtures/provider-equivalence.json", import.meta.url);
const nestedFixture = new URL("./fixtures/provider-equivalence-nested.json", import.meta.url);
const { APP_ROOT, EMPTY_MCP_FILE } = await import("../core/store-base.mjs");
const actual = {}, projected = {};
const snapshotHash = (result) => {
  const childEnv = { ...result.childEnv };
  assert.equal(childEnv.NODE_USE_ENV_PROXY, "1", "C12 enables environment proxies for every driver");
  assert.equal(childEnv.NO_PROXY, "127.0.0.1,localhost");
  assert.equal(childEnv.no_proxy, "127.0.0.1,localhost");
  delete childEnv.NODE_USE_ENV_PROXY;
  delete childEnv.NO_PROXY; delete childEnv.no_proxy;
  const snapshot = JSON.stringify({ ...result.cmdSpec, bin: "$BIN", childEnv, envKeys: Object.keys(childEnv).sort(), secrets: result.secrets })
    .replaceAll(root, "$ROOT").replaceAll(process.execPath, "$NODE").replaceAll(APP_ROOT, "$APP_ROOT");
  return createHash("sha256").update(snapshot).digest("hex");
};
// The original 144 hashes remain an independent oracle. Remove only the exact
// Worker MCP additions and prove every other argv/env byte still matches P1.
function beforeNestedMcp(result, provider, permission, role) {
  const previous = structuredClone(result), args = previous.cmdSpec.args;
  if (role !== "worker" || permission === "read-only") return previous;
  if (provider === "codex") {
    for (let i = args.length - 2; i >= 0; i--) if (args[i] === "-c" && args[i + 1].startsWith("mcp_servers.clef.")) args.splice(i, 2);
    args.splice(args.indexOf("plugins") + 1, 0, "-c", "mcp_servers.clef.enabled=false");
  } else if (provider === "claude") {
    args[args.indexOf("--mcp-config") + 1] = EMPTY_MCP_FILE;
    const index = args.indexOf("--allowed-tools");
    if (index >= 0) {
      const allowed = args[index + 1].split(",").filter((tool) => tool !== "mcp__clef__*");
      if (allowed.length) args[index + 1] = allowed.join(","); else args.splice(index, 2);
    }
    delete previous.childEnv.MCP_TOOL_TIMEOUT;
  }
  return previous;
}
for (const provider of ["codex", "claude", "antigravity"]) {
  for (const permissionMode of ["read-only", "accept-edits", "auto", "turbo"]) {
    for (const mode of ["new", "resume", "fork"]) {
      for (const role of ["master", "worker"]) {
        for (const auth of provider === "claude" ? ["native", "custom", "oauth"] : provider === "codex" ? ["native", "custom"] : ["native"]) {
          const custom = { id: "fixture-provider", protocol: provider === "codex" ? "openai-responses" : "anthropic", baseUrl: "https://fixture.invalid", apiKey: "fixture-key" };
          const settings = { providers: { claude: { authMode: auth === "oauth" ? "oauth" : "native_env", proxyGuard: { enabled: false } } }, customProviders: [custom] };
          const result = await prepareWorkerCommand(registry.getAdapter(provider), {
            provider, permissionMode, mode, role, cwd: root, prompt: "fixture prompt", title: "fixture title",
            nativeSessionId: "fixture-session", model: "fixture-model", effort: "high", allowMcp: ["fixture", "clef"],
            customProviderId: auth === "custom" ? custom.id : "",
          }, {
            settingsReader: () => settings, checkSettingsMode: () => {},
            parentEnv: { PATH: "/fixture/bin", ANTHROPIC_API_KEY: "inherited-key", ANTHROPIC_BASE_URL: "https://inherited.invalid", OPENAI_API_KEY: "inherited-openai", OPENAI_BASE_URL: "https://openai.invalid" },
            proxyCheck: async () => ({ env: { HTTPS_PROXY: "http://127.0.0.1:7897" } }),
            run: async () => ({ stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' }),
          });
          const key = [provider, permissionMode, mode, role, auth].join("/");
          actual[key] = snapshotHash(result);
          projected[key] = snapshotHash(beforeNestedMcp(result, provider, permissionMode, role));
        }
      }
    }
  }
}
assert.deepEqual(projected, JSON.parse(readFileSync(fixture, "utf8")), "only the declared Worker MCP argv/env additions may differ");
if (process.argv.includes("--update-nested-fixture")) writeFileSync(nestedFixture, JSON.stringify(actual, null, 2) + "\n");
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
const baseline = JSON.parse(readFileSync(fixture, "utf8"));
assert.equal(Object.keys(actual).filter((key) => actual[key] !== baseline[key]).length, 45);
console.log(`PASS frozen provider equivalence: 144 argv/env snapshots; 45 Worker MCP changes, 144/144 legacy projections identical; success, signals and usage`);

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
  assert.equal(d.capabilities.streaming, streaming); assert.equal(d.defaults.permissionMode, "auto");
  assert.deepEqual(d.customProtocols, protocols);
}
assert.equal(registry.normalizeProvider(" AGY "), "antigravity");
assert.equal(registry.getDescriptor("unknown"), null);

const store = await import("../core/store.mjs");
assert.deepEqual(store.DEFAULT_SETTINGS.providers.codex.deep, { model: "", effort: "" });
assert.deepEqual(store.DEFAULT_SETTINGS.providers.claude.standard, { model: "", effort: "" });
for (const id of registry.PROVIDER_IDS) {
  assert.deepEqual(store.readSettings(join(root, "missing-settings.json")).providers[id], store.DEFAULT_SETTINGS.providers[id]);
}
