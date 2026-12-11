import { nativeProfile } from "./native-profile.mjs";
import { providerFetch } from "./provider-network.mjs";
import { cliExecutionEnv } from "./shell.mjs";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";

import { homedir } from "node:os";

import { promisify } from "node:util";
import { BRIDGE_CODEX_HOME } from "../adapters/codex.mjs";
import { PROVIDER_CATALOG, getDescriptor, driversForProtocol, visibleProviderIds } from "../adapters/index.mjs";
import { normalizeProviderModels } from "./model-profiles.mjs";
import { anthropicHeaders, normalizeProviderBaseUrl, readSettings } from "./store.mjs";

export const MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_MODELS_BYTES = 512 * 1024;
const runAsync = promisify(execFile);
const validModel = (id) => typeof id === "string" && (id === "" || /^[A-Za-z0-9._:/+@\[\]-]{1,160}$/.test(id));
const item = (id, label = id, efforts = []) => ({ id, label: label || id || "跟随 CLI 默认", efforts });

export async function readLimitedJson(response, maxBytes = MAX_MODELS_BYTES) {
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error("模型接口请求失败"), { status: response.status });
  }
  if (Number(response.headers.get("content-length")) > maxBytes) { await response.body?.cancel(); throw new Error("模型响应超过 512 KB"); }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("模型响应为空");
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("模型响应超过 512 KB");
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function modelsEndpoint(provider) {
  const base = normalizeProviderBaseUrl(provider.baseUrl, provider.protocol);
  if (provider.protocol === "anthropic") return `${base}/v1/models`;
  return provider.protocol === "openai-responses" ? `${base}/models` : /\/v1$/i.test(base) ? `${base}/models` : `${base}/v1/models`;
}

