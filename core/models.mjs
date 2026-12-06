import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { BRIDGE_CODEX_HOME } from "../adapters/codex.mjs";
import { groupAgyModels, resolveAgyBin } from "../adapters/antigravity.mjs";
import { PROVIDER_CATALOG } from "../adapters/index.mjs";
import { normalizeProviderBaseUrl, readSettings } from "./store.mjs";

export const MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_MODELS_BYTES = 512 * 1024;
const runAsync = promisify(execFile);
const validModel = (id) => typeof id === "string" && (id === "" || /^[A-Za-z0-9._:/-]{1,160}$/.test(id));
const item = (id, label = id, efforts = []) => ({ id, label: label || id || "跟随 CLI 默认", efforts });

export async function readLimitedJson(response, maxBytes = MAX_MODELS_BYTES) {
  if (!response.ok) throw new Error("模型接口请求失败");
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
  return provider.protocol === "openai" ? `${base}/models` : /\/v1$/i.test(base) ? `${base}/models` : `${base}/v1/models`;
}

export function createModelCatalog({ home = homedir(), codexHome = process.env.BRIDGE_CODEX_HOME || BRIDGE_CODEX_HOME,
  settingsReader = readSettings, run = runAsync, fetchImpl = fetch, now = Date.now } = {}) {
  const cache = new Map(), inFlight = new Map();
  function source(provider, customProviderId = "") {
    if (customProviderId) {
      const custom = settingsReader().customProviders.find((p) => p.id === customProviderId);
      if (!custom) throw new Error("仅接受已保存的 customProviderId");
      const driver = custom.protocol === "openai" ? "codex" : "claude";
      if (provider && provider !== driver) throw new Error("自定义服务商与执行端不匹配");
      const digest = createHash("sha256").update(JSON.stringify([custom.protocol, custom.baseUrl, custom.apiKey])).digest("hex");
      return { provider: driver, custom, key: `custom:${custom.id}:${digest}` };
    }
    if (!Object.hasOwn(PROVIDER_CATALOG, provider)) throw new Error("无效的模型服务商");
    return { provider, key: provider };
  }
  const fallback = (src) => src.custom
    ? [...new Set([...(src.custom.models || []), src.custom.plan?.model, src.custom.build?.model].filter(Boolean))].map((id) => item(id))
    : PROVIDER_CATALOG[src.provider].models.map((id) => item(id, id, src.provider === "codex" ? null : PROVIDER_CATALOG[src.provider].efforts));
  async function fetchCodex() {
    for (const dir of [...new Set([codexHome, join(home, ".codex")])]) {
      try {
        const data = JSON.parse(await readFile(join(dir, "models_cache.json"), "utf8"));
        const models = (Array.isArray(data) ? data : data.models || []).filter((m) => m.visibility === "list" && validModel(m.slug))
          .map((m) => item(m.slug, m.display_name || m.slug,
            (m.supported_reasoning_levels || []).map((x) => x.effort).filter((x) => typeof x === "string")));
        if (models.length) return models;
      } catch {}
    }
    throw new Error("未找到可用的 Codex 本机模型目录");
  }
  async function readClaudeModelCatalogCache() {
    const dir = join(home, ".claude/cache/model-catalog");
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const candidates = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const filePath = join(dir, entry.name);
      try {
        const [raw, info] = await Promise.all([readFile(filePath, "utf8"), stat(filePath)]);
        const data = JSON.parse(raw);
        const rawModels = data?.catalog?.config?.models;
        if (!Array.isArray(rawModels) || rawModels.length === 0) continue;
        candidates.push({
          fetchedAt: Number(data?.fetchedAt) || info.mtimeMs || 0,
          models: rawModels,
        });
      } catch {}
    }
    if (!candidates.length) return [];
    candidates.sort((a, b) => b.fetchedAt - a.fetchedAt);
    const rawModels = candidates[0].models;
    const ordered = [
      ...rawModels.filter((m) => m?.section === "main"),
      ...rawModels.filter((m) => m?.section !== "main"),
    ];
    const out = [];
    const seen = new Set();
    for (const m of ordered) {
      const id = typeof m?.id === "string" ? m.id.trim() : "";
      if (!id || !validModel(id) || seen.has(id)) continue;
      seen.add(id);
      const rawEfforts = Array.isArray(m?.runtime?.effort_levels)
        ? m.runtime.effort_levels
        : Array.isArray(m?.thinking?.effort_options)
          ? m.thinking.effort_options.map((x) => x?.id)
          : [];
      const efforts = [...new Set(rawEfforts.filter((x) => typeof x === "string" && x.trim()))];
      const label = typeof m?.name === "string" && m.name.trim() ? m.name.trim() : id;
      out.push(item(id, label, efforts));
    }
    return out;
  }
  async function fetchClaude() {
    const byId = new Map();
    byId.set("", item("", "跟随 CLI 默认", PROVIDER_CATALOG.claude.efforts));
    const officialModels = await readClaudeModelCatalogCache();
    for (const m of officialModels) {
      if (!byId.has(m.id)) byId.set(m.id, m);
    }
    for (const alias of ["opus", "sonnet", "haiku"]) {
      if (!byId.has(alias)) byId.set(alias, item(alias, alias, PROVIDER_CATALOG.claude.efforts));
    }
    const files = [];
    const root = join(home, ".claude/projects");
    for (const dir of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!dir.isDirectory()) continue;
      const folder = join(root, dir.name);
      for (const file of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
        const path = join(folder, file.name);
        const info = await stat(path).catch(() => null);
        if (info) files.push({ path, ...info });
      }
    }
    for (const file of files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 30)) {
      let handle;
      try {
        handle = await open(file.path, "r");
        const length = Math.min(file.size, 128 * 1024), buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, file.size - length);
        for (const line of buffer.toString("utf8").split("\n")) {
          try {
            const rec = JSON.parse(line), id = rec.message?.model || rec.requestedModel || rec.model;
            if (validModel(id) && id && id !== "<synthetic>" && !byId.has(id)) {
              byId.set(id, item(id, id, PROVIDER_CATALOG.claude.efforts));
            }
          } catch {}
        }
      } catch {} finally { await handle?.close(); }
    }
    return [...byId.values()];
  }
  async function fetchModels(src) {
    if (src.custom) {
      const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 6000);
      try {
        const headers = src.custom.protocol === "anthropic"
          ? { "x-api-key": src.custom.apiKey, "anthropic-version": "2023-06-01" }
          : { Authorization: `Bearer ${src.custom.apiKey}` };
        const response = await fetchImpl(modelsEndpoint(src.custom), { headers, redirect: "error", signal: ctrl.signal });
        const data = await readLimitedJson(response);
        return (Array.isArray(data.data) ? data.data : []).filter((x) => validModel(x.id) && x.id).map((x) => item(x.id));
      } finally { clearTimeout(timer); }
    }
    if (src.provider === "codex") return fetchCodex();
    if (src.provider === "claude") return fetchClaude();
    const { stdout } = await run(resolveAgyBin(), ["models"], { encoding: "utf8", timeout: 8000, maxBuffer: MAX_MODELS_BYTES });
    const raw = String(stdout).replace(/\x1b\[[0-9;]*m/g, "").split("\n").flatMap((line) => {
      const match = line.trim().replace(/^[*•]\s+/, "").match(/^([A-Za-z0-9._:/-]+)(?:\s+(.+))?$/);
      return match && validModel(match[1]) && !/^(id|model|models|available)$/i.test(match[1]) ? [item(match[1], match[2] || match[1])] : [];
    });
    return groupAgyModels(raw);
  }
  function result(src) {
    const entry = cache.get(src.key);
    return { provider: src.provider, customProviderId: src.custom?.id || "", models: entry?.models || fallback(src),
      updatedAtMs: entry?.at || null, stale: !entry || now() - entry.at >= MODEL_CACHE_TTL_MS,
      refreshing: inFlight.has(src.key) };
  }
  function refreshOne(src) {
    if (inFlight.has(src.key)) return inFlight.get(src.key);
    const promise = (async () => {
      try {
        const models = await fetchModels(src);
        if (!models.length) throw new Error("模型目录为空");
        cache.set(src.key, { models: [...new Map(models.map((m) => [m.id, m])).values()], at: now() });
        if (cache.size > 100) cache.delete(cache.keys().next().value);
        return { ...result(src), stale: false, refreshing: false };
      } catch {
        // Never expose remote error bodies (they may echo credentials), or timestamp a failed/empty response.
        return { ...result(src), refreshing: false, error: "模型拉取失败，保留原列表；可重试或自定义模型" };
      } finally { inFlight.delete(src.key); }
    })();
    inFlight.set(src.key, promise);
    return promise;
  }
  function sources({ provider = "", customProviderId = "" } = {}) {
    if (customProviderId || provider) return [source(provider, customProviderId)];
    return [...Object.keys(PROVIDER_CATALOG).map((p) => source(p)), ...settingsReader().customProviders.map((p) => source("", p.id))];
  }
  return {
    get(options = {}) {
      const catalog = {};
      for (const src of sources(options)) {
        const entry = result(src);
        if (entry.stale) void refreshOne(src);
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
