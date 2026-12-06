/** Native CLI discovery and narrowly scoped integration changes. No npm dependencies. */
import { execFile } from "node:child_process";
import { constants, accessSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { APP_ROOT, DATA_ROOT } from "./store.mjs";

const runFile = promisify(execFile);
const TARGETS = new Set(["codex", "claude", "antigravity"]);
const TTL_MS = 60_000;
const semver = (value) => String(value).replace(/^v/, "").split(".").map((v) => parseInt(v, 10) || 0);
const descending = (a, b) => { const x = semver(a), y = semver(b); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; };

function readObject(file) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("配置不是 JSON 对象");
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error; // Never overwrite malformed existing configuration with an empty object.
  }
}

function atomicJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    chmodSync(temp, 0o600);
    renameSync(temp, file);
    chmodSync(file, 0o600);
  } finally { try { unlinkSync(temp); } catch {} }
}

/** Pure helper: every directory except this exact plugin survives. */
export function updatePluginDirs(value, pluginDir, enabled) {
  const dirs = typeof value === "string" && value ? value.split(":") : [];
  const next = dirs.filter((dir) => dir !== pluginDir);
  if (enabled) next.push(pluginDir);
  return next.join(":");
}

export function createIntegrations({ home = homedir(), appRoot = APP_ROOT, dataRoot = DATA_ROOT, bridgeRoot, nodePath = process.execPath, environment = process.env, commandRunner = runFile } = {}) {
  const codeRoot = bridgeRoot || appRoot;
  const stateRoot = bridgeRoot || dataRoot;
  const files = {
    antigravity: join(home, ".gemini", "config", "mcp_config.json"),
    claude: join(home, ".claude.json"),
    settings: join(home, ".claude", "settings.json"),
    skill: join(home, ".claude", "skills", "agent", "SKILL.md"),
    codex: join(home, ".codex", "config.toml"),
  };
  const pluginDir = join(codeRoot, "mods", "clef-watch");
  const serverPath = join(codeRoot, "mcp", "server.mjs");
  let cache = null, refresh = null;
  let queue = Promise.resolve();

  function searchDirs() {
    let versions = [];
    const nvm = join(home, ".nvm", "versions", "node");
    try { versions = readdirSync(nvm).sort(descending).map((v) => join(nvm, v, "bin")); } catch {}
    return [...new Set([dirname(nodePath), join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", ...versions, ...(environment.PATH || "").split(":").filter(Boolean)])];
  }
  const cliEnvironment = () => ({ ...environment, PATH: [...new Set([...searchDirs(), "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":") });

  function discover() {
    const dirs = searchDirs();
    const clis = {};
    for (const [target, name] of [["codex", "codex"], ["claude", "claude"], ["antigravity", "agy"]]) {
      let path = null;
      for (const dir of dirs) {
        const candidate = join(dir, name);
        try { accessSync(candidate, constants.X_OK); if (statSync(candidate).isFile()) { path = candidate; break; } } catch {}
      }
      clis[target] = { name, path, installed: Boolean(path), version: null, versionPending: Boolean(path) };
    }
    return clis;
  }

  function startProbe() {
    if (cache && Date.now() - cache.at < TTL_MS) return;
    cache = { at: Date.now(), clis: discover() };
    const current = cache;
    // Version subprocesses never block the HTTP status path. They share one 60s cache.
    refresh = Promise.all(Object.values(current.clis).map(async (cli) => {
      if (!cli.path) return;
      try {
        const result = await commandRunner(cli.path, ["--version"], { encoding: "utf8", timeout: 5000, maxBuffer: 16 * 1024, env: cliEnvironment() });
        const raw = String(result.stdout || "").trim();
        cli.version = raw.match(/\d+\.\d+\.\d+(?:[-+][\w.-]+)?/)?.[0] || raw.slice(0, 100) || null;
      } catch { cli.error = "无法读取版本"; }
      cli.versionPending = false;
    })).then(() => { refresh = null; });
  }

  function state() {
    startProbe();
    const errors = {};
    const read = (key) => { try { return readObject(files[key]); } catch (e) { errors[key] = e.message; return {}; } };
    const agy = read("antigravity"), claude = read("claude"), settings = read("settings");
    let codexText = "";
    try { codexText = readFileSync(files.codex, "utf8"); } catch (e) { if (e.code !== "ENOENT") errors.codex = e.message; }
    const codexSection = codexText.match(/^\s*\[mcp_servers\.(?:clef|"clef"|'clef')\]\s*(?:#.*)?\r?\n?([\s\S]*?)(?=^\s*\[|$(?![\s\S]))/m);
    const pluginDirs = typeof settings.env?.CLAUDE_CODE_PLUGIN_DIRS === "string" ? settings.env.CLAUDE_CODE_PLUGIN_DIRS.split(":") : [];
    const claudeMcp = Boolean(claude.mcpServers?.clef);
    const clefWatch = pluginDirs.includes(pluginDir);
    const targets = {
      antigravity: { label: "Antigravity", cli: { ...cache.clis.antigravity }, mcp: Boolean(agy.mcpServers?.clef), enabled: Boolean(agy.mcpServers?.clef) && !agy.mcpServers.clef.disabled },
      claude: { label: "Claude Code", cli: { ...cache.clis.claude }, mcp: claudeMcp, skill: existsSync(files.skill), clefWatch, agentWatch: clefWatch, enabled: claudeMcp && clefWatch, partial: claudeMcp !== clefWatch },
      codex: { label: "Codex", cli: { ...cache.clis.codex }, mcp: Boolean(codexSection), enabled: Boolean(codexSection) && !/^\s*enabled\s*=\s*false\b/m.test(codexSection?.[1] || "") },
    };
    return { ok: true, targets, errors, checkedAtMs: Date.now(), versionCacheMs: TTL_MS };
  }

  async function lock(fn) {
    const lockDir = join(stateRoot, "state", "integrations.lock");
    mkdirSync(dirname(lockDir), { recursive: true });
    let acquired = false;
    const deadline = Date.now() + 10_000;
    while (!acquired) {
      try { mkdirSync(lockDir, { mode: 0o700 }); acquired = true; }
      catch (e) {
        if (e.code !== "EEXIST") throw e;
        if (Date.now() >= deadline) throw new Error("接入配置正在更新，请稍后重试");
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    try { return await fn(); } finally { rmdirSync(lockDir); }
  }

  async function change(target, enabled) {
    return lock(async () => {
      const before = state();
      const cli = before.targets[target].cli;
      if (target !== "antigravity" && !cli.path) throw new Error(`未找到 ${cli.name} CLI，请安装后重试`);
      if (target === "antigravity") {
        const config = readObject(files.antigravity);
        if (config.mcpServers !== undefined && (!config.mcpServers || typeof config.mcpServers !== "object" || Array.isArray(config.mcpServers))) throw new Error("mcpServers 配置无效");
        config.mcpServers ||= {};
        if (enabled) config.mcpServers.clef = { command: nodePath, args: [serverPath], env: { AGENT_BRIDGE_CALLER: "antigravity" } };
        else delete config.mcpServers.clef;
        atomicJson(files.antigravity, config);
      } else {
        // Validate local settings before changing MCP, to avoid foreseeable partial changes.
        if (target === "claude") {
          const settings = readObject(files.settings);
          if (settings.env !== undefined && (!settings.env || typeof settings.env !== "object" || Array.isArray(settings.env))) throw new Error("Claude env 配置无效");
          if (settings.env?.CLAUDE_CODE_PLUGIN_DIRS !== undefined && typeof settings.env.CLAUDE_CODE_PLUGIN_DIRS !== "string") throw new Error("Claude 插件目录配置必须是字符串");
        }
        const alreadyMcp = before.targets[target].mcp;
        if (enabled || alreadyMcp) {
          const args = target === "claude"
            ? enabled ? ["mcp", "add", "-s", "user", "clef", "-e", "AGENT_BRIDGE_CALLER=claude", "--", nodePath, serverPath] : ["mcp", "remove", "-s", "user", "clef"]
            : enabled ? ["mcp", "add", "clef", "--env", "AGENT_BRIDGE_CALLER=codex", "--", nodePath, serverPath] : ["mcp", "remove", "clef"];
          // Existing healthy Claude MCP needs no re-add (official CLI rejects duplicate names).
          if (!(target === "claude" && enabled && alreadyMcp)) {
            await commandRunner(cli.path, args, { encoding: "utf8", timeout: 20_000, maxBuffer: 64 * 1024, env: cliEnvironment() });
          }
        }
        if (target === "claude") {
          const settings = readObject(files.settings);
          if (settings.env !== undefined && (!settings.env || typeof settings.env !== "object" || Array.isArray(settings.env))) throw new Error("Claude env 配置无效");
          settings.env ||= {};
          const next = updatePluginDirs(settings.env.CLAUDE_CODE_PLUGIN_DIRS, pluginDir, enabled);
          if (next) settings.env.CLAUDE_CODE_PLUGIN_DIRS = next;
          else delete settings.env.CLAUDE_CODE_PLUGIN_DIRS;
          atomicJson(files.settings, settings);
        } else if (existsSync(files.codex)) {
          if (enabled) {
            try {
              const raw = readFileSync(files.codex, "utf8");
              if (/^\[mcp_servers\.clef\]\s*$/m.test(raw) && !/^\[mcp_servers\.clef\][\s\S]*?^tool_timeout_sec\s*=/m.test(raw)) {
                const updated = raw.replace(/^(\[mcp_servers\.clef\]\s*\n)/m, "$1tool_timeout_sec = 43200.0\n");
                writeFileSync(files.codex, updated, "utf8");
              }
            } catch {}
          }
          chmodSync(files.codex, 0o600);
        }
      }
      return { ok: true, target, enabled, ...state() };
    });
  }

  function toggle(target, enabled) {
    if (!TARGETS.has(target) || typeof enabled !== "boolean") return Promise.reject(new Error("无效的 target 或 enabled"));
    const work = queue.catch(() => {}).then(() => change(target, enabled));
    queue = work;
    return work;
  }
  async function probeVersions() { startProbe(); if (refresh) await refresh; return state(); }
  return { getState: state, toggle, probeVersions };
}

const integrations = createIntegrations();
export const getIntegrations = () => integrations.getState();
export const toggleIntegration = (target, enabled) => integrations.toggle(target, enabled);
export const probeIntegrationVersions = () => integrations.probeVersions();
