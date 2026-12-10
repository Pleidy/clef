import { execFile } from "node:child_process";
import { connect } from "node:net";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const REGION_CACHE_TTL_MS = 60_000;

export function validateProxyGuard(guard = {}) {
  if (!guard || typeof guard !== "object" || Array.isArray(guard) ||
      Object.keys(guard).some((key) => !["enabled", "proxyUrl", "allowedRegions", "blockedRegions"].includes(key))) {
    throw new Error("proxyGuard 包含非法字段");
  }
  if (guard.enabled !== undefined && typeof guard.enabled !== "boolean") throw new Error("代理 enabled 必须是布尔值");
  const proxyUrl = guard.proxyUrl ?? "http://127.0.0.1:7897";
  let url;
  try { url = new URL(proxyUrl); } catch { throw new Error("代理必须是有效的 HTTP(S) URL"); }
  if (typeof proxyUrl !== "string" || !["http:", "https:"].includes(url.protocol) || !url.hostname || url.search || url.hash || url.pathname !== "/") {
    throw new Error("Claude 仅支持 HTTP/HTTPS 代理，不支持 SOCKS");
  }
  const regions = (value) => {
    if (!Array.isArray(value) || value.length > 250 || value.some((x) => typeof x !== "string" || !/^[A-Za-z]{2}$/.test(x))) {
      throw new Error("出口地区必须是两位国家/地区码数组");
    }
    return [...new Set(value.map((x) => x.toUpperCase()))];
  };
  return { enabled: guard.enabled === true, proxyUrl, allowedRegions: regions(guard.allowedRegions ?? []), blockedRegions: regions(guard.blockedRegions ?? []) };
}

export function checkProxyTcp(url, timeoutMs = 1800) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || (url.protocol === "https:" ? 443 : 80)) });
    const finish = (error) => { clearTimeout(timer); socket.destroy(); error ? reject(error) : resolve(); };
    const timer = setTimeout(() => finish(new Error("proxy timeout")), Math.min(timeoutMs, 2000));
    socket.once("connect", () => finish());
    socket.once("error", () => finish(new Error("proxy unavailable")));
  });
}

export function claudeProxyEnv(guard) {
  if (!guard?.enabled) return {};
  return { HTTP_PROXY: guard.proxyUrl, http_proxy: guard.proxyUrl, HTTPS_PROXY: guard.proxyUrl, https_proxy: guard.proxyUrl,
    NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1" };
}

export function createProxyGuard({ tcpCheck = checkProxyTcp, run = execFileAsync, now = Date.now } = {}) {
  const cache = new Map();
  return async function checkClaudeProxyGuard(input, { testRegion = false } = {}) {
    const guard = validateProxyGuard(input);
    if (!guard.enabled) return { ok: true, enabled: false, region: null, env: {} };
    try { await tcpCheck(new URL(guard.proxyUrl)); }
    catch { throw new Error("Claude 代理端口不可达，已拒绝启动；请检查代理设置后重试（不会回落直连）"); }
    let region = null;
    if (testRegion || guard.allowedRegions.length || guard.blockedRegions.length) {
      const previous = cache.get(guard.proxyUrl);
      if (previous && now() - previous.at < REGION_CACHE_TTL_MS) region = previous.region;
      else {
        let stdout;
        try {
          ({ stdout } = await run("/usr/bin/curl", ["-q", "--noproxy", "", "--proxy", guard.proxyUrl,
            "--connect-timeout", "2", "--max-time", "3", "-fsS", "https://www.cloudflare.com/cdn-cgi/trace"],
          { encoding: "utf8", timeout: 3500, maxBuffer: 64 * 1024 }));
        } catch { throw new Error("无法通过指定代理检测出口地区，已拒绝启动（不会回落直连）"); }
        region = String(stdout).match(/^loc=([A-Z]{2})\s*$/m)?.[1];
        if (!region) throw new Error("代理出口未返回有效地区码，已拒绝启动");
        cache.set(guard.proxyUrl, { region, at: now() });
        if (cache.size > 100) cache.delete(cache.keys().next().value);
      }
      if (guard.blockedRegions.includes(region) || (guard.allowedRegions.length && !guard.allowedRegions.includes(region))) {
        throw new Error(`Claude 代理出口地区 ${region} 不符合地区门禁，已拒绝启动`);
      }
    }
    return { ok: true, enabled: true, region, env: claudeProxyEnv(guard) };
  };
}

export const checkClaudeProxyGuard = createProxyGuard();
