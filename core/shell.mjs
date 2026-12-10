/** A single POSIX shell word. Never interpolate paths inside double quotes. */
import { spawn } from "node:child_process";
import { constants, accessSync, existsSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { readJsonSafe, SETTINGS_FILE } from "./store-base.mjs";

export const PROBE_TIMEOUT_MS = 10_000;
export const probeTimedOut = (error) => error?.killed || error?.code === "ETIMEDOUT";
const envKeys = ["PATH", "__MISE_DIFF", "FNM_MULTISHELL_PATH"];
const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
let loginProbe, probeInFlight;
let cliShellChanges = new Map();

// CLI children get login-shell exports, including arbitrary names used by a
// provider's env_key or credential helper. Keep these out of the monitor's
// process.env, HTTP responses and MCP registration. Preserve Clef's job context.
function isCliShellKey(key) {
  return !/^(?:CLEF_|AGENT_BRIDGE_|DYLD_|BASH_FUNC_)|^(?:HOME|PWD|OLDPWD|SHLVL|_|TMPDIR|SHELL|USER|LOGNAME|SSH_CONNECTION|SSH_TTY|TERM_SESSION_ID)$/.test(key);
}

export function cliExecutionEnv(parent = process.env) {
  const env = { ...parent };
  if (parent === process.env || (parent.HOME && parent.HOME === process.env.HOME)) {
    if (env.PATH === originalEnv.PATH && process.env.PATH) env.PATH = process.env.PATH;
    for (const [key, value] of cliShellChanges) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  }
  return { ...withEnvProxy(env), AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
}

/** The monitor starts immediately; concurrent callers share the same environment probe. */
export function loginShellEnv({ refresh = false } = {}) {
  if (probeInFlight || (loginProbe && !refresh)) return probeInFlight || loginProbe;
  const env = { ...process.env, CLEF_SHELL_PROBE: "1" };
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) delete env[key];
    else env[key] = originalEnv[key];
  }
  const pending = new Promise((resolve, reject) => {
    let shell = env.SHELL;
    if (!shell) { try { shell = userInfo().shell; } catch {} }
    shell ||= "/bin/sh";
    const prefix = ["bash", "zsh", "sh", "ksh"].includes(basename(shell)) ? "(trap - DEBUG) 2>/dev/null && trap - DEBUG; " : "";
    const child = spawn(shell, ["-ilc", prefix + "printf '\\0MARK\\0'; /usr/bin/env -0; printf '\\0MARK\\0'"],
      { env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    let output = Buffer.alloc(0), settled = false;
    const finish = (error, values) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
      child.unref();
      error ? reject(error) : resolve(values);
    };
    const timer = setTimeout(() => finish(Object.assign(new Error("检测超时，可重试"), { code: "ETIMEDOUT" })), PROBE_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      output = Buffer.concat([output, chunk]);
      const parts = output.toString("utf8").split("\0MARK\0");
      if (parts.length < 3) return;
      const exports = Object.fromEntries(parts[1].split("\0").filter((part) => part.includes("=")).map((part) => {
        const at = part.indexOf("="); return [part.slice(0, at), part.slice(at + 1)];
      }));
      cliShellChanges = new Map(Object.keys({ ...env, ...exports })
        .filter((key) => isCliShellKey(key) && !envKeys.includes(key) && exports[key] !== env[key])
        .map((key) => [key, exports[key]]));
      const values = Object.fromEntries(envKeys.filter((key) => exports[key] !== undefined).map((key) => [key, exports[key]]));
      finish(null, values);
    });
    child.on("error", (error) => finish(error));
    child.on("close", () => finish(new Error("登录 shell 环境检测失败，可重试")));
  });
  const probe = (async () => {
    try {
      const values = await pending;
      if (values.PATH) process.env.PATH = values.PATH;
      for (const key of envKeys.filter((key) => key !== "PATH")) {
        if (values[key] === undefined) delete process.env[key];
        else process.env[key] = values[key];
      }
      return values;
    } catch (error) {
      if (loginProbe === probe) loginProbe = undefined;
      throw error;
    } finally { if (probeInFlight === probe) probeInFlight = undefined; }
  })();
  loginProbe = probeInFlight = probe;
  return probe;
}

export function cliSearchDirs({ env = process.env, home = homedir() } = {}) {
  return [...new Set([...(env.PATH || "").split(":"), join(home, ".local/bin"), join(home, ".opencode/bin"), join(home, ".antigravity/bin"), "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean))];
}

/** Both spellings preserve existing bypasses, including when a client prefers lowercase. */
export function withEnvProxy(env = process.env) {
  const append = (value, other) => {
    const base = value || other || "", seen = new Set(base.split(",").map((part) => part.trim()));
    const extra = [...(other || "").split(","), "127.0.0.1", "localhost"].map((part) => part.trim()).filter((part) => {
      if (!part || seen.has(part)) return false;
      seen.add(part); return true;
    });
    return [base, ...extra].filter(Boolean).join(",");
  };
  return { ...env, NODE_USE_ENV_PROXY: "1", NO_PROXY: append(env.NO_PROXY, env.no_proxy), no_proxy: append(env.no_proxy, env.NO_PROXY) };
}

export function executableExists(file) {
  try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; }
}

export function mcpPathsExist(command, args) {
  if (typeof command !== "string" || typeof args?.[0] !== "string") return false;
  const bin = command.includes("/") ? command : resolveCliBin(command, "", { settings: {} });
  return bin.includes("/") && executableExists(bin) && existsSync(args[0]);
}

export function resolveCliBin(name, binEnv, { env = process.env, home = homedir() } = {}) {
  if (env[binEnv]) return env[binEnv];
  for (const directory of cliSearchDirs({ env, home })) {
    const file = join(directory, name);
    if (executableExists(file)) return file;
  }
  return name;
}

export function quoteShell(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}
