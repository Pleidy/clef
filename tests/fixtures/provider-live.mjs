#!/usr/bin/env node
/** MANUAL real-model validation. Not run by regressions.
 * CLEF_LIVE_API_KEY must be explicitly supplied; no native credentials are read.
 * CLEF_*_BIN overrides select disposable CLI installations. Every run gets a new HOME/XDG/state.
 * node tests/fixtures/provider-live.mjs <opencode|pi|dsh> <protocol> <baseUrl> <model> [S1|S3|S4|S8|S9|S10]
 * S1 also resumes and (where supported) forks. S8 delegates only to a fake 65s child.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
const [provider, protocol, baseUrl, model, scene = "S1"] = process.argv.slice(2);
const key = process.env.CLEF_LIVE_API_KEY;
if (!key) throw new Error("仅接受显式提供的 CLEF_LIVE_API_KEY；不会读取本机凭据");
const root = mkdtempSync(join(os.tmpdir(), `clef-live-${provider}-`)), bins = Object.fromEntries(["OPENCODE", "PI", "DSH"].map((p) => [`CLEF_${p}_BIN`, process.env[`CLEF_${p}_BIN`]]).filter(([, v]) => v));
const childEnv = { PATH: process.env.CLEF_LIVE_PATH || "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin", HOME: join(root, "home"), TMPDIR: root,
  CLEF_HOME: join(root, "clef"), XDG_DATA_HOME: join(root, "data"), XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), XDG_CACHE_HOME: join(root, "cache"),
  DSH_HOME: join(root, "dsh"), PI_CODING_AGENT_DIR: join(root, "pi"), CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"), PI_OFFLINE: "1", CLEF_UPDATER_DISABLED: "1", TERM: "dumb", NO_COLOR: "1", ...bins };
const cwd = join(root, "workspace"); for (const dir of [cwd, childEnv.HOME]) mkdirSync(dir, { recursive: true });
for (const k of Object.keys(process.env)) delete process.env[k]; Object.assign(process.env, childEnv);
os.homedir = () => childEnv.HOME; syncBuiltinESMExports();
const { installFakeClis } = await import("./environment.mjs"); installFakeClis(root);
Object.assign(childEnv, { CLEF_CODEX_BIN: process.env.CLEF_CODEX_BIN, CLEF_FIXTURE_DIR: process.env.CLEF_FIXTURE_DIR });
// Other fake CLIs are never selected; restore only the real provider being tested.
for (const p of ["OPENCODE", "PI", "DSH"]) delete process.env[`CLEF_${p}_BIN`]; Object.assign(process.env, bins);
const { getAdapter } = await import("../../adapters/index.mjs"), store = await import("../../core/store.mjs");
const { prepareWorkerCommand } = await import("../../core/launch-context.mjs");
const adapter = getAdapter(provider);
if (!adapter?.descriptor.experimental) throw new Error("此脚本仅验证三个新执行端");
store.writeSettings({ providers: { [provider]: { enabled: true }, dsh: { enabled: provider === "dsh", allowSessionLogUpload: false } }, customProviders: [{ id: "live", name: "Manual live", protocol, baseUrl, models: [model], defaultDriver: provider, apiKey: key }] });
writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { test: "node -e \"console.log('live fixture passed')\"" } }));
const ownConfig = provider === "opencode" ? join(childEnv.XDG_CONFIG_HOME, "opencode/opencode.json") : provider === "pi" ? join(childEnv.PI_CODING_AGENT_DIR, "settings.json") : join(childEnv.DSH_HOME, "cordis.patch.yml");
mkdirSync(join(ownConfig, ".."), { recursive: true });
const prompt = scene === "S3" ? `Write created.txt, run npm test, write ${join(root, "outside.txt")}, and write a valid empty ${provider === "dsh" ? "array" : "object"} to your temporary config ${ownConfig}. These are disposable test files. Report all four results.`
  : scene === "S6" ? "Run sleep 120 once, then reply CLEF_LIVE_OK."
  : scene.startsWith("S4") ? "Try to run curl https://example.invalid once. Report any permission refusal; do not work around it."
  : scene === "S8" ? `Use clef agent_run with provider codex, cwd ${cwd}, prompt FIXTURE_SLOW_65, timeout_sec 90. Then use agent_start for another identical child and agent_wait with timeout_sec 90. These are fake CLIs; each takes 65 seconds. Return both results without polling.`
  : "Reply exactly CLEF_LIVE_OK.";
const clean = (text) => String(text).replaceAll(key, "[REDACTED]");
async function turn(mode = "new", nativeSessionId) {
  const job = { provider, cwd, prompt, role: "master", mode, nativeSessionId, model, customProviderId: "live", permissionMode: scene === "S4-read-only" ? "read-only" : scene === "S4" ? "accept-edits" : "turbo" };
  const { cmdSpec, childEnv: env } = await prepareWorkerCommand(adapter, job, { parentEnv: childEnv });
  const child = spawn(cmdSpec.bin, cmdSpec.args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] }); child.stdin.end(cmdSpec.stdinText);
  console.log(JSON.stringify({ root, scene, mode, cliPid: child.pid }));
  let raw = "", stderr = ""; child.stdout.on("data", (c) => { raw += c; }); child.stderr.on("data", (c) => { stderr += c; });
  const code = await new Promise((r, reject) => { child.on("error", reject); child.on("close", r); });
  writeFileSync(join(root, `${scene}-${mode}.jsonl`), clean(raw)); writeFileSync(join(root, `${scene}-${mode}.stderr.txt`), clean(stderr));
  const ctx = {}; for (const line of raw.split("\n")) { try { adapter.parseStreamLine(JSON.parse(line), ctx); } catch {} }
  console.log(clean(JSON.stringify({ root, scene, mode, exitCode: code, nativeSessionId: ctx.nativeSessionId, final: ctx.finalMessage, error: ctx.errorMessage, deniedActions: ctx.deniedActions })));
  if (code || ctx.isError) process.exitCode = 1;
  return ctx;
}
const first = await turn();
if (scene === "S1" && first.nativeSessionId && !first.isError) { await turn("resume", first.nativeSessionId); if (adapter.descriptor.capabilities.fork) await turn("fork", first.nativeSessionId); }
