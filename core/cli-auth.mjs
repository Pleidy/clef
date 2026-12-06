/**
 * Standalone CLI authentication status inspector & safe login command builder
 * for Codex, Claude Code, and Antigravity (zero desktop-app dependency).
 */

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { resolveAgyBin } from "../adapters/antigravity.mjs";
import { CLAUDE_OAUTH_SETTINGS, resolveClaudeBin } from "../adapters/claude.mjs";
import { ensureBridgeCodexHome, resolveCodexBin } from "../adapters/codex.mjs";
import { quoteShell } from "./shell.mjs";
import { readSettings } from "./store.mjs";

const runAsync = promisify(execFile);
const VALID_PROVIDERS = new Set(["codex", "claude", "antigravity"]);
const AUTH_CACHE_TTL_MS = 30_000;
const AGY_AUTH_OK_CACHE_TTL_MS = 5 * 60_000;
const AGY_USAGE_TIMEOUT_MS = 18_000;
const AGY_UNAUTH_RE = /not\s+logged\s+in|unauthenticated|login\s+required|please\s+sign\s+in|no\s+credentials|unauthorized|auth(?:entication)?\s+(?:failed|expired|required)/i;
const CLAUDE_STRIP_ENV = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
  "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];

function extractHost(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  try {
    return new URL(rawUrl.trim()).host || "";
  } catch {
    return "";
  }
}

function readClaudeRelayHint(home) {
  try {
    const file = join(home, ".claude", "settings.json");
    if (!existsSync(file)) return { relayHost: "", hasRelayCreds: false };
    const cfg = JSON.parse(readFileSync(file, "utf8"));
    const env = cfg?.env && typeof cfg.env === "object" ? cfg.env : {};
    const baseUrl = typeof env.ANTHROPIC_BASE_URL === "string" ? env.ANTHROPIC_BASE_URL.trim() : "";
    const host = extractHost(baseUrl);
    const isThirdPartyHost = Boolean(host && host !== "api.anthropic.com");
    const hasRelayCreds = Boolean(
      (typeof env.ANTHROPIC_AUTH_TOKEN === "string" && env.ANTHROPIC_AUTH_TOKEN.trim()) ||
      (typeof env.ANTHROPIC_API_KEY === "string" && env.ANTHROPIC_API_KEY.trim())
    );
    return { relayHost: isThirdPartyHost ? host : "", hasRelayCreds };
  } catch {
    return { relayHost: "", hasRelayCreds: false };
  }
}

function sanitizeHttpProxyUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const u = new URL(raw.trim());
    if ((u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password && u.hostname) {
      return u.href.replace(/\/+$/, "");
    }
  } catch {}
  return "";
}

export function buildClaudeOAuthLoginCommand(proxyGuard = null) {
  const parts = ["env"];
  for (const key of CLAUDE_STRIP_ENV) parts.push("-u", key);
  const proxyUrl = proxyGuard?.enabled ? sanitizeHttpProxyUrl(proxyGuard.proxyUrl) : "";
  if (proxyUrl) {
    for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
      parts.push(`${k}=${quoteShell(proxyUrl)}`);
    }
    parts.push(`NO_PROXY=${quoteShell("127.0.0.1,localhost,::1")}`);
    parts.push(`no_proxy=${quoteShell("127.0.0.1,localhost,::1")}`);
  }
  parts.push("claude", "--settings", quoteShell(CLAUDE_OAUTH_SETTINGS), "auth", "login");
  return parts.join(" ");
}

function parseAgyUsageText(text) {
  const lines = String(text || "").split("\n").map((l) => l.trim()).filter(Boolean);
  let weekly = null;
  let fiveHour = null;
  for (const line of lines) {
    const pct = line.match(/(\d+(?:\.\d+)?)%/);
    if (!pct) continue;
    if (/weekly/i.test(line) && weekly === null) weekly = pct[1];
    else if (/five\s*hour/i.test(line) && fiveHour === null) fiveHour = pct[1];
  }
  return { weekly, fiveHour, hasQuota: weekly !== null || fiveHour !== null };
}

