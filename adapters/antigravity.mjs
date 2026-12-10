import { CLI_INSTALL } from "../core/cli-install.mjs";
/**
 * Antigravity CLI (`agy`) adapter.
 *
 * Stage 0 verified (agy v1.5.25):
 *  - Must close stdin immediately (`stdinText: null`, `stdio: ['ignore', 'pipe', 'pipe']`)
 *  - Success is determined by `result` event (`status === 'SUCCESS'`), NOT exit code 0
 *  - `--mode auto` is unavailable on this account; writable mode uses
 *    `--mode accept-edits --sandbox --settings <permissions>` with shared irreversible
 *    command denials, reported in `result.denied_actions`
 *  - Working directory set via spawn cwd + `--add-dir <cwd>`
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { truncateText } from "../core/store-base.mjs";
import { PERMISSION_MODES, resolvePermissionMode } from "../core/permissions.mjs";
import { observeQuota, parseAgyQuota } from "../core/quota-events.mjs";
import { cliExecutionEnv, loginShellEnv, quoteShell, resolveCliBin, mcpPathsExist } from "../core/shell.mjs";
import { bashPatterns, CLAUDE_WORKER_DISALLOWED_TOOLS } from "../core/policy.mjs";

export const AGY_MIN_VERSION = "1.1.1";

const AGY_READONLY_ALLOW = [
  "command(git status*)",
  "command(git diff*)",
  "command(git log*)",
  "command(git branch*)",
  "command(git show*)",
  "command(git rev-parse*)",
  "command(git ls-files*)",
  "command(ls*)",
  "command(pwd)",
  "command(cat *)",
  "command(rg *)",
  "command(grep *)",
  "command(find *)",
  "command(head *)",
  "command(tail *)",
  "command(wc *)",
  "command(diff *)",
  "command(tree*)",
  "command(stat *)",
  "command(file *)",
  "command(which *)",
  "command(du *)",
  "command(jq *)",
  "command(gh repo view*)",
  "command(gh pr view*)",
  "command(gh issue view*)",
];

const AGY_WRITABLE_ALLOW = [
  "write_file(*)", ...AGY_READONLY_ALLOW,
  ...["git add", "git commit", "git checkout", "git switch", "npm", "npx", "pnpm", "yarn", "bun", "node", "go", "python3", "pytest", "make", "cargo", "mkdir", "cp", "mv", "curl"].map((command) => `command(${command} *)`),
];

export const resolveAgyBin = (context) => resolveCliBin("agy", "CLEF_AGY_BIN", context);

function compareSemver(a, b) {
  const pa = String(a || "").replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "").replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

const agyCapabilities = new Map();
export function detectAgyCapabilities(bin, version, run = (command, args, options) => {
  const result = spawnSync(command, args, options);
  return `${result.stdout || ""}\n${result.stderr || ""}`;
}, env = process.env) {
  const key = `${bin}:${version}`;
  if (agyCapabilities.has(key)) return agyCapabilities.get(key);
  let help = "";
  try { help = run(bin, ["--help"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "pipe"], env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } }); } catch (error) { help = `${error.stdout || ""}\n${error.stderr || ""}`; }
  const capabilities = {
    disableSlashCommands: /--disable-slash-commands\b/.test(help),
    inputFormatStreamJson: /--input-format\b[^\n]*stream-json/.test(help),
    stdinValidated: Boolean(version && compareSemver(version, "1.5.25") >= 0),
  };
  agyCapabilities.set(key, capabilities);
  return capabilities;
}

export function checkAgyVersion(env = process.env) {
  const bin = resolveAgyBin({ env });
  try {
    const out = execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 10_000, env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } }).trim();
    const m = out.match(/(\d+\.\d+\.\d+)/);
    const version = m ? m[1] : out;
    if (m && compareSemver(version, AGY_MIN_VERSION) < 0) {
      return { ok: false, version, error: `agy version ${version} < required ${AGY_MIN_VERSION}` };
    }
    return { ok: true, version, capabilities: detectAgyCapabilities(bin, version, undefined, env) };
  } catch (e) {
    return { ok: false, version: null, error: `agy not runnable: ${e.message}` };
  }
}

const AGY_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "ultra", "max"];
const AGY_EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|ultra|max)$/i;
const AGY_LABEL_EFFORT_RE = /^(.+?)\s*\((low|medium|high|xhigh|ultra|max)\)$/i;
const AGY_FAMILY_DEFAULT_EFFORT = {
  "gemini-4-neon": "high",
  "gemini-4-carbon": "medium",
  "gemini-4-hydrogen": "high",
  "claude-opus-5-5": "high",
  "claude-sonnet-5-5": "high",
};
const AGY_VARIANT_FAMILY_RE = /^(?:gemini-4-[a-z0-9-]+|claude-(?:opus|sonnet|haiku|fable)-[0-9-]+)$/i;

export function parseAgyModelVariant(id, label = "") {
  if (typeof id !== "string" || !id) return null;
  const idMatch = id.match(AGY_EFFORT_SUFFIX_RE);
  if (!idMatch) return null;
  const baseId = idMatch[1];
  const effort = idMatch[2].toLowerCase();
  const cleanLabel = typeof label === "string" ? label.trim() : "";
  if (cleanLabel && cleanLabel !== id) {
    const lblMatch = cleanLabel.match(AGY_LABEL_EFFORT_RE);
    if (!lblMatch || lblMatch[2].toLowerCase() !== effort) return null;
    return { baseId, baseLabel: lblMatch[1].trim(), effort };
  }
  if (!AGY_VARIANT_FAMILY_RE.test(baseId)) return null;
  return { baseId, baseLabel: baseId, effort };
}

export function groupAgyModels(rawEntries) {
  const byId = new Map();
  for (const entry of rawEntries || []) {
    const id = typeof entry?.id === "string" ? entry.id.trim() : "";
    if (!id) continue;
    const label = typeof entry?.label === "string" && entry.label.trim() ? entry.label.trim() : id;
    const variant = parseAgyModelVariant(id, label);
    if (!variant) {
      if (!byId.has(id)) {
        byId.set(id, { id, label, efforts: [] });
      }
      continue;
    }
    let group = byId.get(variant.baseId);
    if (!group) {
      group = {
        id: variant.baseId,
        label: variant.baseLabel,
        efforts: [],
        variantIds: {},
        defaultEffort: variant.effort,
      };
      byId.set(variant.baseId, group);
    }
    if (!group.variantIds) group.variantIds = {};
    group.variantIds[variant.effort] = id;
    if (!group.efforts.includes(variant.effort)) group.efforts.push(variant.effort);
  }
  const rank = (ef) => {
    const idx = AGY_EFFORT_ORDER.indexOf(ef);
    return idx === -1 ? 99 : idx;
  };
  return [...byId.values()].map((m) => {
    if (Array.isArray(m.efforts) && m.efforts.length) {
      m.efforts = [...m.efforts].sort((a, b) => rank(a) - rank(b));
    }
    return m;
  });
}

export function resolveAgyModelAndEffort(model = "", effort = "") {
  const cleanModel = typeof model === "string" ? model.trim() : "";
  const cleanEffort = typeof effort === "string" ? effort.trim().toLowerCase() : "";
  if (!cleanModel) return { model: "", effort: cleanEffort };

  const existingVariant = parseAgyModelVariant(cleanModel);
  if (existingVariant) {
    if (cleanEffort && AGY_EFFORT_ORDER.includes(cleanEffort)) {
      return { model: `${existingVariant.baseId}-${cleanEffort}`, effort: "" };
    }
    return { model: cleanModel, effort: "" };
  }

  if (AGY_VARIANT_FAMILY_RE.test(cleanModel)) {
    const chosenEffort = (cleanEffort && AGY_EFFORT_ORDER.includes(cleanEffort))
      ? cleanEffort
      : (AGY_FAMILY_DEFAULT_EFFORT[cleanModel.toLowerCase()] || "");
    if (chosenEffort) {
      return { model: `${cleanModel}-${chosenEffort}`, effort: "" };
    }
  }

  return { model: cleanModel, effort: cleanEffort };
}

export function buildCommand({
  mode = "new",
  nativeSessionId = "",
  prompt,
  cwd,
  readOnly = undefined,
  permissionMode,
  model = "",
  effort = "",
  role = "worker",
  capabilities,
  cliEnv = process.env,
}) {
  void role; // MCP gating for agy is enforced via AGENT_BRIDGE_ROLE in worker-exec.mjs
  const bin = resolveAgyBin({ env: cliEnv });
  const workDir = cwd || process.cwd();
  const supported = capabilities || checkAgyVersion(cliEnv).capabilities || {};
  // stdin mode is enabled only for versions validated by the real CLI smoke test.
  const useStdin = supported.inputFormatStreamJson && supported.stdinValidated === true;
  const args = [...(useStdin ? ["--print=", "--input-format", "stream-json"] : ["-p", prompt]), "--output-format", "stream-json", "--add-dir", workDir];
  if (supported.disableSlashCommands) args.push("--disable-slash-commands");

  if (mode === "resume" && nativeSessionId) {
    args.push("--conversation", nativeSessionId);
  }

  const permission = resolvePermissionMode({ permissionMode, readOnly });
  if (readOnly === true) {
    args.push(
      "--mode",
      "plan",
      "--sandbox",
      "--settings",
      JSON.stringify({ permissions: { allow: AGY_READONLY_ALLOW } })
    );
  } else if (permission === "full-access") {
    args.push("--dangerously-skip-permissions");
  } else {
    args.push(
      "--mode",
      "accept-edits",
      "--sandbox",
      "--settings",
      JSON.stringify({ permissions: { allow: ["write_file(*)", "command(*)"],
        deny: [...new Set(bashPatterns(CLAUDE_WORKER_DISALLOWED_TOOLS).flatMap((pattern) => pattern.endsWith(" *") ? [pattern.slice(0, -2), pattern] : [pattern]))].map((pattern) => `command(${pattern})`) } })
    );
  }

  const resolved = resolveAgyModelAndEffort(model, effort);
  if (resolved.model) args.push("--model", resolved.model);
  if (resolved.effort) args.push("--effort", resolved.effort);

  return {
    bin,
    args,
    cwd: workDir,
    stdinText: useStdin ? JSON.stringify({ event: "user", message: { role: "user", content: [{ type: "text", text: prompt }] } }) + "\n" : null,
    env: { AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    model: resolved.model || null,
    effort: resolved.effort || (effort ? String(effort).trim().toLowerCase() : null),
    sandbox: readOnly === true ? "read-only" : permission === "full-access" ? "bypassPermissions" : "accept-edits+sandbox",
  };
}

/** Parse one NDJSON line from `agy -p --output-format stream-json`. */
export function parseStreamLine(raw, ctx) {
  const out = [];
  if (!raw || typeof raw !== "object") return out;

  if (raw.conversation_id && !ctx.nativeSessionId) {
    ctx.nativeSessionId = raw.conversation_id;
  }

  if (raw.event === "init") {
    if (raw.conversation_id) ctx.nativeSessionId = raw.conversation_id;
    return out;
  }

  if (raw.event === "step_update" && raw.step_update) {
    const su = raw.step_update;
    if (su.conversation_id && !ctx.nativeSessionId) ctx.nativeSessionId = su.conversation_id;

    if (su.step_type === "agent_response") {
      ctx._respBuf = ctx._respBuf || new Map();
      const idx = su.step_index ?? 0;
      if (su.text_delta) {
        ctx._respBuf.set(idx, (ctx._respBuf.get(idx) || "") + su.text_delta);
        if (su.state !== "DONE") {
          out.push({ type: "stream_delta", textDelta: su.text_delta });
        }
      }
      if (su.state === "DONE") {
        out.push({ type: "stream_delta", reset: ["text", "thinking", "thinkingTokens"] });
        const full = (ctx._respBuf.get(idx) || "").trim();
        if (full) {
          ctx.lastMessage = full;
          out.push({ type: "message", id: `agy-m-${idx}`, text: full, phase: "commentary" });
        } else if (su.usage?.thinking_tokens > 0) {
          out.push({ type: "thinking", id: `agy-r-${idx}`, text: "", status: "completed" });
        }
      }
      return out;
    }

    if (su.step_type === "tool") {
      const idx = su.step_index ?? 0;
      const toolName = su.tool_name || su.tool_info?.name || "tool";
      const params = su.tool_info?.parameters || {};
      const errMsg = su.tool_info?.error?.message || "";
      const isDenied = Boolean(errMsg && /permission check failed|user denied permission/i.test(errMsg));

      let kind = "toolCall";
      let label = `调用工具: ${toolName}`;
      let detail = "";
      if (toolName === "run_command") {
        kind = "commandExecution";
        const cmd = String(params.CommandLine || params.command || "");
        label = `执行命令: ${truncateText(cmd, 110)}`;
        detail = cmd;
      } else if (["write_file", "edit_file", "write_to_file", "replace_file_content", "multi_replace_file_content"].includes(toolName)) {
        kind = "fileChange";
        const fp = String(params.Path || params.TargetFile || params.path || "");
        label = `修改文件${fp ? `: ${basename(fp)}` : ""}`;
        detail = fp;
      } else if (toolName === "search_web" || toolName === "read_url_content") {
        kind = "webSearch";
        label = `搜索: ${truncateText(params.query || params.Url || "", 100)}`;
        detail = String(params.query || params.Url || "");
      } else {
        detail = truncateText(JSON.stringify(params), 400);
      }

      const status =
        su.state === "ACTIVE"
          ? "running"
          : isDenied
            ? "denied"
            : su.state === "ERROR"
              ? "error"
              : "completed";

      out.push({
        type: "action",
        id: `agy-t-${idx}`,
        kind: isDenied ? "deniedAction" : kind,
        label: isDenied ? `被拒绝的操作: ${detail || label}` : label,
        detail,
        output: truncateText(su.tool_info?.output || errMsg || "", 1500),
        denied: isDenied,
        durationMs: typeof su.duration_seconds === "number" ? Math.round(su.duration_seconds * 1000) : null,
        status,
      });
    }
    return out;
  }

  if (raw.event === "result" && raw.result) {
    const r = raw.result;
    ctx.turnCompleted = true;
    ctx.seenResultEvent = true;
    if (r.conversation_id) ctx.nativeSessionId = r.conversation_id;
    const okStatus = String(r.status || "").toUpperCase() === "SUCCESS";
    const resp = typeof r.response === "string" ? r.response.trim() : "";
    const denied = Array.isArray(r.denied_actions) ? r.denied_actions : [];
    ctx.deniedActions = denied;
    ctx.usage = r.usage || null;
    if (resp) ctx.finalMessage = resp;

    if (r.finished_reason === "interrupted") {
      ctx.interrupted = true;
      ctx.isError = false;
      ctx.errorMessage = "";
      return out;
    }

    // Stage 0 verified: agy exits 0 even when headless permission denial leaves empty response.
    if (!okStatus) {
      ctx.isError = true;
      ctx.errorMessage = r.error || `agy result status: ${r.status || "UNKNOWN"}`;
    } else if (!resp && denied.length > 0) {
      ctx.isError = false; // captured as deniedActions / waiting_input
    }
    return out;
  }

  return out;
}

