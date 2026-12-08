/** Registered CLI plans, local task lifecycle and npm version discovery. */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { getDescriptor, PROVIDER_IDS } from "../adapters/index.mjs";
import { readSettings, writeSettings, sanitizeSettingsForPublic } from "./store.mjs";
import { cliAuth } from "./cli-auth.mjs";
import { resetIntegrationCache } from "./integrations.mjs";
import { installationHelp, older, unavailableReason } from "./cli-install.mjs";

const runFile = promisify(execFile);
const onlyFields = (body, fields) => {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !fields.includes(key))) throw new Error("请求包含非法字段；仅接受登记的执行端与安装方式 ID");
};

export function createProviderInstaller({ auth = cliAuth, settingsReader = readSettings, settingsWriter = writeSettings,
  resetIntegrations = resetIntegrationCache, env = process.env, run = runFile, spawnProcess = spawn,
  timeoutMs = 15 * 60_000, latestTimeoutMs = 8000, latestCacheMs = 5 * 60_000 } = {}) {
  const tasks = new Map(), latestCache = new Map();
  const shell = env.SHELL || "/bin/sh";
  function invalidate(provider) { auth.clearCache(provider); resetIntegrations(); }
  async function inspect(provider) {
    invalidate(provider);
    return (await auth.inspect({ provider, force: true })).auth[provider];
  }
  async function checkEnable(provider) {
    if (!PROVIDER_IDS.includes(provider)) throw new Error("无效的执行端");
    const status = await inspect(provider), descriptor = getDescriptor(provider);
    return { ok: !unavailableReason(status), provider, status: status.status, auth: status,
      installationHelp: installationHelp(descriptor, status),
      authNotice: status.status === "unauthenticated" ? `${status.summary}。${descriptor.install.authText}` : "",
      ...(unavailableReason(status) ? { error: status.summary } : {}) };
  }
  async function enable(body) {
    onlyFields(body, ["provider", "enabled"]);
    const { provider, enabled } = body;
    if (!PROVIDER_IDS.includes(provider) || typeof enabled !== "boolean") throw new Error("需要有效的 provider 与布尔 enabled");
    const result = enabled ? await checkEnable(provider) : { ok: true, provider };
    if (result.ok) {
      const saved = settingsWriter({ providers: { [provider]: { enabled } } });
      result.settings = sanitizeSettingsForPublic(saved);
    } else result.settings = sanitizeSettingsForPublic(settingsReader());
    result.enabled = result.settings.providers[provider].enabled;
    if (!enabled) invalidate(provider);
    return result;
  }
  async function plan(body) {
    onlyFields(body, ["provider", "methodId", "action"]);
    const { provider, methodId, action } = body;
    const descriptor = PROVIDER_IDS.includes(provider) && getDescriptor(provider);
    const method = descriptor?.install?.commands.find((item) => item.id === methodId);
    if (!method || !["install", "update"].includes(action)) throw new Error("无效的登记安装方式或操作");
    const status = await inspect(provider);
    if (action === "update" && (method.source !== "npm" || !method.updateCommand || status.installSource !== "npm")) throw new Error("一键更新仅支持 npm 安装来源；请复制当前来源的手动命令");
    let nodeVersion = null;
    if (method.nodeMinVersion) {
      try {
        nodeVersion = String((await run(shell, ["-lc", "node -p process.versions.node"], { env, encoding: "utf8", timeout: 3000, maxBuffer: 4096 })).stdout || "").trim().match(/\d+\.\d+\.\d+/)?.[0] || null;
      } catch {}
      if (!nodeVersion || older(nodeVersion, method.nodeMinVersion) || (status.status === "version-unmet" && status.requirements?.some((item) => item.ok === false && item.label.startsWith("Node")))) {
        throw new Error(`Node 前置依赖不满足：需要 ≥${method.nodeMinVersion}，登录 shell 检测到 ${nodeVersion || "未找到 Node"}。请升级或切换 Node，重启 Clef 后重新检测。`);
      }
    }
    const tools = method.source === "npm" ? ["npm"] : method.source === "homebrew" ? ["brew"] : ["curl", method.command.endsWith("| bash") ? "bash" : "sh"];
    for (const tool of tools) {
      try { await run(shell, ["-lc", `command -v ${tool}`], { env, encoding: "utf8", timeout: 3000, maxBuffer: 4096 }); }
      catch { throw new Error(`安装前置依赖未满足：登录 shell 中未找到 ${tool}。请按官方说明安装并重启 Clef 后重新检测。`); }
    }
    return { provider, methodId, action, command: action === "update" ? method.updateCommand : method.command,
      source: method.source, label: method.label, network: method.network, scriptRisk: method.scriptRisk, shell,
      writeLocation: method.source === "npm" ? "当前 npm 全局安装目录" : method.source === "homebrew" ? "当前 Homebrew 安装目录" : "用户安装目录与可执行文件",
      prerequisites: { satisfied: true, tools, nodeMinVersion: method.nodeMinVersion || null, nodeVersion } };
  }
  function publicTask(task) {
    if (!task) return null;
    const { process: _process, stopTimer: _stopTimer, timeout: _timeout, ...data } = task;
    return data;
  }
  function stop(task, state) {
    if (!task || task.state !== "running") return false;
    task.state = state;
    task.error = state === "timed-out" ? "任务超过 15 分钟，已停止" : "任务已取消；已写入的安装文件可能保留";
    try { process.kill(-task.process.pid, "SIGTERM"); } catch {}
    task.stopTimer = setTimeout(() => { try { process.kill(-task.process.pid, "SIGKILL"); } catch {} }, 1000);
    task.stopTimer.unref();
    return true;
  }
  async function start(body) {
    onlyFields(body, ["provider", "methodId", "action", "enableAfter"]);
    if (body.enableAfter !== undefined && typeof body.enableAfter !== "boolean") throw new Error("enableAfter 必须为布尔值");
    if ([...tasks.values()].some((task) => task.provider === body.provider && !task.completedAtMs)) throw new Error("该执行端已有进行中的安装或更新任务");
    const { enableAfter, ...request } = body;
    const registered = await plan(request);
    // Recheck after asynchronous probing so concurrent starts cannot reserve the same provider.
    if ([...tasks.values()].some((task) => task.provider === body.provider && !task.completedAtMs)) throw new Error("该执行端已有进行中的安装或更新任务");
    const shouldEnable = enableAfter === true || settingsReader().providers[body.provider].enabled;
    const task = { id: randomUUID(), ...registered, state: "running", phase: "installing", startedAtMs: Date.now(), completedAtMs: null,
      exitCode: null, signal: null, log: "", error: "", enableAfter: shouldEnable };
    tasks.set(task.id, task);
    const secrets = [...new Set([...Object.entries(env).filter(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/i.test(key) && typeof value === "string" && value).map(([, value]) => value),
      ...settingsReader().customProviders.map((item) => item.apiKey).filter(Boolean)].flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)]))].sort((a, b) => b.length - a.length);
    const redact = (value) => secrets.reduce((text, secret) => text.replaceAll(secret, "[REDACTED]"), value);
    // Retain a trailing fragment per stream so secrets split across chunks never reach readers.
    const tailLength = Math.max(0, ...secrets.map((value) => value.length - 1));
    const streams = ["", ""];
    function append(index, chunk, flush = false) {
      streams[index] += chunk;
      if (flush) { task.log += redact(streams[index]); streams[index] = ""; return; }
      const cut = Math.max(0, streams[index].length - tailLength);
      let safeCut = cut;
      for (const secret of secrets) {
        const at = streams[index].lastIndexOf(secret, cut);
        if (at >= 0 && at < cut && at + secret.length > cut) safeCut = Math.min(safeCut, at);
      }
      task.log += redact(streams[index].slice(0, safeCut));
      streams[index] = streams[index].slice(safeCut);
    }
    const child = spawnProcess(shell, ["-lc", task.command], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    task.process = child;
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => append(0, chunk)); child.stderr.on("data", (chunk) => append(1, chunk));
    task.timeout = setTimeout(() => stop(task, "timed-out"), timeoutMs); task.timeout.unref();
    child.on("error", (error) => { task.error = redact(error.message); });
    child.on("close", async (code, signal) => {
      clearTimeout(task.timeout);
      // Keep the escalation timer: a shell can exit before a descendant that ignores SIGTERM.
      append(0, "", true); append(1, "", true);
      task.exitCode = code; task.signal = signal;
      if (task.state === "running") {
        task.state = "checking"; task.phase = "checking";
        if (code === 0) {
          try {
            const result = await checkEnable(task.provider);
            task.auth = result.auth; task.authNotice = result.authNotice;
            if (result.ok) {
              if (shouldEnable) settingsWriter({ providers: { [task.provider]: { enabled: true } } });
              task.state = "succeeded"; task.phase = "complete";
            } else { task.state = "failed"; task.error = result.installationHelp; }
          } catch (error) { task.state = "failed"; task.error = redact(error.message); }
        } else { task.state = "failed"; task.error ||= `命令执行失败，退出码 ${code ?? signal}`; invalidate(task.provider); }
      } else invalidate(task.provider);
      task.completedAtMs = Date.now(); latestCache.delete(task.provider);
    });
    return publicTask(task);
  }
  async function latest(provider) {
    if (!PROVIDER_IDS.includes(provider)) throw new Error("无效的执行端");
    const method = getDescriptor(provider).install.commands.find((item) => item.npmPackage);
    if (!method) return { provider, version: null, message: "最新版暂未确认", source: null };
    const cached = latestCache.get(provider);
    if (cached && Date.now() - cached.at < latestCacheMs) return cached.promise;
    const promise = (async () => {
      let version = null;
      try {
        const result = await run(shell, ["-lc", `npm view ${method.npmPackage} version`], { env, encoding: "utf8", timeout: latestTimeoutMs, maxBuffer: 4096 });
        const value = String(result.stdout || "").trim();
        if (/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(value)) version = value;
      } catch {}
      return { provider, methodId: method.id, source: "npm", package: method.npmPackage, version, checkedAtMs: Date.now(), message: version ? "" : "最新版暂未确认" };
    })();
    latestCache.set(provider, { at: Date.now(), promise });
    return promise;
  }
  return { enable, checkEnable, plan, start, latest,
    list: () => [...tasks.values()].map(publicTask),
    get: (id) => publicTask(tasks.get(id)),
    cancel(id) { const task = tasks.get(id); if (!task) throw new Error("安装任务不存在"); stop(task, "cancelled"); return publicTask(task); } };
}

export const providerInstaller = createProviderInstaller();
