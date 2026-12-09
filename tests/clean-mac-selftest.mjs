#!/usr/bin/env node
/** First-stage clean-Mac contracts. All CLIs, homes, repositories and listeners are fixtures. */
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs";
import { createServer } from "node:net";
import { installFakeClis } from "./fixtures/environment.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "clef-clean-mac-")));
Object.assign(process.env, { HOME: root, ZDOTDIR: root, SHELL: "/bin/zsh", PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"),
  XDG_CONFIG_HOME: join(root, ".config"), DSH_HOME: join(root, ".dsh"), PI_CODING_AGENT_DIR: join(root, ".pi/agent"),
  CLEF_UPDATER_DISABLED: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" });
for (const key of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "CLEF_APP_PATH"]) delete process.env[key];
installFakeClis(root);
const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const json = (file, value) => put(file, JSON.stringify(value));
const appRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const source = (name) => readFileSync(join(appRoot, name), "utf8");
const store = await import("../core/store.mjs");
const registry = await import("../adapters/index.mjs");
const { createIntegrations } = await import("../core/integrations.mjs");
const { isWorkerExecPid, signalSnapshot } = await import("../core/process-tree.mjs");
const { quoteShell } = await import("../core/shell.mjs");
const run = promisify(execFile);

// 1: sqlite import failure, fresh Codex defaults, terminal PATH, stale lock and spaces.
const loader = join(root, "no-sqlite-loader.mjs");
put(loader, `export async function resolve(name, context, next) { if (name === "node:sqlite") throw Error("fixture: unavailable sqlite"); return next(name, context); }`);
const sqlite = await run(process.execPath, ["--experimental-loader", loader, "--input-type=module", "-e", `
  import assert from "node:assert/strict";
  import net from "node:net";
  const reserve=net.createServer();await new Promise(r=>reserve.listen(0,"127.0.0.1",r));process.env.AGENT_BRIDGE_PORT=String(reserve.address().port);await new Promise(r=>reserve.close(r));
  const {server} = await import(${JSON.stringify(new URL("../monitor/server.mjs", import.meta.url).href)});
  await new Promise(r=>server.listen(Number(process.env.AGENT_BRIDGE_PORT),"127.0.0.1",r));
  const base="http://127.0.0.1:"+server.address().port;
  try { for(const route of ["/","/api/providers","/api/sessions"]) assert.equal((await fetch(base+route)).status,200); }
  finally { server.closeAllConnections(); await new Promise(r=>server.close(r)); }
  console.log("sqlite fallback works");
`], { env: process.env, timeout: 25_000 });
assert.match(sqlite.stdout, /sqlite fallback works/);
assert.deepEqual((({ model, effort }) => ({ model, effort }))(store.DEFAULT_SETTINGS.providers.codex.modelProfiles[0]), { model: "", effort: "" });
const codex = registry.getAdapter("codex");
const command = codex.buildCommand({ prompt: "fixture", cwd: root, permissionMode: "read-only" });
assert(!command.args.includes("-m") && !command.args.some((arg) => arg.startsWith("model_reasoning_effort=")));
store.writeSettings({ providers: { codex: { standard: { model: "saved-model", effort: "high" } } } });
assert.equal(store.readSettings().providers.codex.modelProfiles[0].model, "saved-model");
assert.equal((source("desktop/Sources/main.swift").match(/export PATH=\\"\$PATH:\\"/g) || []).length, 2);
put(join(root, ".zprofile"), 'export PATH="$HOME/.volta/bin:$PATH"\n');
const terminalPath = (await run("/bin/zsh", ["-lc", `export PATH="$PATH:"${quoteShell("/fixture/extra path")}; printf %s "$PATH"`], { env: process.env })).stdout;
assert(terminalPath.startsWith(join(root, ".volta/bin") + ":") && terminalPath.endsWith("/fixture/extra path"));
const lock = join(root, "state/integrations.lock"); mkdirSync(lock, { recursive: true });
utimesSync(lock, new Date(Date.now() - 61_000), new Date(Date.now() - 61_000));
await createIntegrations({ home: root, bridgeRoot: root }).toggle("antigravity", true);
assert(!existsSync(lock));
const worker = join(root, "App With Spaces/core/worker-exec.mjs");
put(worker, 'console.log("ready");setInterval(()=>{},1000);');
const sessionId = "fixture-session", jobPath = join(root, `Jobs With Spaces/agent-bridge-job-${sessionId}-1.json`);
const child = spawn(process.execPath, [worker, jobPath], { stdio: ["ignore", "pipe", "pipe"] });
const ended = new Promise((resolve) => child.on("exit", resolve));
await new Promise((resolve) => child.stdout.once("data", resolve));
const ps = () => `${process.execPath} ${worker} ${jobPath}`;
try {
  assert(isWorkerExecPid(child.pid, ps, sessionId));
  assert(!isWorkerExecPid(child.pid, ps, "another-session"));
  signalSnapshot([{ pid: child.pid, ppid: process.pid, pgid: 0 }], child.pid, "SIGTERM");
} finally { try { child.kill("SIGTERM"); } catch {} }
await ended;
assert.match(source("monitor/launch.mjs"), /端口.*是否被占用/);
console.log("PASS clean Mac step 1: missing sqlite still serves HTTP; CLI defaults/preserved presets; login PATH; stale lock; spaced worker interrupt and session check; port diagnostic");

// 2: Exercise the packaged resource entry with an empty home and the minimal PATH.
const bundle = join(root, "Smoke.app/Contents/Resources"); mkdirSync(bundle, { recursive: true });
for (const name of ["adapters", "core", "mcp", "monitor", "mods", "package.json"]) cpSync(join(appRoot, name), join(bundle, "clef", name), { recursive: true });
const spacedNode = join(root, "Node With Spaces/bin"); mkdirSync(spacedNode, { recursive: true }); symlinkSync(process.execPath, join(spacedNode, "node"));
const smoke = await run("/bin/bash", [join(appRoot, "scripts/clean-smoke.sh"), join(root, "Smoke.app")], {
  env: { ...process.env, PATH: spacedNode + ":" + process.env.PATH }, timeout: 30_000,
});
assert.match(smoke.stdout, /PASS standalone: empty HOME/);
assert.match(source("tests/run-regressions.mjs"), /Math\.min\(4, files\.length\)/);
for (const value of ["22.13.0", "lts/*", "node tests/run-regressions.mjs", "scripts/clean-smoke.sh"]) assert(source(".github/workflows/release.yml").includes(value));
console.log("PASS clean Mac step 2: bundle resource smoke in empty HOME/minimal PATH; four-test concurrency; minimum/latest-LTS CI");

// 3: A slow, noisy login shell is the same source for detection and execution.
const overrides = Object.fromEntries(registry.PROVIDER_IDS.map((id) => [id, process.env[registry.getDescriptor(id).binEnv]]));
for (const id of registry.PROVIDER_IDS) {
  const { binName, binEnv } = registry.getDescriptor(id);
  mkdirSync(join(root, ".volta/bin"), { recursive: true });
  symlinkSync(overrides[id], join(root, ".volta/bin", binName));
  delete process.env[binEnv];
}
put(join(root, ".zshrc"), "sleep 5\nprintf 'MOTD\\nnoise\\n'\nexport __MISE_DIFF='first\nsecond=x'\nexport FNM_MULTISHELL_PATH=\"$HOME/fnm path\"\nexport CLEF_PROBE_UNWANTED=ignored\ntrap 'printf debug-noise' DEBUG\n");
const { loginShellEnv, resolveCliBin, PROBE_TIMEOUT_MS } = await import("../core/shell.mjs");
const env = await loginShellEnv();
assert.equal(PROBE_TIMEOUT_MS, 10_000);
assert.equal(env.__MISE_DIFF, "first\nsecond=x");
assert.equal(env.FNM_MULTISHELL_PATH, join(root, "fnm path"));
assert.equal(process.env.CLEF_PROBE_UNWANTED, undefined);
for (const id of registry.PROVIDER_IDS) {
  const descriptor = registry.getDescriptor(id), expected = join(root, ".volta/bin", descriptor.binName);
  assert.equal(descriptor.resolveBin(), expected);
  assert.equal(createIntegrations({ home: root }).getState(true).targets[id].cli.path, expected);
}
put(join(root, ".zshrc"), "");
await loginShellEnv({ refresh: true });
const firstPath = process.env.PATH;
await loginShellEnv({ refresh: true }); assert.equal(process.env.PATH, firstPath, "fresh probes start from the original PATH");
const manual = join(root, "Manual CLI/codex"); put(manual, "#!/bin/sh\necho 1.2.3\n"); chmodSync(manual, 0o700);
store.writeSettings({ providers: { codex: { binPath: manual } } });
process.env.CLEF_CODEX_BIN = overrides.codex;
assert.equal(resolveCliBin("codex", "CLEF_CODEX_BIN"), overrides.codex);
assert.equal(codex.buildCommand({ prompt: "fixture", cwd: root }).bin, overrides.codex);
assert.equal(createIntegrations({ home: root }).getState(true).targets.codex.cli.path, overrides.codex);
const { createCliAuth } = await import("../core/cli-auth.mjs");
const authCalls = [];
await createCliAuth({ run: async (bin, args, options) => { authCalls.push(bin); assert.equal(options.timeout, 10_000); return { stdout: args[0] === "--version" ? "1.2.3" : "Logged in using ChatGPT" }; } }).inspect({ provider: "codex" });
assert(authCalls.length === 2 && authCalls.every((bin) => bin === overrides.codex));
const { prepareWorkerCommand } = await import("../core/launch-context.mjs");
const prepared = await prepareWorkerCommand(codex, { provider: "codex", prompt: "fixture", cwd: root });
assert.equal(prepared.cmdSpec.bin, overrides.codex); assert.equal(prepared.childEnv.NODE_USE_ENV_PROXY, "1");
const { probeInstallation } = await import("../core/cli-install.mjs");
const slow = join(root, "slow-cli"); put(slow, "#!/bin/sh\nsleep 5\necho 1.2.3\n"); chmodSync(slow, 0o700);
assert.equal((await probeInstallation({ ...registry.getDescriptor("codex"), resolveBin: () => slow }, { env: process.env, home: root, run })).version, "1.2.3");
const timeout = await probeInstallation(registry.getDescriptor("codex"), { env: process.env, home: root,
  run: async (_bin, _args, options) => { assert.equal(options.timeout, 10_000); throw Object.assign(new Error("timeout"), { killed: true }); } });
assert.equal(timeout.summary, "检测超时，可重试"); assert.equal(timeout.status, "warn");
console.log("PASS clean Mac step 3: five-second noisy shell, NUL/multiline/mise/fnm filter, original-PATH refresh; six shared resolutions; removed manual path is ignored for detection and execution; five-second CLI; ten-second timeout label; proxy child env");

// 5: Git placeholder detection and missing identity only affect the current invocation.
const { gitReady } = await import("../core/git.mjs");
let checks = 0;
assert.equal(gitReady("/usr/bin/git", (bin, args) => { checks++; assert.equal(bin, "/usr/bin/xcode-select"); assert.deepEqual(args, ["-p"]); throw Error("no CLT"); }, "darwin"), false);
assert(gitReady("/opt/homebrew/bin/git", () => { throw Error("must not probe CLT"); }, "darwin")); assert.equal(checks, 1);
const noGit = await run(process.execPath, ["--input-type=module", "-e", `
  import assert from 'node:assert/strict'; import fs from 'node:fs'; import cp from 'node:child_process'; import {syncBuiltinESMExports} from 'node:module';
  const access=fs.accessSync, exec=cp.execFileSync;
  fs.accessSync=(file,...args)=>{if(String(file).endsWith('/git')) throw Error('missing');return access(file,...args)};
  cp.execFileSync=(bin,...args)=>{assert(!String(bin).endsWith('/git'));return exec(bin,...args)}; syncBuiltinESMExports();
  const {execGit,gitExecutable}=await import(${JSON.stringify(new URL("../core/git.mjs", import.meta.url).href)});
  assert.equal(gitExecutable(),'');assert.throws(()=>execGit(['status']),/未检测到 Git/);
  const {resolveWorktreeRoot}=await import(${JSON.stringify(new URL("../core/runner.mjs", import.meta.url).href)});
  assert.equal(resolveWorktreeRoot(process.env.HOME),process.env.HOME);
`], { env: process.env, timeout: 15_000 });
assert.equal(noGit.stderr.includes("AssertionError"), false);
const repo = join(root, "no-identity-repo"); mkdirSync(repo);
const git = (...args) => execFileSync("/usr/bin/git", ["-C", repo, ...args], { env: process.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
git("init", "-b", "main"); put(join(repo, "base"), "base"); git("add", ".");
git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "commit", "-m", "base");
const { makeWorktree, mergeWorktree } = await import("../core/worktrees.mjs");
const worktree = makeWorktree(repo, "codex", "identity", "identity"); put(join(worktree.worktree, "change"), "change");
assert.equal(mergeWorktree(worktree, "identity fallback", true).ok, true);
assert.equal(git("log", "-1", "--format=%an <%ae>"), "Clef <clef@localhost>");
assert.throws(() => git("config", "user.email"));

// Six integration formats flag missing node/server paths and reuse their existing repair actions.
const integrationRoot = join(root, "integrations"), mcpScript = join(integrationRoot, "mcp/server.mjs"); put(mcpScript, "// fixture");
const managedNode = join(root, "runtime/current/bin/node"); mkdirSync(dirname(managedNode), { recursive: true }); symlinkSync(process.execPath, managedNode);
const files = Object.assign({}, ...registry.PROVIDER_IDS.map((id) => registry.getDescriptor(id).integration.files(root)));
const integrations = createIntegrations({ home: root, bridgeRoot: integrationRoot, nodePath: managedNode, commandRunner: async (_bin, args) => {
  if (args[0] === "--version") return { stdout: "1.2.3" };
  const id = args.includes("-s") ? "claude" : "codex";
  if (id === "codex") put(files.codex, args[1] === "remove" ? "" : `[mcp_servers.clef]\ncommand = ${JSON.stringify(managedNode)}\nargs = [${JSON.stringify(mcpScript)}]\n`);
  else json(files.claude, { mcpServers: args[1] === "remove" ? {} : { clef: { command: managedNode, args: [mcpScript] } } });
  return { stdout: "ok" };
} });
for (const id of registry.PROVIDER_IDS) process.env[registry.getDescriptor(id).binEnv] = overrides[id];
for (const id of registry.PROVIDER_IDS) {
  await integrations.toggle(id, true);
  assert.equal(integrations.getState(true).targets[id].needsRepair, false, id);
}
const dshText = readFileSync(files.dsh, "utf8"), dshState = registry.getDescriptor("dsh").integration.state;
json(files.dsh, [null, { insert: [null, { id: "clef-mcp", config: { command: managedNode, args: [mcpScript] } }] }]);
assert.equal(dshState({ files }).needsRepair, false, "null dsh rows do not prevent MCP status inspection"); put(files.dsh, dshText);
for (const file of new Set(Object.values(files))) if (existsSync(file) && file !== files.skill) {
  const text = readFileSync(file, "utf8"); if (text.includes(managedNode)) put(file, text.replaceAll(managedNode, "/missing/node"));
}
for (const id of registry.PROVIDER_IDS) assert.equal(integrations.getState(true).targets[id].needsRepair, true, id);
for (const id of registry.PROVIDER_IDS) await integrations.toggle(id, true);
for (const file of new Set(Object.values(files))) if (existsSync(file) && file !== files.skill) {
  const text = readFileSync(file, "utf8"); if (text.includes(mcpScript)) put(file, text.replaceAll(mcpScript, "/missing/server.mjs"));
}
for (const id of registry.PROVIDER_IDS) assert.equal(integrations.getState(true).targets[id].needsRepair, true, id);
for (const id of registry.PROVIDER_IDS) { await integrations.toggle(id, true); assert.equal(integrations.getState(true).targets[id].needsRepair, false, id); }
console.log("PASS clean Mac step 5: Apple Git alone checks CLT; missing Git never invoked; no-identity commit and merge without config changes; all six MCP formats detect missing command/args and repair with stable runtime path");

// Review: a live owner remains exclusive beyond ten seconds; dead/expired owners recover.
const lockRoot = join(root, "lock-review"), lockDirectory = join(lockRoot, "state/integrations.lock");
let entered, release;
const holding = new Promise((resolve) => { entered = resolve; }), gate = new Promise((resolve) => { release = resolve; });
const first = createIntegrations({ home: root, bridgeRoot: lockRoot, commandRunner: async (_bin, args) => {
  if (args[0] !== "--version") { entered(); await gate; }
  return { stdout: "1.2.3" };
} });
let secondEntered = false;
const second = createIntegrations({ home: root, bridgeRoot: lockRoot, commandRunner: async (_bin, args) => {
  if (args[0] !== "--version") secondEntered = true;
  return { stdout: "1.2.3" };
} });
const firstChange = first.toggle("codex", true); await holding;
assert.equal(Number(readFileSync(join(lockDirectory, "pid"), "utf8")), process.pid);
utimesSync(lockDirectory, new Date(Date.now() - 11_000), new Date(Date.now() - 11_000));
const secondChange = second.toggle("codex", true);
await new Promise((resolve) => setTimeout(resolve, 150)); assert.equal(secondEntered, false);
release(); await Promise.all([firstChange, secondChange]); assert(secondEntered && !existsSync(lockDirectory));
const dead = spawn(process.execPath, ["-e", ""], { stdio: "ignore" }); await new Promise((resolve) => dead.on("exit", resolve));
mkdirSync(lockDirectory); put(join(lockDirectory, "pid"), String(dead.pid));
await second.toggle("codex", true); assert(!existsSync(lockDirectory), "a dead owner is reclaimed without waiting sixty seconds");
mkdirSync(lockDirectory); put(join(lockDirectory, "pid"), String(process.pid));
utimesSync(lockDirectory, new Date(Date.now() - 61_000), new Date(Date.now() - 61_000));
await second.toggle("codex", true); assert(!existsSync(lockDirectory));
console.log("PASS review lock: live eleven-second owner stays exclusive; PID recorded; dead owner and sixty-second orphan recover");

const durations = [];
await createCliAuth({ env: { ...process.env }, run: async (_bin, args, options) => {
  durations.push([args[0], options.timeout]); return { stdout: args[0] === "--version" ? "1.5.25" : "limit remaining" };
} }).inspect({ provider: "antigravity" });
assert.deepEqual(durations, [["--version", 10_000], ["usage", 18_000]]);
console.log("PASS review timeouts: short version probe raised to ten seconds; agy auth keeps eighteen seconds");

// A force refresh retries Apple's CLT check without restarting the monitor.
const { gitExecutable, resetGitCache } = await import("../core/git.mjs");
const originalExec = childProcess.execFileSync;
const originalAccess = fs.accessSync;
fs.accessSync = (file, ...args) => {
  if (String(file).endsWith("/git") && !["/usr/bin/git", "/bin/git"].includes(file)) throw Error("fixture: no standalone Git");
  return originalAccess(file, ...args);
};
let cltInstalled = false, cltChecks = 0;
childProcess.execFileSync = (bin, ...args) => {
  if (bin === "/usr/bin/xcode-select") { cltChecks++; if (!cltInstalled) throw Error("fixture: no CLT"); return ""; }
  return originalExec(bin, ...args);
};
syncBuiltinESMExports();
const reservation = createServer(); await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port); await new Promise((resolve) => reservation.close(resolve));
const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
try {
  // Keep the Apple-placeholder branch deterministic on hosts with Homebrew Git as well.
  const originalPath = process.env.PATH; process.env.PATH = "/usr/bin:/bin";
  resetGitCache(); assert.equal(gitExecutable(), ""); cltInstalled = true; assert.equal(gitExecutable(), "");
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(base + "/api/cli-auth?provider=codex&force=1")).status, 200);
  assert.equal((await (await fetch(base + "/api/bridge-info")).json()).gitAvailable, true);
  assert.equal(cltChecks, 2); process.env.PATH = originalPath;
} finally {
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
  childProcess.execFileSync = originalExec; fs.accessSync = originalAccess; syncBuiltinESMExports(); resetGitCache();
}
console.log("PASS review Git: force re-detection clears the cached unavailable Apple Git result");

const warmHome = join(root, "warm-mcp"), warmShell = join(root, "warm-shell"); mkdirSync(warmHome);
put(warmShell, '#!/bin/sh\nprintf started > "$HOME/probe-started"\nexec /bin/bash "$@"\n'); chmodSync(warmShell, 0o700);
const mcp = spawn(process.execPath, [join(appRoot, "mcp/server.mjs")], { env: { ...process.env, HOME: warmHome, ZDOTDIR: warmHome, SHELL: warmShell,
  CLEF_HOME: join(warmHome, ".clef"), CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", AGENT_BRIDGE_MASTER_SESSION: "" }, stdio: ["pipe", "pipe", "pipe"] });
const mcpEnded = new Promise((resolve) => mcp.on("exit", resolve));
try {
  for (let n = 0; n < 100 && !existsSync(join(warmHome, "probe-started")); n++) await new Promise((resolve) => setTimeout(resolve, 25));
  assert(existsSync(join(warmHome, "probe-started")), "MCP starts the environment probe before any dispatch request");
} finally { mcp.kill("SIGTERM"); await mcpEnded; }
console.log("PASS review MCP: login-shell environment warms in the background before the first Worker request");
