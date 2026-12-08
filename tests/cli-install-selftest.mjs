#!/usr/bin/env node
/** Installation/authentication diagnostics with fake bins, PATH and isolated state. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";

const root = mkdtempSync(join(tmpdir(), "clef-cli-install-"));
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLAUDE_CONFIG_DIR: join(root, ".claude"),
  CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const binDir = join(root, "test-bin"); mkdirSync(binDir);
const stateFile = join(root, "cli-state.json"), helper = join(root, "fake-install.mjs");
const fixture = fileURLToPath(new URL("./fixtures/fake-cli.mjs", import.meta.url));
writeFileSync(helper, `import { readFileSync } from 'node:fs';
const id = process.argv.splice(2, 1)[0], args = process.argv.slice(2), state = JSON.parse(readFileSync(${JSON.stringify(stateFile)}))[id];
if (args.includes('--version')) { console.log(state.version); process.exit(0); }
if (args.includes('--help')) { console.log('--disable-slash-commands'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log(state.auth ? 'Logged in using ChatGPT' : 'Not logged in'); process.exit(state.auth ? 0 : 1); }
if (args.includes('auth') && args.includes('status')) { console.log(JSON.stringify({ loggedIn: state.auth, authMethod: state.auth ? 'claude.ai' : 'none' })); process.exit(state.auth ? 0 : 1); }
if (args[0] === 'auth' && args[1] === 'list') { console.log(state.auth ? '1 credential' : '0 credentials'); process.exit(0); }
if (args.includes('--list-models')) { console.log(state.auth ? 'fixture model 128K 8K' : 'provider model context output'); process.exit(0); }
if (args[0] === 'usage') { if (state.auth) console.log('Gemini Models\\tWeekly Limit Remaining\\t85%'); else console.error('You are not logged in'); process.exit(state.auth ? 0 : 1); }
process.env.CLEF_FIXTURE_PROVIDER = id;
await import(${JSON.stringify(new URL(`file://${fixture}`).href)});
`);
const registry = await import("../adapters/index.mjs");
const { createCliAuth, cliAuth } = await import("../core/cli-auth.mjs");
const store = await import("../core/store.mjs");
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const versions = { codex: "0.173.0", claude: "2.1.337", antigravity: "1.5.25", opencode: "1.2.9", pi: "1.8.0", dsh: "0.2.2-rc.5" };
const states = Object.fromEntries(Object.entries(versions).map(([id, version]) => [id, { version, auth: false }]));
const save = () => writeFileSync(stateFile, JSON.stringify(states)); save();
const bins = {};
for (const id of registry.PROVIDER_IDS) {
  const descriptor = registry.getDescriptor(id), file = join(binDir, descriptor.binName);
  writeFileSync(file, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(helper)} ${quote(id)} "$@"\n`, { mode: 0o700 });
  bins[id] = file; process.env[descriptor.binEnv] = file;
}
const env = { ...process.env, PATH: binDir, DEEPSEEK_API_KEY: "", ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "",
  CLAUDE_CODE_USE_BEDROCK: "", CLAUDE_CODE_USE_VERTEX: "", CLAUDE_CODE_USE_FOUNDRY: "" };
const inspector = createCliAuth({ home: root, env });
const inspect = async (id, force = true) => (await inspector.inspect({ provider: id, force })).auth[id];
const socket = createServer(); await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(socket.address().port); await new Promise((resolve) => socket.close(resolve));
const { server, providersPayload } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}`;
const clients = [];
try {
  for (const id of registry.PROVIDER_IDS) {
    const descriptor = registry.getDescriptor(id), install = descriptor.install;
    assert(install.commands.length && install.authCommand && install.authText && install.requirements.length);
    assert.match(install.docsUrl, /^https:\/\//);
    env[descriptor.binEnv] = join(root, `missing-${id}`);
    const missing = await inspect(id); assert.equal(missing.status, "missing", id); assert.equal(missing.installed, false); assert(missing.summary.includes(descriptor.label));
    env[descriptor.binEnv] = bins[id];
    const unauth = await inspect(id); assert.equal(unauth.status, "unauthenticated", id); assert.equal(unauth.version, versions[id]);
    states[id].auth = true; save(); if (id === "dsh") env.DEEPSEEK_API_KEY = "fake-key";
    assert.equal((await inspect(id, false)).status, "unauthenticated", "cached status before re-detection");
    const ok = await inspect(id); assert.equal(ok.status, "ok", id); assert(ok.requirements.some((entry) => entry.ok === true));
    states[id].auth = false; save(); if (id === "dsh") env.DEEPSEEK_API_KEY = "";
  }
  states.antigravity.version = "1.0.0"; save();
  const oldCli = await inspect("antigravity"); assert.equal(oldCli.status, "version-unmet"); assert(oldCli.summary.includes("1.0.0") && oldCli.summary.includes("1.1.1"));
  states.antigravity.version = versions.antigravity; save();
  const node = join(binDir, "node");
  for (const id of ["pi", "dsh"]) {
    const descriptor = registry.getDescriptor(id), original = readFileSync(bins[id], "utf8");
    writeFileSync(bins[id], "#!/usr/bin/env node\n// fake Node CLI for the runtime-version check\n");
    writeFileSync(node, "#!/bin/sh\nprintf '20.0.0\\n'\n", { mode: 0o700 });
    const unmet = await inspect(id); assert.equal(unmet.status, "version-unmet", id); assert.equal(unmet.nodeVersion, "20.0.0");
    assert(unmet.summary.includes(descriptor.install.nodeMinVersion));
    writeFileSync(bins[id], original);
    assert.notEqual((await inspect(id)).status, "version-unmet", "working wrapper is not rejected using Clef's own Node version");
  }
  for (const id of ["opencode", "pi", "dsh"]) {
    const descriptor = registry.getDescriptor(id); delete env[descriptor.binEnv];
    assert.equal(descriptor.resolveBin({ env, home: root }), bins[id], "PATH search matches execution");
    env[descriptor.binEnv] = bins[id];
  }
  states.codex.version = "0.0.1"; states.codex.auth = true; save();
  assert.equal((await inspect("codex")).status, "ok", "unconfirmed CLI minimum does not become a tested-version gate");
  states.codex.version = versions.codex; states.codex.auth = false; save();
  console.log("PASS install probes: all six missing/unauthenticated/ok and cached refresh; minimum agy/Node version-unmet; executable PATH/override; working wrappers and unconfirmed minimum stay open");

  store.writeSettings({ providers: Object.fromEntries(registry.PROVIDER_IDS.map((id) => [id, { enabled: true }])) });
  const payload = providersPayload();
  assert(!Object.hasOwn(payload, "defaultProvider"));
  assert.equal(payload.providers.length, 6); assert.equal(payload.allProviders.length, 6);
  assert(payload.allProviders.every((entry) => entry.install)); assert(payload.installActivation.includes("刷新登录 shell 环境，无需重启"));
  const initial = await (await fetch(`${url}/api/cli-auth?provider=codex&force=1`)).json(); assert.equal(initial.auth.codex.status, "unauthenticated");
  const authEnv = Object.fromEntries(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"].map((key) => [key, ""]));
  const client = mcpClient({ ...authEnv, CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", DEEPSEEK_API_KEY: "" }); clients.push(client);
  // An unconfirmed login does not block: the start goes through and carries the auth command.
  const unauthStart = await client.call("agent_start", { provider: "codex", prompt: "unauthenticated still starts", cwd: root });
  assert(!unauthStart.isError, toolText(unauthStart)); assert(toolText(unauthStart).includes("codex login"));
  const unauthId = toolText(unauthStart).match(/^session_id: (\S+)/m)[1];
  for (const stop = Date.now() + 10_000; store.readLiveState(unauthId)?.status !== "completed" && Date.now() < stop;) await new Promise((resolve) => setTimeout(resolve, 25));
  // A missing executable blocks every provider with install guidance.
  const missingBins = Object.fromEntries(registry.PROVIDER_IDS.map((id) => [registry.getDescriptor(id).binEnv, join(root, `missing-${id}`)]));
  const allMissing = mcpClient({ ...authEnv, ...missingBins, CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "" }); clients.push(allMissing);
  for (const id of registry.PROVIDER_IDS) {
    const result = await allMissing.call("agent_start", { provider: id, prompt: "blocked before spawning", cwd: root });
    assert(result.isError, `${id}: ${toolText(result)}`); const text = toolText(result);
    assert(text.includes(registry.getDescriptor(id).install.docsUrl)); assert(text.includes(registry.getDescriptor(id).install.commands[0].command));
    assert(text.includes("重新检测") && text.includes("认证"));
  }
  const batch = await allMissing.call("agent_batch", { provider: "codex", cwd: root, tasks: [{ provider: "codex", prompt: "missing A" }, { provider: "pi", prompt: "missing B" }] });
  assert(batch.isError); assert(toolText(batch).includes("codex login") && toolText(batch).includes("pi-coding-agent"));
  const missingClient = mcpClient({ ...authEnv, CLEF_CODEX_BIN: join(root, "does-not-exist"), CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "" }); clients.push(missingClient);
  const missingTool = await missingClient.call("agent_start", { provider: "codex", cwd: root, prompt: "not installed" });
  assert(missingTool.isError); assert(toolText(missingTool).includes("未找到可运行的 Codex"));
  const oldClient = mcpClient({ ...authEnv, CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "" }); clients.push(oldClient);
  states.antigravity.version = "1.0.0"; save();
  const oldTool = await oldClient.call("agent_start", { provider: "antigravity", cwd: root, prompt: "old CLI" });
  assert(oldTool.isError); assert(toolText(oldTool).includes("1.0.0") && toolText(oldTool).includes("1.1.1"));
  states.antigravity.version = versions.antigravity; save();

  states.codex.auth = true; save();
  const refreshed = await (await fetch(`${url}/api/cli-auth?provider=codex&force=1`)).json(); assert.equal(refreshed.auth.codex.status, "ok");
  const ready = await client.call("agent_start", { provider: "codex", cwd: root, prompt: "ready after re-detection" });
  assert(!ready.isError, toolText(ready));
  const sessionId = toolText(ready).match(/^session_id: (\S+)/m)[1];
  const deadline = Date.now() + 10_000;
  while (store.readLiveState(sessionId)?.status !== "completed" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(store.readLiveState(sessionId)?.status, "completed");
  console.log("PASS install MCP/API: six auth failures include official commands/docs; missing and old-version diagnostics; batch refuses before spawning; UI re-detection invalidates MCP cache and enables a real fake-CLI start; six settings entries with explicit per-driver enable settings");
} finally {
  for (const client of clients) client.close();
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && Object.values(store.readSessionsIndex().sessions).some((meta) => {
    const pid = store.readLiveState(meta.sessionId)?.pid;
    return pid && store.isPidAlive(pid);
  })) await new Promise((resolve) => setTimeout(resolve, 25));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
