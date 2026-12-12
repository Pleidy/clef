import { execFile, spawn } from "node:child_process";
import { constants, accessSync, existsSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, isAbsolute, join } from "node:path";

export const PROBE_TIMEOUT_MS = 10_000;
export const probeTimedOut = (error) => error?.killed || error?.code === "ETIMEDOUT";
const envKeys = ["PATH", "__MISE_DIFF", "FNM_MULTISHELL_PATH"];
const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
let loginProbe, probeInFlight;
let cliShellChanges = new Map();
const binOverride = /^CLEF_(CODEX|CLAUDE|AGY|OPENCODE|PI|DSH)_BIN$/;

// LaunchServices follows moved and renamed apps. Only look inside companion
// apps for CLI entry points; the desktop executable itself is not a CLI.
const companionApps = {
  codex: {
    id: "com.openai.codex", names: ["Codex", "ChatGPT"],
    entries: ["Resources/codex-cli/bin/codex", "Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex", "Resources/codex"],
  },
  claude: { id: "com.anthropic.claudefordesktop", names: ["Claude"], entries: ["Resources/claude-code/cli/claude", "Resources/bin/claude"] },
  agy: { id: "com.google.antigravity", names: ["Antigravity"], entries: ["Resources/bin/agy", "Resources/app/bin/agy"] },
};
let registeredApps = {};
export function desktopClients({ home = homedir() } = {}) {
  return Object.fromEntries([["claude", "Claude Desktop", "Claude"], ["codex", "Codex App", "Codex"]].map(([id, label, name]) => [id, {
    label, installed: Boolean(registeredApps[companionApps[id].id]) || [join(home, "Applications", `${name}.app`), join("/Applications", `${name}.app`)].some(existsSync),
  }]));
}
function refreshRegisteredApps() {
  if (process.platform !== "darwin") return Promise.resolve();
  const env = cliExecutionEnv();
  const dirs = cliSearchDirs({ env });
  const ids = Object.entries(companionApps)
    .filter(([name]) => !env[`CLEF_${name.toUpperCase()}_BIN`] && !dirs.some(dir => executableExists(join(dir, name))))
    .map(([, app]) => app.id);
  if (!ids.length) return Promise.resolve();
  const script = `function run(ids) {
    ObjC.import("AppKit");
    const paths = {};
    for (const id of ids) {
      const url = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(id);
      if (!url.isNil()) paths[id] = ObjC.unwrap(url.path);
    }
    return JSON.stringify(paths);
  }`;
  return new Promise((done) => execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", script, ...ids],
    { timeout: 1500, maxBuffer: 16384 }, (error, stdout) => {
      if (!error) { try { registeredApps = JSON.parse(stdout); } catch {} }
      done();
    }));
}

// CLI children get login-shell exports, including arbitrary names used by a
// provider's env_key or credential helper. Keep these out of the monitor's
// process.env, HTTP responses and MCP registration. Preserve Clef's job context.
function isCliShellKey(key) {
  if (binOverride.test(key)) return true;
  return !/^(?:CLEF_|AGENT_BRIDGE_|DYLD_|BASH_FUNC_)|^(?:HOME|PWD|OLDPWD|SHLVL|_|TMPDIR|SHELL|USER|LOGNAME|SSH_CONNECTION|SSH_TTY|TERM_SESSION_ID)$/.test(key);
}

export function cliExecutionEnv(parent = process.env) {
  const env = { ...parent };
  if (parent === process.env || (parent.HOME && parent.HOME === process.env.HOME)) {
    if (env.PATH === originalEnv.PATH && process.env.PATH) env.PATH = process.env.PATH;
    for (const [key, value] of cliShellChanges) {
      if (binOverride.test(key) && env[key]) continue;
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    if (env.PATH === process.env.PATH && originalEnv.PATH) {
      env.PATH = [...new Set([...(env.PATH || "").split(":"), ...originalEnv.PATH.split(":")].filter(Boolean))].join(":");
    }
  }
  // Give user CLI wrappers their runtime directories. A caller supplying a
  // self-contained environment without HOME owns its entire search path.
  if (env.HOME || parent === process.env) env.PATH = cliSearchDirs({ env, home: env.HOME || homedir() }).join(":");
  return { ...withoutClaudeSessionEnv(withEnvProxy(env)), AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
}

const claudeSessionEnvKeys = new Set(["CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_HOST_SESSION_ID", "CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS",
  "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_CODE_SESSION_ACCESS_TOKEN", "CLAUDE_CODE_REMOTE_SESSION_ID",
  "CLAUDE_CODE_CHILD_NOTES_DIR", "CLAUDE_CODE_HOST_SHORT_SCRATCHPAD", "CLAUDE_CODE_HOST_SHORT_TEMP_DIRS", "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH", "CLAUDE_CODE_ACCOUNT_UUID", "CLAUDE_CODE_ORGANIZATION_UUID", "CLAUDE_CODE_USER_EMAIL"]);
export function withoutClaudeSessionEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !claudeSessionEnvKeys.has(key) && !key.startsWith("CLAUDE_CODE_MESSAGING_")));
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
    } finally {
      await refreshRegisteredApps();
      if (probeInFlight === probe) probeInFlight = undefined;
    }
  })();
  loginProbe = probeInFlight = probe;
  return probe;
}

export function cliSearchDirs({ env = process.env, home = homedir() } = {}) {
  const from = (root, dir) => root && isAbsolute(root) ? join(root, dir) : "";
  return [...new Set([...(env.PATH || "").split(":"), env.PNPM_HOME, env.NVM_BIN, from(env.VOLTA_HOME, "bin"),
    from(env.BUN_INSTALL, "bin"), from(env.npm_config_prefix || env.NPM_CONFIG_PREFIX, "bin"), from(env.HOMEBREW_PREFIX, "bin"),
    join(home, ".local/bin"), join(home, ".opencode/bin"), join(home, ".antigravity/bin"),
    from(env.ASDF_DATA_DIR || join(home, ".asdf"), "shims"), from(env.MISE_DATA_DIR || join(env.XDG_DATA_HOME || join(home, ".local/share"), "mise"), "shims"),
    "/opt/homebrew/bin", "/usr/local/bin"].filter(dir => dir && isAbsolute(dir)))];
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

export function resolveCliBin(name, binEnv, { env = cliExecutionEnv(), home = env.HOME || homedir(),
  platform = process.platform, apps = registeredApps, applicationDirs = [join(home, "Applications"), "/Applications"] } = {}) {
  if (env[binEnv]) return env[binEnv];
  for (const directory of cliSearchDirs({ env, home })) {
    const file = join(directory, name);
    if (executableExists(file)) return file;
  }
  const companion = companionApps[name];
  if (platform === "darwin" && companion) {
    const candidates = [apps[companion.id], ...applicationDirs.flatMap(dir => companion.names.map(app => join(dir, app + ".app")))];
    for (const bundle of new Set(candidates.filter(Boolean))) {
      for (const entry of companion.entries) {
        const bin = join(bundle, "Contents", entry);
        if (executableExists(bin)) return bin;
      }
    }
  }
  return name;
}

export function quoteShell(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}