function readAgyLocalOnboarding(home) {
  try {
    const file = join(home, ".gemini", "antigravity-cli", "cache", "onboarding.json");
    if (!existsSync(file)) return false;
    const data = JSON.parse(readFileSync(file, "utf8"));
    return Boolean(data?.onboardingComplete || data?.consumerOnboardingComplete || data?.enterpriseOnboardingComplete);
  } catch {
    return false;
  }
}

function isTimeoutOrTransientErr(err) {
  if (!err) return false;
  if (err.killed || err.signal === "SIGTERM" || err.signal === "SIGKILL") return true;
  const code = String(err.code || "");
  if (["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ENOTFOUND"].includes(code)) return true;
  const msg = `${err.message || ""}\n${err.stderr || ""}\n${err.stdout || ""}`;
  return /timed?\s*out|deadline\s+exceeded|network|connection\s+(?:reset|refused|closed)|temporarily\s+unavailable|unavailable/i.test(msg);
}

export function createCliAuth({
  home = homedir(),
  run = runAsync,
  settingsReader = readSettings,
  ensureCodexHome = ensureBridgeCodexHome,
  env = process.env,
  now = Date.now,
} = {}) {
  const cache = new Map();
  const inFlight = new Map();

  async function probeCodex() {
    const bin = resolveCodexBin();
    const loginCommand = "codex login";
    try {
      const { stdout = "", stderr = "" } = await run(bin, ["login", "status"], {
        env,
        timeout: 4000,
        maxBuffer: 64 * 1024,
        encoding: "utf8",
      });
      const text = `${stdout}\n${stderr}`.trim();
      const loggedIn = /logged in/i.test(text);
      if (loggedIn) {
        try { ensureCodexHome(); } catch {}
      }
      const isChatGpt = /chatgpt/i.test(text);
      const isApiKey = /api[\s_-]*key/i.test(text);
      return {
        provider: "codex",
        installed: true,
        loggedIn,
        status: loggedIn ? "ok" : "unauthenticated",
        method: isChatGpt ? "chatgpt" : isApiKey ? "api_key" : loggedIn ? "unknown" : "none",
        summary: loggedIn
          ? isChatGpt ? "已授权（ChatGPT 账号）" : isApiKey ? "已授权（API Key）" : "已授权"
          : "尚未授权 Codex CLI",
        detail: loggedIn
          ? "Codex 凭据有效，已自动同步至 ~/.clef/codex-home/auth.json。"
          : "无需安装 Codex 桌面版，点击「发起授权」将在终端启动浏览器 OAuth 登录。",
        loginCommand,
        loginLabel: loggedIn ? "重新授权" : "发起授权",
        canAuthorize: true,
      };
    } catch (err) {
      const missing = err?.code === "ENOENT";
      return {
        provider: "codex",
        installed: !missing,
        loggedIn: false,
        status: missing ? "missing" : "unauthenticated",
        method: "none",
        summary: missing ? "未安装 Codex CLI" : "尚未授权 Codex CLI",
        detail: missing
          ? "请先安装 codex CLI 后再刷新检测。"
          : "无需安装 Codex 桌面版，点击「发起授权」将在终端启动浏览器 OAuth 登录。",
        loginCommand,
        loginLabel: "发起授权",
        canAuthorize: !missing,
      };
    }
  }

  async function probeClaude() {
    const bin = resolveClaudeBin();
    const settings = settingsReader();
    const claudeCfg = settings.providers?.claude || {};
    const { relayHost, hasRelayCreds } = readClaudeRelayHint(home);
    const loginCommand = buildClaudeOAuthLoginCommand(claudeCfg.proxyGuard);

    const cleanEnv = { ...env };
    for (const key of CLAUDE_STRIP_ENV) delete cleanEnv[key];
    cleanEnv.ANTHROPIC_BASE_URL = "https://api.anthropic.com";

    let oauthStatus = null;
    let missing = false;
    try {
      const { stdout = "" } = await run(bin, ["--settings", CLAUDE_OAUTH_SETTINGS, "auth", "status"], {
        env: cleanEnv,
        timeout: 5000,
        maxBuffer: 128 * 1024,
        encoding: "utf8",
      });
      oauthStatus = JSON.parse(stdout);
    } catch (err) {
      if (err?.code === "ENOENT") missing = true;
      else if (err?.stdout) {
        try { oauthStatus = JSON.parse(err.stdout); } catch {}
      }
    }

    if (missing) {
      return {
        provider: "claude",
        installed: false,
        loggedIn: false,
        oauthLoggedIn: false,
        relayHost,
        status: "missing",
        method: "none",
        summary: "未安装 Claude Code CLI",
        detail: "请先安装 claude CLI 后再刷新检测。",
        loginCommand,
        loginLabel: "发起官方 OAuth 授权",
        canAuthorize: false,
      };
    }

    const validOAuthMethod = !oauthStatus?.authMethod || ["claude.ai", "oauth_token", "oauth"].includes(oauthStatus.authMethod);
    const oauthLoggedIn = oauthStatus?.loggedIn === true && !oauthStatus?.apiKeySource && validOAuthMethod;
    const authMode = claudeCfg.authMode === "oauth" ? "oauth" : "native_env";

    if (oauthLoggedIn) {
      const usingRelay = authMode !== "oauth" && (relayHost || hasRelayCreds);
      return {
        provider: "claude",
        installed: true,
        loggedIn: true,
        oauthLoggedIn: true,
        relayHost,
        status: usingRelay ? "warn" : "ok",
        method: "oauth",
        summary: usingRelay ? "官方 OAuth 已就绪（当前仍为环境配置模式）" : "已授权（官方 OAuth 订阅）",
        detail: usingRelay
          ? `已检测到本机官方 OAuth 登录态，但当前模式沿用 ~/.claude/settings.json（${relayHost || "中转凭据"}）。建议在下方切换为「官方 OAuth 订阅」。`
          : "使用官方订阅 OAuth 凭据，启动时自动屏蔽中转环境变量。",
        loginCommand,
        loginLabel: "重新授权",
        canAuthorize: true,
      };
    }

    if (relayHost || hasRelayCreds) {
      return {
        provider: "claude",
        installed: true,
        loggedIn: false,
        oauthLoggedIn: false,
        relayHost,
        status: "warn",
        method: "relay_env",
        summary: "检测到中转环境变量覆盖，官方 OAuth 尚未授权",
        detail: `当前 ~/.claude/settings.json 指向 ${relayHost || "第三方 API 凭据"}。点击右侧按钮将自动隔离中转并拉起官方浏览器授权，不修改你的原配置文件。`,
        loginCommand,
        loginLabel: "发起官方 OAuth 授权",
        canAuthorize: true,
      };
    }

    return {
      provider: "claude",
      installed: true,
      loggedIn: false,
      oauthLoggedIn: false,
      relayHost: "",
      status: "unauthenticated",
      method: "none",
      summary: "尚未授权 Claude Code CLI",
      detail: "无需安装 Claude 桌面版，点击右侧按钮将拉起浏览器完成官方 OAuth 登录。",
      loginCommand,
      loginLabel: "发起官方 OAuth 授权",
      canAuthorize: true,
    };
  }

  async function probeAntigravity(previousOk = null) {
    const bin = resolveAgyBin();
    const loginCommand = "agy";
    const localOnboarded = readAgyLocalOnboarding(home);
    try {
      const { stdout = "" } = await run(bin, ["usage"], {
        env,
        timeout: AGY_USAGE_TIMEOUT_MS,
        maxBuffer: 128 * 1024,
        encoding: "utf8",
      });
      const parsed = parseAgyUsageText(stdout);
      const loggedIn = parsed.hasQuota || /limit|remaining/i.test(stdout);
      const quotaSummary = [
        parsed.weekly !== null ? `周余量 ${parsed.weekly}%` : "",
        parsed.fiveHour !== null ? `5h 余量 ${parsed.fiveHour}%` : "",
      ].filter(Boolean).join(" · ");
      return {
        provider: "antigravity",
        installed: true,
        loggedIn,
        status: loggedIn ? "ok" : "unauthenticated",
        method: loggedIn ? "google_oauth" : "none",
        quotaSummary,
        summary: loggedIn ? `已授权${quotaSummary ? `（${quotaSummary}）` : ""}` : "尚未授权 Antigravity CLI",
        detail: loggedIn
          ? "Antigravity CLI 账号授权有效，可直接作为主会话或子执行器调度。"
          : "无需安装 Antigravity 桌面版，点击「发起授权」将在终端启动 agy 并按提示完成浏览器 Google 登录。",
        loginCommand,
        loginLabel: loggedIn ? "终端切换账号" : "发起授权",
        canAuthorize: true,
      };
    } catch (err) {
      const missing = err?.code === "ENOENT";
      if (missing) {
        return {
          provider: "antigravity",
          installed: false,
          loggedIn: false,
          status: "missing",
          method: "none",
          quotaSummary: "",
          summary: "未安装 Antigravity CLI (agy)",
          detail: "请先安装 agy CLI 后再刷新检测。",
          loginCommand,
          loginLabel: "发起授权",
          canAuthorize: false,
        };
      }
      const combined = `${err?.stdout || ""}\n${err?.stderr || ""}\n${err?.message || ""}`;
      const explicitUnauth = AGY_UNAUTH_RE.test(combined);
      if (!explicitUnauth && (isTimeoutOrTransientErr(err) || previousOk || localOnboarded)) {
        if (previousOk || localOnboarded) {
          const prevQuota = previousOk?.quotaSummary || "";
          return {
            provider: "antigravity",
            installed: true,
            loggedIn: true,
            status: "ok",
            method: "google_oauth",
            quotaSummary: prevQuota,
            transientFailure: true,
            summary: prevQuota ? `已授权（${prevQuota}）` : "已授权（配额同步较慢）",
            detail: "本机 Antigravity 授权有效；本次 agy usage 配额查询超时或网络波动，已保留授权状态，稍后可手动刷新余量。",
            loginCommand,
            loginLabel: "终端切换账号",
            canAuthorize: true,
          };
        }
        return {
          provider: "antigravity",
          installed: true,
          loggedIn: false,
          status: "warn",
          method: "unknown",
          quotaSummary: "",
          transientFailure: true,
          summary: "Antigravity 授权检测超时",
          detail: "agy usage 查询超时或网络波动，未确认未登录状态，请稍后点击刷新重试。",
          loginCommand,
          loginLabel: "发起授权",
          canAuthorize: true,
        };
      }
      return {
        provider: "antigravity",
        installed: true,
        loggedIn: false,
        status: "unauthenticated",
        method: "none",
        quotaSummary: "",
        summary: "尚未授权 Antigravity CLI",
        detail: "无需安装 Antigravity 桌面版，点击「发起授权」将在终端启动 agy 并按提示完成浏览器 Google 登录。",
        loginCommand,
        loginLabel: "发起授权",
        canAuthorize: true,
      };
    }
  }

  async function probeOne(provider, force = false) {
    if (!VALID_PROVIDERS.has(provider)) throw new Error(`无效的 CLI 服务商：${provider}`);
    const existing = cache.get(provider);
    const ttl = provider === "antigravity" && existing?.data?.status === "ok" && !existing?.data?.transientFailure
      ? AGY_AUTH_OK_CACHE_TTL_MS
      : existing?.data?.transientFailure
        ? 5_000
        : AUTH_CACHE_TTL_MS;
    if (!force && existing && now() - existing.at < ttl) {
      return existing.data;
    }
    if (!force && inFlight.has(provider)) return inFlight.get(provider);
    const previousOk = existing?.data?.loggedIn && existing?.data?.status === "ok" ? existing.data : null;
    const p = (async () => {
      try {
        const data = provider === "codex"
          ? await probeCodex()
          : provider === "claude"
            ? await probeClaude()
            : await probeAntigravity(previousOk);
        cache.set(provider, { at: now(), data });
        return data;
      } finally {
        inFlight.delete(provider);
      }
    })();
    inFlight.set(provider, p);
    return p;
  }

  return {
    async inspect({ provider = "", force = false } = {}) {
      const targets = provider ? [provider] : ["codex", "claude", "antigravity"];
      const entries = await Promise.all(targets.map(async (key) => [key, await probeOne(key, force)]));
      return { auth: Object.fromEntries(entries), checkedAtMs: now() };
    },
    clearCache() {
      cache.clear();
    },
  };
}

export const cliAuth = createCliAuth();
