import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const home = mkdtempSync(join(tmpdir(), "clef-native-relay-"));
const file = (directory, name, value) => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, name), value);
};
Object.assign(process.env, { HOME: home, SHELL: "/bin/zsh", ZDOTDIR: home, CLEF_HOME: join(home, ".clef"),
  CLEF_CODEX_HOME: join(home, "bridge"), CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude") });
const { loginShellEnv, cliExecutionEnv } = await import("../core/shell.mjs");
const { prepareWorkerCommand } = await import("../core/launch-context.mjs");
const { getAdapter } = await import("../adapters/index.mjs");
const secret = "clef-test-only-token";
const codexDir = join(home, "codex-selected"), claudeDir = join(home, "claude-selected");
file(home, ".zshrc", `export CODEX_HOME="${codexDir}" CLAUDE_CONFIG_DIR="${claudeDir}" ANY_RELAY_CREDENTIAL="${secret}" ANTHROPIC_AUTH_TOKEN="${secret}"\n`);
file(codexDir, "config.toml", `profile = 'routed'
[profiles.routed]
model_provider = 'test.provider'
[model_providers."test.provider"]
base_url = 'http://127.0.0.1:15721/v1'
env_key = 'ANY_RELAY_CREDENTIAL'
`);
file(claudeDir, "settings.json", '{"env":{"ANTHROPIC_BASE_URL":"http://127.0.0.1:15721"}}');
try {
  const shell = await loginShellEnv();
  assert(!JSON.stringify(shell).includes(secret));
  assert.equal(process.env.ANY_RELAY_CREDENTIAL, undefined);
  const env = cliExecutionEnv();
  const cfg = { providers: { claude: { authMode: "native_env" }, codex: {}, antigravity: {} }, customProviders: [] };
  const settingsReader = () => cfg;
  const job = { cwd: home, mode: "new", prompt: "test", readOnly: true };
  const options = { settingsReader, proxyCheck: async () => ({ env: {} }) };
  const codex = getAdapter("codex");
  const codexProbe = async (stdout, execution = env) => codex.descriptor.authProbe({ home, env: execution,
    run: async (_bin, _args, opts) => { assert.equal(opts.env.CODEX_HOME, process.env.CLEF_CODEX_HOME); return { stderr: stdout }; } });
  const route = await codexProbe("API key configured (unverified)");
  assert.deepEqual([route.method, route.status, route.loggedIn], ["relay", "ok", false]);
  const launch = await prepareWorkerCommand(codex, { ...job, provider: "codex" }, options);
  assert.equal(launch.childEnv.ANY_RELAY_CREDENTIAL, secret);
  assert.equal(realpathSync(join(launch.childEnv.CODEX_HOME, "config.toml")), realpathSync(join(codexDir, "config.toml")));
  assert(!JSON.stringify([route, launch.cmdSpec]).includes(secret));
  assert.equal((await codexProbe("API key configured", { ...env, ANY_RELAY_CREDENTIAL: "" })).status, "warn");
  const second = join(home, "other-codex");
  file(second, "config.toml", "");
  assert.equal((await codexProbe("Not logged in", { ...env, CODEX_HOME: second })).status, "unauthenticated");
  assert.equal((await codexProbe("API key configured (unverified)", { ...env, CODEX_HOME: second })).method, "api_key");
  assert.equal((await codexProbe("Logged in using ChatGPT", { ...env, CODEX_HOME: second })).method, "chatgpt");
  console.log("PASS Codex native provider selection, CLI login formats, missing env_key and switched isolated home");

  const claude = getAdapter("claude");
  let args, probeEnv;
  const probe = () => claude.descriptor.authProbe({ home, env, settingsReader, run: async (_bin, argv, opts) => {
    args = argv; probeEnv = opts.env; return { stdout: '{"loggedIn":false,"authMethod":"none"}' };
  } });
  const native = await probe();
  assert.equal(native.method, "relay");
  assert.deepEqual(args, ["auth", "status"]);
  const worker = await prepareWorkerCommand(claude, { ...job, provider: "claude" }, options);
  assert.equal(probeEnv.ANTHROPIC_AUTH_TOKEN, secret);
  assert.equal(worker.childEnv.ANTHROPIC_AUTH_TOKEN, probeEnv.ANTHROPIC_AUTH_TOKEN);
  assert(!JSON.stringify([native, worker.cmdSpec]).includes(secret));
  cfg.providers.claude.authMode = "oauth";
  assert.equal((await probe()).status, "unauthenticated");
  assert.equal(probeEnv.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(probeEnv.ANTHROPIC_BASE_URL, "https://api.anthropic.com");
  assert(args.includes("--settings"));
  file(home, ".zshrc", "\n");
  await loginShellEnv({ refresh: true });
  assert.equal(cliExecutionEnv().ANY_RELAY_CREDENTIAL, undefined);
  console.log("PASS Claude effective settings directory, shell-only credential, OAuth isolation and refresh");

  const agy = getAdapter("antigravity");
  const gatewayDir = join(home, ".gemini/config");
  file(gatewayDir, "config.json", JSON.stringify({ gateway: { enabled: true, url: "http://localhost:5000", apiKey: secret } }));
  let usageCalls = 0;
  const agyProbe = (extra = {}) => agy.descriptor.authProbe({ home, env: { ...env, ...extra }, now: Date.now, stateDir: home, run: async () => {
    usageCalls++; throw Object.assign(new Error("not logged in"), { code: 1, stderr: "Please sign in" });
  } });
  const gateway = await agyProbe();
  assert.equal(gateway.method, "relay");
  assert.equal(usageCalls, 0);
  assert(!JSON.stringify(gateway).includes(secret));
  file(gatewayDir, "config.json", '{"gateway":{"enabled":false,"url":"http://localhost:5000"}}');
  assert.equal((await agyProbe()).status, "unauthenticated");
  assert.equal(usageCalls, 1);
  assert.equal((await agyProbe({ AGY_LLM_GATEWAY_URL: "https://relay.invalid" })).method, "relay");
  assert.equal((await agyProbe({ AGY_LLM_GATEWAY_URL: "bad address" })).status, "warn");
  console.log("PASS Antigravity gateway and account probes, disabled gateway and invalid URL");
} finally {
  rmSync(home, { recursive: true, force: true });
}