export function takeoverCommand(nativeSessionId, cwd) {
  if (!nativeSessionId) return "";
  const cmd = `agy --conversation ${quoteShell(nativeSessionId)}`;
  return cwd ? `cd ${quoteShell(cwd)} && ${cmd}` : cmd;
}

const AGY_USAGE_TIMEOUT_MS = 18_000;
const AGY_UNAUTH_RE = /not\s+logged\s+in|unauthenticated|login\s+required|please\s+sign\s+in|no\s+credentials|unauthorized|auth(?:entication)?\s+(?:failed|expired|required)/i;
export function parseAgyUsageText(text, observedAtMs = Date.now()) {
  const records = parseAgyQuota(text, observedAtMs);
  const lines = String(text || "").split("\n").map((l) => l.trim()).filter(Boolean);
  let weekly = null;
  let fiveHour = null;
  for (const line of lines) {
    const pct = line.match(/(\d+(?:\.\d+)?)%/);
    if (!pct) continue;
    if (/weekly/i.test(line) && weekly === null) weekly = pct[1];
    else if (/five\s*hour/i.test(line) && fiveHour === null) fiveHour = pct[1];
  }
  return { weekly, fiveHour, records, hasQuota: records.length > 0 || weekly !== null || fiveHour !== null };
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

function nativeGateway(home, env) {
  let gateway;
  try { gateway = JSON.parse(readFileSync(join(home, ".gemini", "config", "config.json"), "utf8"))?.gateway; }
  catch (error) { if (error.code !== "ENOENT") return "invalid"; }
  if (!env.AGY_LLM_GATEWAY_URL && gateway?.enabled !== true) return "";
  try {
    const url = new URL(env.AGY_LLM_GATEWAY_URL || gateway?.url);
    return ["http:", "https:"].includes(url.protocol) ? "configured" : "invalid";
  } catch { return "invalid"; }
}

export async function authProbe({ home, run, env, now, stateDir, previousOk = null }) {
  const bin = resolveAgyBin({ env, home });
  const loginCommand = descriptor.loginCommand();
  const gateway = nativeGateway(home, env);
  if (gateway) return { provider: "antigravity", installed: true, loggedIn: false, method: "relay",
    status: gateway === "configured" ? "ok" : "warn", summary: gateway === "configured" ? "已配置中转" : "网关配置暂无法解析",
    detail: "Antigravity 启动时使用原生 Enterprise Gateway 配置，连接由实际请求验证。",
    loginCommand, canAuthorize: false, quotaSummary: "" };
  const localOnboarded = readAgyLocalOnboarding(home);
  try {
    const { stdout = "" } = await run(bin, ["usage"], {
      env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
      timeout: AGY_USAGE_TIMEOUT_MS,
      maxBuffer: 128 * 1024,
      encoding: "utf8",
    });
    const parsed = parseAgyUsageText(stdout, now());
    observeQuota(parsed.records, stateDir);
    const loggedIn = !AGY_UNAUTH_RE.test(stdout) && (parsed.hasQuota || /limit|remaining/i.test(stdout));
    const quotaSummary = parsed.records.length ? parsed.records.map((r) => `${r.family} ${r.window} 已用 ${r.usedPct}%`).join(" · ") : [
      parsed.weekly !== null ? `周余量 ${parsed.weekly}%` : "",
      parsed.fiveHour !== null ? `5h 余量 ${parsed.fiveHour}%` : "",
    ].filter(Boolean).join(" · ");
    return {
      provider: "antigravity",
      installed: true,
      loggedIn,
      status: loggedIn ? "ok" : AGY_UNAUTH_RE.test(stdout) ? "unauthenticated" : "warn",
      method: loggedIn ? "google_oauth" : "none",
      quotaSummary,
      summary: loggedIn
        ? parsed.records.length
          ? "已授权（Google 账号）"
          : `已授权${quotaSummary ? `（${quotaSummary}）` : ""}`
        : AGY_UNAUTH_RE.test(stdout) ? "尚未授权 Antigravity CLI" : "Antigravity 认证状态暂未确认",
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


authProbe.okCacheTtlMs = 5 * 60_000;

export async function listModels({ run, item, validModel, maxBytes }) {
  await loginShellEnv().catch(() => {});
  const env = cliExecutionEnv();
  const { stdout } = await run(resolveAgyBin({ env }), ["models"], { encoding: "utf8", timeout: 8000, maxBuffer: maxBytes, env });
  const raw = String(stdout).replace(/\x1b\[[0-9;]*m/g, "").split("\n").flatMap((line) => {
    const match = line.trim().replace(/^[*•]\s+/, "").match(/^([A-Za-z0-9._:/-]+)(?:\s+(.+))?$/);
    return match && validModel(match[1]) && !/^(id|model|models|available)$/i.test(match[1]) ? [item(match[1], match[2] || match[1])] : [];
  });
  return groupAgyModels(raw);
}

const integration = {
  files: (home) => ({ antigravity: join(home, ".gemini", "config", "mcp_config.json") }),
  state({ read }) {
    const config = read("antigravity");
    const server = config.mcpServers?.clef;
    return { mcp: Boolean(server), enabled: Boolean(server) && !server.disabled,
      needsRepair: Boolean(server) && !mcpPathsExist(server.command, server.args) };
  },
  async change({ files, enabled, nodePath, serverPath, readObject, atomicJson }) {
    const config = readObject(files.antigravity);
    if (config.mcpServers !== undefined && (!config.mcpServers || typeof config.mcpServers !== "object" || Array.isArray(config.mcpServers))) throw new Error("mcpServers 配置无效");
    config.mcpServers ||= {};
    if (enabled) config.mcpServers.clef = { command: nodePath, args: [serverPath], env: { AGENT_BRIDGE_CALLER: "antigravity" } };
    else delete config.mcpServers.clef;
    atomicJson(files.antigravity, config);
  },
};

export const descriptor = {
  residentTransport: "acp",
  install: CLI_INSTALL.antigravity, resolveBin: resolveAgyBin,
  id: "antigravity", order: 30, aliases: ["agy"], label: "Antigravity", shortLabel: "Agy", color: "#138a64", binEnv: "CLEF_AGY_BIN", binName: "agy",
  catalog: { models: [""], efforts: ["", "low", "medium", "high", "xhigh", "max"], defaultModel: "", defaultEffort: "" },
  defaults: { permissionMode: "ask", guardrails: { enabled: true, text: "" }, extraProfileFields: {} },
  customProtocols: [],
  capabilities: { transport: "exec", steering: "queue", interrupt: "signal", resume: "replay", approvals: "launch-flags", rewind: false, compact: false, contextUsage: false, imagePrompts: false, fork: false, master: true, takeover: "headless", nativeSessions: false, quota: "active", streaming: "token",
    permissionModes: PERMISSION_MODES },
  preflight: () => checkAgyVersion(),
  mergeUsage: (previous, raw) => ({ rawUsage: raw || previous?.rawUsage || null }),
  quota: () => {},
  integration, listModels,
  authProbe, loginCommand: () => "agy", takeoverCommand,
  successRule: "resultEvent", interruptSignal: "SIGINT", callerWaitStrategy: "background-generic",
};
