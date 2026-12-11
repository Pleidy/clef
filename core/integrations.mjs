/** Native CLI discovery and narrowly scoped integration changes. No npm dependencies. */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { APP_ROOT, DATA_ROOT, isPidAlive, configWritePath } from "./store-base.mjs";
import { getDescriptor, PROVIDER_IDS, visibleProviderIds } from "../adapters/index.mjs";
import { readSettings } from "./store.mjs";
import { cliExecutionEnv, executableExists, resolveCliBin, desktopClients, PROBE_TIMEOUT_MS, probeTimedOut } from "./shell.mjs";
import { AGENT_SKILL_MARKER, renderAgentSkill } from "./dispatch-targets.mjs";

const runFile = promisify(execFile);
const targets = () => PROVIDER_IDS.filter((id) => getDescriptor(id).integration);
const TTL_MS = 60_000;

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

function atomicText(file, value) {
  file = configWritePath(file);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, value, { mode: 0o600, flag: "wx" });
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

export function createIntegrations({ home = homedir(), appRoot = APP_ROOT, dataRoot = DATA_ROOT, bridgeRoot, nodePath = process.env.CLEF_NODE_PATH || process.execPath, environment = process.env, commandRunner = runFile } = {}) {
  const codeRoot = bridgeRoot || appRoot;
  const stateRoot = bridgeRoot || dataRoot;
  const files = Object.assign({}, ...targets().map((id) => getDescriptor(id).integration.files(home)));
  const pluginDir = join(codeRoot, "mods", "clef-watch");
  const serverPath = join(codeRoot, "mcp", "server.mjs");
  let cache = null, refresh = null;
  let queue = Promise.resolve();

  const cliEnvironment = () => cliExecutionEnv(environment);

  function discover() {
    const clis = {};
    const env = cliEnvironment();
    for (const target of PROVIDER_IDS) {
      const { binName: name, binEnv } = getDescriptor(target);
      const bin = resolveCliBin(name, binEnv, { env, home });
      const path = executableExists(bin) ? bin : null;
      clis[target] = { name, path, installed: Boolean(path), version: null, versionPending: Boolean(path) };
    }
    return clis;
  }
  const atomicJson = (file, value) => atomicText(file, JSON.stringify(value, null, 2) + "\n");

  function startProbe(all = false) {
    if (cache && Date.now() - cache.at < TTL_MS) return;
    cache = { at: Date.now(), clis: discover() };
    const current = cache;
    // Version subprocesses never block the HTTP status path. They share one 60s cache.
    const ids = all ? PROVIDER_IDS : visibleProviderIds(readSettings());
    for (const id of PROVIDER_IDS) if (!ids.includes(id)) current.clis[id].versionPending = false;
    refresh = Promise.all(ids.map((id) => current.clis[id]).map(async (cli) => {
      if (!cli.path) return;
      try {
        const result = await commandRunner(cli.path, ["--version"], { encoding: "utf8", timeout: PROBE_TIMEOUT_MS, maxBuffer: 16 * 1024, env: cliEnvironment() });
        const raw = String(result.stdout || "").trim();
        cli.version = raw.match(/\d+\.\d+\.\d+(?:[-+][\w.-]+)?/)?.[0] || raw.slice(0, 100) || null;
      } catch (error) { cli.error = probeTimedOut(error) ? "检测超时，可重试" : "无法读取版本"; }
      cli.versionPending = false;
    })).then(() => { if (cache === current) refresh = null; });
  }

  function state(all = false) {
    startProbe(all);
    const errors = {};
    const read = (key) => { try { return readObject(files[key]); } catch (e) { errors[key] = e.message; return {}; } };
    const targets = Object.fromEntries((all ? PROVIDER_IDS : visibleProviderIds(readSettings())).filter((id) => getDescriptor(id).integration).map((id) => [id, {
      label: getDescriptor(id).label, cli: { ...cache.clis[id] },
      ...getDescriptor(id).integration.state({ ...context(), read, errors }),
    }]));
    for (const entry of Object.values(targets)) {
      entry.skill ??= null;
      entry.targetsSynced ??= entry.mcp && !entry.needsRepair;
    }
    return { ok: true, targets, desktopClients: desktopClients({ home }), errors, checkedAtMs: Date.now(), versionCacheMs: TTL_MS };
  }

  async function lock(fn) {
    const lockDir = join(stateRoot, "state", "integrations.lock");
    const ownerFile = join(lockDir, "pid");
    mkdirSync(dirname(lockDir), { recursive: true });
    let acquired = false, inode;
    const deadline = Date.now() + 10_000;
    while (!acquired) {
      try {
        mkdirSync(lockDir, { mode: 0o700 });
        inode = statSync(lockDir).ino;
        writeFileSync(ownerFile, String(process.pid), { mode: 0o600 });
        acquired = true;
      }
      catch (e) {
        if (e.code !== "EEXIST") throw e;
        try {
          const age = Date.now() - statSync(lockDir).mtimeMs;
          let owner = 0;
          try { owner = Number(readFileSync(ownerFile, "utf8")); } catch {}
          if ((owner > 0 && !isPidAlive(owner)) || age > 60_000) {
            try { unlinkSync(ownerFile); } catch {}
            rmdirSync(lockDir);
          }
        } catch {}
        if (Date.now() >= deadline) throw new Error("接入配置正在更新，请稍后重试");
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    try { return await fn(); } finally {
      try { if (statSync(lockDir).ino === inode && Number(readFileSync(ownerFile, "utf8")) === process.pid) { unlinkSync(ownerFile); rmdirSync(lockDir); } } catch {}
    }
  }

  const context = () => ({ files, pluginDir, nodePath, serverPath, readObject, atomicJson, atomicText, expectedSkill: renderAgentSkill(readSettings()), commandRunner, cliEnvironment, updatePluginDirs });

  async function change(target, enabled) {
    return lock(async () => {
      const before = state(true);
      await getDescriptor(target).integration.change({ ...context(), enabled, before, cli: before.targets[target].cli });
      return { ok: true, target, enabled, ...state(true) };
    });
  }

  function toggle(target, enabled) {
    if (!targets().includes(target) || typeof enabled !== "boolean") return Promise.reject(new Error("无效的 target 或 enabled"));
    const work = queue.catch(() => {}).then(() => change(target, enabled));
    queue = work;
    return work;
  }
  async function probeVersions() { startProbe(); if (refresh) await refresh; return state(); }
  function resetCache() { cache = null; startProbe(true); }
  // The skill lists dispatch targets; keep an installed copy current when settings change.
  function syncSkill() {
    if (!existsSync(files.skill)) return;
    const current = readFileSync(files.skill, "utf8"), expected = renderAgentSkill(readSettings());
    if (current.includes(AGENT_SKILL_MARKER) && current !== expected) atomicText(files.skill, expected);
  }
  return { getState: state, toggle, probeVersions, resetCache, syncSkill };
}

const integrations = createIntegrations();
export const getIntegrations = (all = false) => integrations.getState(all);
export const toggleIntegration = (target, enabled) => integrations.toggle(target, enabled);
export const probeIntegrationVersions = () => integrations.probeVersions();
export const resetIntegrationCache = () => integrations.resetCache();
export const syncAgentSkill = () => integrations.syncSkill();
