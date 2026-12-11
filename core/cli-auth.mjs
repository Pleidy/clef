/**
 * Standalone CLI authentication status inspector & safe login command builder
 * for Codex, Claude Code, and Antigravity (zero desktop-app dependency).
 */

import { execFile } from "node:child_process";

import { nativeProfile, desktopClaude, subscriptionProviders } from "./native-profile.mjs";
import { checkGatewayGrant } from "./local-gateway-grant.mjs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
export { parseAgyUsageText } from "../adapters/antigravity.mjs";
export { buildClaudeOAuthLoginCommand } from "../adapters/claude.mjs";
import { getDescriptor, PROVIDER_IDS, visibleProviderIds } from "../adapters/index.mjs";

import { readSettings, STATE_DIR, atomicWriteJson, readJsonSafe, withDirLock } from "./store.mjs";
import { quotaReader } from "./quota.mjs";
import { probeInstallation } from "./cli-install.mjs";
import { cliExecutionEnv, loginShellEnv, PROBE_TIMEOUT_MS, probeTimedOut } from "./shell.mjs";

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

  async function probeOne(provider, force, shellError) {
    if (!authProviders().includes(provider)) throw new Error(`无效的 CLI 服务商：${provider}`);
    const settings = settingsReader(), profile = settings.providers?.[provider] || {};
    const executionEnv = cliExecutionEnv(env);
    const route = nativeProfile(provider, { profile, env: executionEnv, home });
    const existing = cache.get(provider);
    const invalidatedAt = readJsonSafe(invalidationFile, {})[provider] || "";
    const ttl = existing?.data?.status === "ok" && !existing?.data?.transientFailure
      ? getDescriptor(provider).authProbe.okCacheTtlMs ?? AUTH_CACHE_TTL_MS
      : existing?.data?.transientFailure
        ? 5_000
        : AUTH_CACHE_TTL_MS;
    if (!force && existing && existing.identity === route.identity && existing.invalidatedAt === invalidatedAt && now() - existing.at < ttl) {
      return existing.data;
    }
    const pending = inFlight.get(provider);
    if (!force && pending?.identity === route.identity && pending.marker === invalidatedAt) return pending.promise;
    const previousOk = existing?.identity === route.identity && existing.data.loggedIn && existing.data.status === "ok" ? existing.data : null;
    const p = (async () => {
      try {
        const descriptor = getDescriptor(provider);
        let timedOut = false;
        const probeRun = async (bin, args, options) => {
          try { return await run(bin, args, { ...options, timeout: Math.max(options.timeout ?? 0, PROBE_TIMEOUT_MS) }); }
          catch (error) { if (probeTimedOut(error)) timedOut = true; throw error; }
        };

        const installation = await probeInstallation(descriptor, { run: probeRun, env: executionEnv, home });
        const context = { home, run: probeRun, settingsReader, ensureCodexHome, env: executionEnv, now, stateDir, previousOk, installation };
        let data = installation;
        if (!["missing", "version-unmet"].includes(installation.status) && !timedOut) {
          const probeMode = (authMode, probeEnv = executionEnv) => descriptor.authProbe({ ...context, env: probeEnv,
            settingsReader: () => ({ ...settings, providers: { ...settings.providers, [provider]: { ...profile, authMode } } }) });
          let environment = await probeMode("native_env");
          let oauth;
          const unavailable = summary => ({ ...environment, status: "unauthenticated", method: "none", loggedIn: false, summary });
          if (provider === "claude") {
            oauth = environment.oauthLoggedIn ? environment : await probeMode("oauth");
            const native = route.mode === "oauth" ? nativeProfile(provider, { profile: { ...profile, authMode: "native_env" }, env: executionEnv, home }) : route;
            const desktop = native.origin === "cc-switch-desktop" ? native : desktopClaude(home, executionEnv);
            if (native.origin === "cc-switch-desktop") environment = desktop?.apiKey ? { ...environment, status: "ok", loggedIn: false, method: "relay", summary: "已配置 Desktop 中转" } : unavailable(desktop?.unavailableReason || "所选 Desktop 中转不可用");
            if (native.delegated) {
              try {
                const status = await checkGatewayGrant(native);
                if (status === 200) environment.summary = "本机客户端已获网关授权";
                else if (status === 401 || status === 403) environment = unavailable("网关已拒绝当前客户端授权");
                else environment = { ...environment, status: "warn", summary: `网关模型检测返回 HTTP ${status}` };
              } catch { environment = { ...environment, status: "warn", summary: "本机网关暂时无法连接" }; }
            }
            installation.desktopAvailable = Boolean(desktop?.baseUrl);
          } else if (provider === "codex") {
            oauth = environment.oauthLoggedIn ? { ...environment, status: "ok", loggedIn: true, method: "chatgpt", summary: "已登录 ChatGPT，订阅状态未确认" } : unavailable("未检测到官方 OAuth 登录");
          } else if (provider === "antigravity") {
            if (environment.method !== "relay") oauth = environment;
            else if (route.fileGateway) oauth = { ...unavailable("本机网关配置生效，官方登录待确认"), status: "warn" };
            else oauth = await probeMode("oauth", Object.fromEntries(Object.entries(executionEnv).filter(([k]) => !k.startsWith("AGY_LLM_GATEWAY_"))));
          } else if (provider === "opencode") {
            oauth = route.official.length ? { ...environment, status: "ok", method: route.officialOAuth ? "oauth" : "api_key", summary: "已配置官方服务商凭据，订阅状态未确认" } : unavailable("未检测到 OpenCode 官方凭据");
            if (route.models.length && route.providerIds.length && environment.status !== "ok") environment = { ...environment, status: "warn", summary: "已发现服务商配置，凭据待确认" };
          }
          const selected = route.mode === "oauth" && oauth ? oauth : environment;
          const modeStatus = result => ({ status: result.status, summary: result.summary, method: result.method || "none" });
          data = { ...installation, ...selected, authMode: route.mode, modes: { native_env: modeStatus(environment),
            ...(subscriptionProviders.includes(provider) && oauth ? { oauth: modeStatus(oauth) } : {}) } };
        }
        if (timedOut) data.summary = "检测超时，可重试";
        if (shellError && data.status === "missing") Object.assign(data, { status: "warn", summary: shellError.message });
        if (inFlight.get(provider)?.promise === p && (readJsonSafe(invalidationFile, {})[provider] || "") === invalidatedAt) cache.set(provider, { at: now(), data, invalidatedAt, identity: route.identity });
        return data;
      } finally {
        if (inFlight.get(provider)?.promise === p) inFlight.delete(provider);
      }
    })();
    inFlight.set(provider, { identity: route.identity, marker: invalidatedAt, promise: p });
    return p;
  }

  return {
    async inspect({ provider = "", force = false, all = false, shellEnv } = {}) {
      const shellError = env === process.env ? await (shellEnv || loginShellEnv()).then(() => null, (error) => error) : null;
      const targets = provider ? [provider] : (all ? PROVIDER_IDS : visibleProviderIds(settingsReader())).filter((id) => getDescriptor(id).authProbe);
      const entries = await Promise.all(targets.map(async (key) => [key, await probeOne(key, force, shellError)]));
      const records = quota.inspect({ force });
      return { auth: Object.fromEntries(entries.map(([key, data]) => [key, { ...data, quotas: ["relay", "native_env", "api_key"].includes(data.method) ? [] : records.filter((r) => r.provider === key) }])), quotas: records, checkedAtMs: now() };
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
