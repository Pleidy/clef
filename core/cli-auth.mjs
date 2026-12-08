/**
 * Standalone CLI authentication status inspector & safe login command builder
 * for Codex, Claude Code, and Antigravity (zero desktop-app dependency).
 */

import { execFile } from "node:child_process";

import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
export { parseAgyUsageText } from "../adapters/antigravity.mjs";
export { buildClaudeOAuthLoginCommand } from "../adapters/claude.mjs";
import { getDescriptor, PROVIDER_IDS, visibleProviderIds } from "../adapters/index.mjs";

import { readSettings, STATE_DIR, atomicWriteJson, readJsonSafe, withDirLock } from "./store.mjs";
import { quotaReader } from "./quota.mjs";
import { probeInstallation } from "./cli-install.mjs";

const runAsync = promisify(execFile);
const authProviders = () => PROVIDER_IDS.filter((id) => getDescriptor(id).authProbe);
const AUTH_CACHE_TTL_MS = 30_000;
export function createCliAuth({
  home = homedir(),
  run = runAsync,
  settingsReader = readSettings,
  ensureCodexHome,
  env = process.env,
  now = Date.now,
  stateDir = STATE_DIR,
  quota = quotaReader,
} = {}) {
  const cache = new Map();
  const inFlight = new Map();
  const invalidationFile = join(stateDir, "auth-invalidation.json");

  async function probeOne(provider, force = false) {
    if (!authProviders().includes(provider)) throw new Error(`无效的 CLI 服务商：${provider}`);
    const existing = cache.get(provider);
    const invalidatedAt = readJsonSafe(invalidationFile, {})[provider] || "";
    const ttl = existing?.data?.status === "ok" && !existing?.data?.transientFailure
      ? getDescriptor(provider).authProbe.okCacheTtlMs ?? AUTH_CACHE_TTL_MS
      : existing?.data?.transientFailure
        ? 5_000
        : AUTH_CACHE_TTL_MS;
    if (!force && existing && existing.invalidatedAt === invalidatedAt && now() - existing.at < ttl) {
      return existing.data;
    }
    if (!force && inFlight.has(provider)) return inFlight.get(provider);
    const previousOk = existing?.data?.loggedIn && existing?.data?.status === "ok" ? existing.data : null;
    const p = (async () => {
      try {
        const descriptor = getDescriptor(provider);
        const installation = await probeInstallation(descriptor, { run, env, home });
        const data = ["missing", "version-unmet"].includes(installation.status) ? installation : {
          ...installation, ...await descriptor.authProbe({ home, run, settingsReader, ensureCodexHome, env, now, stateDir, previousOk, installation }),
        };
        if (inFlight.get(provider) === p && (readJsonSafe(invalidationFile, {})[provider] || "") === invalidatedAt) cache.set(provider, { at: now(), data, invalidatedAt });
        return data;
      } finally {
        if (inFlight.get(provider) === p) inFlight.delete(provider);
      }
    })();
    inFlight.set(provider, p);
    return p;
  }

  return {
    async inspect({ provider = "", force = false, all = false } = {}) {
      const targets = provider ? [provider] : (all ? PROVIDER_IDS : visibleProviderIds(settingsReader())).filter((id) => getDescriptor(id).authProbe);
      const entries = await Promise.all(targets.map(async (key) => [key, await probeOne(key, force)]));
      const records = quota.inspect({ force });
      return { auth: Object.fromEntries(entries.map(([key, data]) => [key, { ...data, quotas: records.filter((r) => r.provider === key) }])), quotas: records, checkedAtMs: now() };
    },
    clearCache(provider = "") {
      provider ? cache.delete(provider) : cache.clear();
      provider ? inFlight.delete(provider) : inFlight.clear();
      withDirLock(invalidationFile, () => {
        const markers = readJsonSafe(invalidationFile, {});
        for (const key of provider ? [provider] : authProviders()) markers[key] = `${now()}:${process.pid}:${Math.random()}`;
        atomicWriteJson(invalidationFile, markers);
      });
    },
  };
}

export const cliAuth = createCliAuth();
