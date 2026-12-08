#!/usr/bin/env node
/** Exercise optional launch/HTTP timing and the actual Swift Node selector in temporary homes. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = mkdtempSync(join(tmpdir(), "clef-startup-timing-"));
const project = fileURLToPath(new URL("..", import.meta.url));
const run = (command, args, env) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("error", reject);
  child.on("close", (code) => code === 0 ? resolve(stdout.trim()) : reject(new Error(`${command}: ${stderr} (exit ${code})`)));
});
const readLog = (file) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const validateLog = (entries) => {
  assert(entries.length);
  for (const entry of entries) {
    assert(Number.isFinite(entry.durationMs) && entry.durationMs >= 0);
    assert(Number.isInteger(entry.pid) && entry.pid > 0);
    assert(Number.isFinite(Date.parse(entry.at)));
  }
};
const fixtureEnv = (home) => ({ ...process.env, HOME: home, CFFIXED_USER_HOME: home,
  CLEF_HOME: join(home, ".clef"), CODEX_HOME: join(home, ".codex"), CLEF_CODEX_HOME: join(home, "codex-home"),
  CLAUDE_CONFIG_DIR: join(home, ".claude"), PI_CODING_AGENT_DIR: join(home, ".pi/agent"), DSH_HOME: join(home, ".dsh"),
  XDG_DATA_HOME: join(home, "xdg-data"), XDG_STATE_HOME: join(home, "xdg-state"), XDG_CONFIG_HOME: join(home, "xdg-config"),
  XDG_CACHE_HOME: join(home, "xdg-cache"), CLEF_UPDATER_DISABLED: "1" });

try {
  for (const enabled of [false, true]) {
    const home = join(root, enabled ? "enabled" : "disabled");
    mkdirSync(home);
    const socket = createServer();
    await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
    const port = socket.address().port;
    await new Promise((resolve) => socket.close(resolve));
    const env = { ...fixtureEnv(home), AGENT_BRIDGE_PORT: String(port) };
    delete env.CLEF_STARTUP_TIMING;
    if (enabled) env.CLEF_STARTUP_TIMING = "1";
    const url = `http://127.0.0.1:${port}`;
    const log = join(env.CLEF_HOME, "state/logs/startup-timing.log");
    const pidFile = join(env.CLEF_HOME, `state/monitor-${port}.pid`);
    let pid;
    try {
      assert.equal(await run(process.execPath, [join(project, "monitor/launch.mjs")], env), url);
      pid = (await (await fetch(`${url}/api/health`)).json()).pid;
      for (const path of ["/", "/app.js", "/styles.css", "/api/providers", "/api/sessions?source=bridge"]) {
        assert.equal((await fetch(url + path)).status, 200);
      }
      assert.equal((await fetch(`${url}/api/providers`)).status, 200);
      if (!enabled) assert(!existsSync(log), "timing is disabled by default");
      else {
        let entries = readLog(log);
        validateLog(entries);
        for (const stage of ["launch.ensureMonitor", "launch.healthReady", "launch.total"]) {
          assert.equal(entries.filter((entry) => entry.stage === stage).length, 1);
          assert(entries.find((entry) => entry.stage === stage).ok);
        }
        for (const path of ["/", "/app.js", "/styles.css", "/api/providers", "/api/sessions"]) {
          const requests = entries.filter((entry) => entry.stage === "monitor.firstRequest" && entry.path === path);
          assert.equal(requests.length, 1, `one timing per GET path: ${path}`);
          assert.equal(requests[0].status, 200);
        }
        assert.equal(await run(process.execPath, [join(project, "monitor/launch.mjs")], env), url);
        assert.equal((await (await fetch(`${url}/api/health`)).json()).pid, pid);
        entries = readLog(log);
        assert.equal(entries.filter((entry) => entry.stage === "launch.total").length, 2);
      }
    } finally {
      pid ||= existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : null;
      if (pid) {
        try { process.kill(pid, "SIGTERM"); } catch {}
        for (let i = 0; i < 100; i++) {
          try { process.kill(pid, 0); } catch { break; }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
    }
  }
  console.log("PASS startup timing: default off; opt-in JSON logs for launch phases and first HTTP requests; warm launch preserves URL/output and monitor PID");

  if (process.platform === "darwin") {
    const home = join(root, "swift-home");
    mkdirSync(home);
    const env = { ...fixtureEnv(home), CLEF_PROJECT_ROOT: project, CLANG_MODULE_CACHE_PATH: join(root, "module-cache") };
    delete env.CLEF_STARTUP_TIMING;
    const swift = readFileSync(join(project, "desktop/Sources/main.swift"), "utf8");
    const harness = join(root, "node-selector.swift"), executable = join(root, "node-selector");
    writeFileSync(harness, "import Foundation\nimport AppKit\nimport Darwin\nimport CryptoKit\n" + swift.slice(swift.indexOf("private let serviceURL"), swift.indexOf("private func makeMenuBarIcon")) + "\nprint(try selectNode().url.path)\n");
    const sdk = await run("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-path"], env);
    const flags = ["-swift-version", "5", "-warnings-as-errors", "-sdk", sdk, "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macosx13.0`, "-module-cache-path", env.CLANG_MODULE_CACHE_PATH];
    await run("/usr/bin/xcrun", ["swiftc", ...flags, "-typecheck", join(project, "desktop/Sources/main.swift")], env);
    await run("/usr/bin/xcrun", ["swiftc", ...flags, harness, "-o", executable], env);
    const calls = join(home, "probes");
    const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
    const versions = [["v99.0.0", "21.0.0"], ["v98.0.0", null], ["v97.0.0", "22.20.0"], ["v96.0.0", "24.0.0"]];
    for (const [directory, version] of versions) {
      const file = join(home, ".nvm/versions/node", directory, "bin/node");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' ${quote(directory)} >> ${quote(calls)}\n${version ? `printf '%s\\n' ${quote(version)}` : "exit 1"}\n`, { mode: 0o700 });
    }
    const selected = join(home, ".nvm/versions/node/v97.0.0/bin/node");
    const log = join(env.CLEF_HOME, "state/logs/startup-timing.log");
    assert.equal(await run(executable, [], env), selected);
    assert(!existsSync(log));
    writeFileSync(calls, "");
    assert.equal(await run(executable, [], { ...env, CLEF_STARTUP_TIMING: "1" }), selected);
    assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), ["v99.0.0", "v98.0.0", "v97.0.0"]);
    const entries = readLog(log);
    validateLog(entries);
    const probes = entries.filter((entry) => entry.stage === "desktop.nodeProbe");
    assert.equal(probes.length, 3);
    assert.deepEqual(probes.map((entry) => entry.supported), [false, false, true]);
    assert.deepEqual(probes.map((entry) => entry.version), ["21.0.0", "", "22.20.0"]);
    assert.equal(entries.filter((entry) => entry.stage === "desktop.selectNode").length, 1);
    console.log("PASS startup timing Swift: full desktop typecheck; failed/old candidates logged; first compatible candidate stops search; diagnostics opt-in");
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
