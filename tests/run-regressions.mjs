#!/usr/bin/env node
/** All selftests and smoke scripts, each with an isolated HOME and Clef state. */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeClis } from "./fixtures/environment.mjs";

const directory = fileURLToPath(new URL(".", import.meta.url));
const root = mkdtempSync(join(tmpdir(), `clef-${process.argv[2] || "regressions"}-`));
const files = readdirSync(directory).filter((name) => /(?:selftest.*|smoke.*)\.mjs$/.test(name)).sort().filter((name) => !process.argv[3] || name === process.argv[3]);
// Each script gets its own monitor port so a test can never stop or replace the live monitor on 43917.
const portBase = 45000 + Math.floor(Math.random() * 400) * 10;
async function runTest(name, index) {
  const home = join(root, name.replace(/\.mjs$/, ""));
  mkdirSync(home, { recursive: true });
  installFakeClis(home);
  const env = { ...process.env, HOME: name === "desktop-ui-smoke.mjs" ? process.env.HOME : home, ZDOTDIR: home, CLEF_HOME: join(home, ".clef"), CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"), CLEF_CODEX_HOME: join(home, "codex-home"), BRIDGE_CODEX_HOME: join(home, "codex-home"),
    XDG_DATA_HOME: join(home, "xdg-data"), XDG_STATE_HOME: join(home, "xdg-state"), XDG_CONFIG_HOME: join(home, "xdg-config"), XDG_CACHE_HOME: join(home, "xdg-cache"),
    PI_CODING_AGENT_DIR: join(home, ".pi/agent"), DSH_HOME: join(home, ".dsh"), CLEF_SMOKE_ISOLATED_HOME: "1", CLEF_UPDATER_DISABLED: "1", AGENT_BRIDGE_PORT: String(portBase + index) };
  const child = spawn(process.execPath, [join(directory, name)], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const code = await new Promise((resolve) => { child.on("error", (error) => { output += error.stack; resolve(1); }); child.on("exit", (value) => resolve(value ?? 1)); });
  writeFileSync(join(root, `${name}.log`), output);
  const blocked = (code === 0 || code === 2) && /^blocked:/m.test(output);
  if (code === 0) for (const line of output.match(/^SKIP .+/gm) || []) console.log(line);
  console.log(`${blocked ? "BLOCKED" : code === 0 ? "PASS" : "FAIL"} ${name}${code ? `\n${output.slice(-6000)}` : ""}`);
  return { name, code, blocked, groups: (output.match(/^PASS /gm) || []).length };
}
const results = new Array(files.length);
// Measure checkpoint/dispatch/SSE deadlines without competing Chrome/CLI fixtures.
const serial = new Set([
  "checkpoint-selftest.mjs", "chat-coverage-finishing-selftest.mjs", "chat-foundation-selftest.mjs",
  "chat-foundation-ui-selftest.mjs", "desktop-ui-smoke.mjs", "session-host-selftest.mjs",
  "session-host-ui-selftest.mjs", "nested-dispatch-selftest.mjs", "optimization-selftest.mjs",
  "shell-env-selftest.mjs",
]);
const parallel = files.map((name, index) => ({ name, index })).filter((t) => !serial.has(t.name));
let next = 0;
await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
  while (next < parallel.length) {
    const { name, index } = parallel[next++];
    results[index] = await runTest(name, index);
  }
}));
for (const name of serial) {
  const index = files.indexOf(name);
  if (index >= 0) results[index] = await runTest(name, index);
}
const passed = results.filter((r) => r.code === 0 && !r.blocked).length;
const summary = { stage: process.argv[2] || "", passed, failed: results.filter((r) => r.code !== 0 && !r.blocked).length, blocked: results.filter((r) => r.blocked).length,
  groups: results.reduce((n, r) => n + r.groups, 0), root, results,
  smokeMode: "fake CLI; no live model credentials" };
writeFileSync(join(root, "results.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary));
process.exitCode = summary.failed ? 1 : 0;