export function createModelCatalog({ home = homedir(), codexHome = process.env.BRIDGE_CODEX_HOME || BRIDGE_CODEX_HOME,
  settingsReader = readSettings, run = runAsync, fetchImpl = fetch, now = Date.now, env: parentEnv = process.env } = {}) {
  const cache = new Map(), inFlight = new Map();
  function source(provider, customProviderId = "", cwd = "") {
    if (customProviderId) {
      const custom = settingsReader().customProviders.find((p) => p.id === customProviderId);
      if (!custom) throw new Error("仅接受已保存的 customProviderId");
      const driver = provider || custom.defaultDriver || "";
      if (custom.runMode !== "direct" && driver && !driversForProtocol(custom.protocol).includes(driver)) throw new Error("自定义服务商与执行端不匹配");
      const digest = createHash("sha256").update(JSON.stringify([custom.protocol, custom.baseUrl, custom.credentialType, custom.apiKey, custom.network])).digest("hex");
      return { provider: custom.runMode === "direct" ? "direct" : driver, custom, key: `custom:${custom.id}:${digest}` };
    }
    if (!Object.hasOwn(PROVIDER_CATALOG, provider)) throw new Error("无效的模型服务商");
    const env = cliExecutionEnv(parentEnv), profile = settingsReader().providers?.[provider];
    const native = nativeProfile(provider, { profile, env, home, cwd });
    return { provider, native, env, cwd, key: provider + ":" + native.identity };
  }
  const fallback = (src) => src.custom
    ? normalizeProviderModels(src.custom.models || [])
    : src.native?.mode === "native_env" ? src.native.models.map(id => item(id, src.native.labels?.[id] || id, PROVIDER_CATALOG[src.provider].efforts))
    : PROVIDER_CATALOG[src.provider].models.map((id) => item(id, id, src.provider === "codex" ? null : PROVIDER_CATALOG[src.provider].efforts));
  async function fetchModels(src) {
    if (src.custom) {
      const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 6000);
      try {
        const headers = src.custom.protocol === "anthropic"
          ? anthropicHeaders(src.custom)
          : { Authorization: `Bearer ${src.custom.apiKey}` };
        const response = await (fetchImpl === fetch ? providerFetch(modelsEndpoint(src.custom), { headers, redirect: "error", signal: ctrl.signal }, src.custom.network) : fetchImpl(modelsEndpoint(src.custom), { headers, redirect: "error", signal: ctrl.signal }));
        const data = await readLimitedJson(response);
        return (Array.isArray(data.data) ? data.data : []).filter((x) => validModel(x.id) && x.id).map((x) => item(x.id, x.name || x.id, Array.isArray(x.efforts) ? x.efforts : Array.isArray(x.supported_reasoning_efforts) ? x.supported_reasoning_efforts : []));
      } finally { clearTimeout(timer); }
    }
    const route = src.native;
    if (route.restricted || route.missing || (route.models.length && !(route.headers && route.baseUrl))) return fallback(src);
    if (route.baseUrl && route.headers) {
      const url = src.provider === "codex" ? route.baseUrl + "/models" : modelsEndpoint({ baseUrl: route.baseUrl, protocol: "anthropic" });
      const response = await fetchImpl(url, { headers: route.headers, redirect: "error", signal: AbortSignal.timeout(6000) });
      const data = await readLimitedJson(response);
      return [...fallback(src), ...(Array.isArray(data.data) ? data.data : []).filter(m => validModel(m.id) && m.id).map(m => item(m.id, m.display_name || m.name || m.id))];
    }
    if (!route.cliCatalog || (route.mode === "oauth" && route.fileGateway)) return [];
    const env = { ...src.env };
    if (route.mode === "oauth" && src.provider === "antigravity") for (const key of Object.keys(env)) if (key.startsWith("AGY_LLM_GATEWAY_")) delete env[key];
    const models = await getDescriptor(src.provider).listModels({ home, codexHome, env, cwd: src.cwd || undefined, run, item, validModel, maxBytes: MAX_MODELS_BYTES });
    return route.providerIds?.length ? models.filter(m => route.providerIds.includes(m.id.split("/")[0])) : models;
  }
  function result(src) {
    const entry = cache.get(src.key);
    const route = src.native;
    let models = entry?.models || fallback(src);
    if (entry && src.custom) {
      const discovered = new Set(models.map(m => m.id));
      models = [...models, ...fallback(src).filter(m => !discovered.has(m.id))];
    }
    if (route && ["codex","claude","antigravity","opencode","pi","dsh"].includes(src.provider)) {
      models = [item("", route.defaultModel ? "跟随配置默认 · " + route.defaultModel : "跟随 CLI 默认", PROVIDER_CATALOG[src.provider].efforts), ...models.filter(m => m.id)];
    }
    return { provider: src.provider, customProviderId: src.custom?.id || "", models,
      ...(route ? { mode: route.mode, origin: route.origin, directory: src.cwd, defaultModel: route.defaultModel,
        modelNotice: route.missing ? route.unavailableReason || "所选中转配置已不可用" : models.length === 1 ? "当前配置未提供模型列表" : "" } : {}),
      modelProfiles: (src.custom?.modelProfiles || settingsReader().providers?.[src.provider]?.modelProfiles || []).map(({ id, alias, model, effort, fast, permissionMode }) => ({ id, alias, model, effort, fast, permissionMode })),
      ...(src.custom && entry ? { directoryModelIds: entry.models.map(m => m.id) } : {}),
      updatedAtMs: entry?.at || null, stale: !entry || now() - entry.at >= MODEL_CACHE_TTL_MS,
      refreshing: inFlight.has(src.key) };
  }
  function refreshOne(src) {
    if (inFlight.has(src.key)) return inFlight.get(src.key);
    const promise = (async () => {
      try {
        const models = await fetchModels(src);
        if (!models.length && !src.native) throw new Error("模型目录为空");
        cache.set(src.key, { models: [...new Map(models.map((m) => [m.id, m])).values()], at: now() });
        if (cache.size > 100) cache.delete(cache.keys().next().value);
        return { ...result(src), stale: false, refreshing: false };
      } catch (error) {
        // Never expose remote error bodies (they may echo credentials), or timestamp a failed/empty response.
        return { ...result(src), refreshing: false, error: src.custom && error.status ? `模型目录 HTTP ${error.status}；手动模型可单独测试对话` : src.native?.mode === "native_env" ? "当前配置的模型目录读取失败，可重新检测" : "模型拉取失败，可重新检测" };
      } finally { inFlight.delete(src.key); }
    })();
    inFlight.set(src.key, promise);
    return promise;
  }
  function sources({ provider = "", customProviderId = "", cwd = "" } = {}) {
    if (customProviderId || provider) return [source(provider, customProviderId, cwd)];
    return [...visibleProviderIds(settingsReader()).map((p) => source(p, "", cwd)), ...settingsReader().customProviders.filter((p) => p.enabled !== false).filter((p) => p.runMode === "direct" || p.defaultDriver).map((p) => source("", p.id))];
  }
  return {
    get(options = {}) {
      const catalog = {};
      for (const src of sources(options)) {
        const entry = result(src);
        if (entry.stale && !src.custom) void refreshOne(src);
        catalog[src.custom?.id || src.provider] = result(src);
      }
      return { catalog };
    },
    async refresh(options = {}) {
      const entries = await Promise.all(sources(options).map(async (src) => [src.custom?.id || src.provider, await refreshOne(src)]));
      return { catalog: Object.fromEntries(entries) };
    },
  };
}

export const modelCatalog = createModelCatalog();
