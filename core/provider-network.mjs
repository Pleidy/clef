import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { validateProxyGuard } from "./proxy-guard.mjs";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { Readable } from "node:stream";
import { cliExecutionEnv } from "./shell.mjs";

const runAsync = promisify(execFile);
const proxyKeys = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"];

export function validateProviderNetwork(network = {}) {
  const mode = network.mode ?? "system";
  if (!["system", "proxy", "direct"].includes(mode)) throw Error("无效的网络出口");
  return { mode, ...(mode === "proxy" ? { proxyUrl: validateProxyGuard({ proxyUrl: network.proxyUrl }).proxyUrl } : {}) };
}

export async function providerNetworkEnv(network, env, { run = runAsync, platform = process.platform } = {}) {
  const { mode, proxyUrl } = validateProviderNetwork(network);
  const local = [...new Set([...(env.NO_PROXY || "").split(","), ...(env.no_proxy || "").split(","), "127.0.0.1", "localhost", "::1"].filter(Boolean))].join(",");
  const out = { NO_PROXY: local, no_proxy: local };
  if (mode === "direct") return { ...out, ...Object.fromEntries(proxyKeys.map((key) => [key, ""])) };
  if (mode === "proxy") return { ...out, HTTP_PROXY: proxyUrl, http_proxy: proxyUrl, HTTPS_PROXY: proxyUrl, https_proxy: proxyUrl, ALL_PROXY: "", all_proxy: "" };
  if (proxyKeys.some((key) => env[key])) return { ...out, ...Object.fromEntries(proxyKeys.filter((key) => env[key]).map((key) => [key, env[key]])) };
  if (platform !== "darwin") return out;
  const { stdout } = await run("/usr/sbin/scutil", ["--proxy"], { encoding: "utf8", timeout: 2000, maxBuffer: 16384 });
  const value = (key) => String(stdout).match(new RegExp(`^\\s*${key}\\s*:\\s*(\\S+)`, "m"))?.[1];
  const address = (prefix) => value(`${prefix}Enable`) === "1" && value(`${prefix}Proxy`) && value(`${prefix}Port`)
    ? `http://${value(`${prefix}Proxy`)}:${value(`${prefix}Port`)}` : "";
  const http = address("HTTP"), https = address("HTTPS");
  if (http || https) Object.assign(out, { HTTP_PROXY: http || https, http_proxy: http || https, HTTPS_PROXY: https || http, https_proxy: https || http });
  return out;
}

/** Direct API uses the same per-provider exit as CLI children, without a global proxy. */
export async function providerFetch(url, options, network) {
  const env = await providerNetworkEnv(network, cliExecutionEnv());
  const target = new URL(url), hostname = target.hostname.replace(/^\[|\]$/g, "");
  const bypass = env.NO_PROXY.split(",").some((entry) => entry === "*" || hostname === entry || entry.startsWith(".") && hostname.endsWith(entry));
  const address = target.protocol === "https:" ? env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy : env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy;
  if (!address || bypass) return fetch(url, options);
  const proxy = new URL(address), proxyClient = proxy.protocol === "https:" ? https : http;
  const proxyHeaders = proxy.username ? { "Proxy-Authorization": `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}` } : {};
  let agent;
  if (target.protocol === "https:") {
    agent = new https.Agent();
    agent.createConnection = (_options, callback) => {
      const tunnel = proxyClient.request(proxy, { method: "CONNECT", path: `${target.hostname}:${target.port || 443}`, headers: { Host: `${target.hostname}:${target.port || 443}`, ...proxyHeaders }, signal: options.signal });
      tunnel.once("error", callback);
      tunnel.once("connect", (response, socket, head) => {
        if (response.statusCode !== 200) { socket.destroy(); callback(Error(`HTTP 代理返回 ${response.statusCode}`)); return; }
        if (head.length) socket.unshift(head);
        const secure = tls.connect({ socket, servername: hostname });
        secure.once("error", callback);
        secure.once("secureConnect", () => callback(null, secure));
      });
      tunnel.end();
    };
  }
  return new Promise((resolve, reject) => {
    const client = target.protocol === "https:" ? https : proxyClient;
    const request = client.request(target.protocol === "https:" ? target : proxy, {
      method: options.method, headers: { ...options.headers, Host: target.host, ...(agent ? {} : proxyHeaders) }, signal: options.signal,
      ...(agent ? { agent } : { path: target.href }),
    }, (response) => {
      response.once("close", () => agent?.destroy());
      resolve(new Response(Readable.toWeb(response), { status: response.statusCode, headers: Object.fromEntries(Object.entries(response.headers).filter(([, value]) => value !== undefined).map(([key, value]) => [key, Array.isArray(value) ? value.join(", ") : value])) }));
    });
    request.once("error", (error) => { agent?.destroy(); reject(error); });
    request.end(options.body);
  });
}
