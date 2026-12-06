/**
 * Core orchestration API shared by mcp/server.mjs and cli.mjs:
 *  - startWorkerSession (detached worker-exec.mjs + Codex lock check + serial lock + counter)
 *  - startBatch & launchNextBatchTasks (worktree isolation + queue)
 *  - interruptSession (PGID termination)
 *  - ensureMonitorRunning (on-demand single-instance HTTP monitor)
 */

import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, openSync, closeSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePermissionMode } from "./permissions.mjs";
import { readSettings } from "./store.mjs";
import { isUpdateLocked } from "./updater.mjs";
import { checkAgyVersion } from "../adapters/antigravity.mjs";
import { getAdapter, normalizeProvider } from "../adapters/index.mjs";
import { formatLockAdvice, inspectCodexLock, waitForCodexUnlock } from "./codex-lock.mjs";
import {
  atomicWriteJson,
  batchPath,
  counterKey,
  ensureDirs,
  findSessionByNativeId,
  formatSessionTitle,
  getSessionMeta,
  isPidAlive,
  livePath,
  logPath,
  readJsonSafe,
  readLiveState,
  readSessionsIndex,
  reserveTitleNumber,
  trackMasterAssociation,
  truncateText,
  upsertSessionMeta,
  withDirLock,
  WORKTREES_DIR,
  writeLiveState,
  appendEvent,
} from "./store.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const WORKER_EXEC_SCRIPT = join(__dirname, "worker-exec.mjs");
export const WAIT_SCRIPT = join(__dirname, "wait.mjs");
export const MONITOR_SCRIPT = join(__dirname, "..", "monitor", "server.mjs");
export const MONITOR_PORT = Number(process.env.AGENT_BRIDGE_PORT || 43917);
export const MONITOR_URL = `http://127.0.0.1:${MONITOR_PORT}`;

const WORKER_PREAMBLE_SHARED_RULES = [
  "2. 常规代码读写、构建与测试在工作目录内自主完成。",
  "3. 严禁自主执行不可逆高危操作（删除重要文件/目录、rm -rf、git reset --hard、git push --force、删库/清表、修改全局凭据）。",
  "4. 若任务确需上述高危操作，或遇到无法自行决定的分歧，请立即停止该步，并在回复末尾输出：",
  '<agent_bridge_question risk="normal|high">{"question":"具体问题","options":["选项1","选项2"],"impact":"影响说明"}</agent_bridge_question>',
  "   （一般技术细节填 normal；涉及删除重要文件、不可逆操作或业务方向分歧必须填 high。）",
];

const WORKER_PREAMBLE = [
  "[执行规范]",
  "1. 你当前以受控子执行器身份完成主会话委派的任务，直接输出结论与动作，不要试图调用其他外部 Agent。",
  ...WORKER_PREAMBLE_SHARED_RULES,
].join("\n");

function buildMasterPreamble({ sessionId, title, cwd, provider }) {
  return [
    "[执行规范]",
    `1. 你当前是用户在 Clef 桌面平台直接发起的主会话（Master，provider=${provider}，master_session_id=${sessionId}，master_cwd=${cwd}${title ? `，master_title=${title}` : ""}）。你可以直接完成任务，或在需要时通过 clef MCP 工具委派其他服务商子会话（请携带 master_session_id="${sessionId}" 与 master_cwd="${cwd}"，默认不要自调自身服务商，除非用户明确要求）。`,
    ...WORKER_PREAMBLE_SHARED_RULES,
  ].join("\n");
}

export function buildEffectivePrompt(prompt, { isNew, readOnly, role = "worker", sessionId = "", title = "", cwd = "", provider = "" }) {
  const parts = [];
  if (isNew) {
    parts.push(
      role === "master" && !readOnly
        ? buildMasterPreamble({ sessionId, title, cwd, provider })
        : WORKER_PREAMBLE
    );
  }
  if (readOnly) parts.push("[只读约束] 本轮为只读分析/审查模式，禁止修改或删除任何文件。");
  parts.push(String(prompt || ""));
  return parts.join("\n\n");
}

export async function ensureMonitorRunning() {
  if (!existsSync(MONITOR_SCRIPT)) return false;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 800);
    const res = await fetch(`${MONITOR_URL}/api/health`, { signal: ctrl.signal });
    clearTimeout(t);
    if (res.ok) return true;
  } catch {}

  try {
    ensureDirs();
    const outFd = openSync(logPath("_monitor"), "a");
    const child = spawn(process.execPath, [MONITOR_SCRIPT], {
      detached: true,
      stdio: ["ignore", outFd, outFd],
      env: { ...process.env, AGENT_BRIDGE_PORT: String(MONITOR_PORT) },
    });
    child.unref();
    try { closeSync(outFd); } catch {}
    return true;
  } catch {
    return false;
  }
}

export function buildWaitCommand({ sessionId, batchId, sinceMs }) {
  if (batchId) {
    return `"${process.execPath}" "${WAIT_SCRIPT}" --batch ${batchId}`;
  }
  return `"${process.execPath}" "${WAIT_SCRIPT}" --since ${sinceMs || Date.now()} ${sessionId}`;
}

function isGitRepo(cwd) {
  try {
    execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

function makeWorktree(cwd, provider, label, batchId) {
  const git = (...g) => execFileSync("git", ["-C", cwd, ...g], { encoding: "utf8", timeout: 15000 }).trim();
  const top = git("rev-parse", "--show-toplevel");
  const base = git("rev-parse", "HEAD");
  const branch = `agent/${provider}-${label}-${batchId}`;
  const worktree = join(WORKTREES_DIR, `${basename(top)}-${provider}-${label}-${batchId}`);
  mkdirSync(WORKTREES_DIR, { recursive: true });
  git("worktree", "add", "-b", branch, worktree, base);
  return { cwd: join(worktree, relative(top, cwd)), worktree, branch, base };
}

export function spawnDetachedWorker(job) {
  ensureDirs();
  const jobFile = join(tmpdir(), `agent-bridge-job-${job.sessionId}-${Date.now()}.json`);
  writeFileSync(jobFile, JSON.stringify(job), { encoding: "utf8", mode: 0o600, flag: "wx" });
  const fd = openSync(logPath(job.sessionId), "a");
  const child = spawn(process.execPath, [WORKER_EXEC_SCRIPT, jobFile], {
    detached: true,
    stdio: ["ignore", fd, fd],
    env: process.env,
  });
  child.unref();
  try { closeSync(fd); } catch {}
  return child.pid;
}

/** The only place that resolves CLI/profile defaults. Empty strings are explicit. */
export function resolveSessionOptions(input, { settings = readSettings(), existing = null, live = null } = {}) {
  const customProviderId = input.customProviderId !== undefined ? input.customProviderId : existing?.customProviderId ?? "";
  if (typeof customProviderId !== "string") throw new Error("customProviderId 必须是已保存的服务商 ID 或空字符串");
  const custom = customProviderId ? settings.customProviders.find((p) => p.id === customProviderId) : null;
  if (customProviderId && !custom) throw new Error("找不到已保存的 customProviderId");
  const customDriver = custom ? (custom.protocol === "openai" ? "codex" : "claude") : "";
  const provider = normalizeProvider(input.provider || customDriver || existing?.provider || settings.defaultProvider);
  if (!provider || (customDriver && provider !== customDriver)) throw new Error("无效的执行端或自定义服务商协议不匹配");
  if (existing?.provider && provider !== existing.provider) throw new Error("续接或分叉不能切换 CLI 执行端，请新建会话");
  const taskMode = input.taskMode !== undefined ? input.taskMode : existing?.taskMode ?? "build";
  if (!["plan", "build"].includes(taskMode)) throw new Error("taskMode 必须是 plan 或 build");
  const profile = custom ? { ...settings.providers[provider], ...custom } : settings.providers[provider];
  const sameProfile = existing && provider === existing.provider && customProviderId === (existing.customProviderId || "");
  const samePreset = sameProfile && taskMode === (existing.taskMode || "build");
  const previousPermission = existing?.permissionMode || live?.permissionMode ||
    (existing?.readOnly || ["read-only", "plan"].includes(existing?.sandbox || live?.sandbox) ? "read-only" : "");
  const permissionMode = resolvePermissionMode(input, previousPermission || profile.permissionMode);
  const pick = (field) => {
    const configured = field === "model" ? "requestedModel" : "requestedEffort";
    if (input[field] !== undefined) return input[field];
    if (samePreset && existing[configured] !== undefined) return existing[configured];
    if (samePreset && existing[field] !== undefined) return existing[field] ?? "";
    if (samePreset && live?.[field] !== undefined) return live[field] ?? "";
    return profile[taskMode]?.[field] ?? "";
  };
  const model = pick("model"), effort = pick("effort");
  if (typeof model !== "string" || (model && !/^[A-Za-z0-9._:/-]{1,160}$/.test(model))) throw new Error("模型名称格式无效");
  if (typeof effort !== "string" || (effort && !/^[a-z]{1,16}$/.test(effort))) throw new Error("思考强度格式无效");
  if (custom?.protocol === "openai" && !model) throw new Error("OpenAI Responses 自定义服务商必须明确指定模型");
  const readOnly = permissionMode === "read-only";
  const previousRole = existing?.sessionRole || live?.sessionRole || "worker";
  const requestedRole = input.role ?? (existing ? previousRole : "worker");
  return { provider, customProviderId, taskMode, permissionMode, readOnly, model, effort,
    role: !readOnly && requestedRole === "master" && profile.allowMasterOrchestration !== false ? "master" : "worker",
    defaultCwd: profile.defaultCwd || "" };
}

/**
 * Start a new worker session or continue/fork an existing one.
 * Always spawns a detached `worker-exec.mjs` so tasks survive MCP restarts.
 */
export async function startWorkerSession({
  provider: rawProvider = "",
  sessionId: inputSessionId = "",
  prompt,
  cwd = "",
  title = "",
  project = "",
  readOnly = undefined,
  sandbox = "",
  permissionMode,
  taskMode,
  customProviderId,
  model,
  effort,
  allowMcp = [],
  role = undefined,
  fork = false,
  waitLockSec = 0,
  masterCaller = process.env.AGENT_BRIDGE_CALLER || "cli",
  masterSessionId = "",
  masterTitle = "",
  masterCwd = "",
  batchId = "",
  taskIndex = -1,
  reservedNumber = 0,
  waitForCompletion = false,
  syncTimeoutSec = 1800,
}) {
  if (isUpdateLocked()) {
    return { ok: false, error: "Clef 正在执行版本更新，请等待更新重启完成后再发起会话。" };
  }
  ensureDirs();
  if (!prompt || !String(prompt).trim()) {
    return { ok: false, error: "缺少 prompt 参数。" };
  }

  // Resolve existing session if continuing/forking
  const existing = inputSessionId
    ? getSessionMeta(inputSessionId) || findSessionByNativeId(inputSessionId)
    : null;

  const existingLive = existing ? readLiveState(existing.sessionId) : null;
  let resolved;
  try {
    resolved = resolveSessionOptions({ provider: rawProvider, customProviderId, taskMode, permissionMode, readOnly, sandbox, model, effort, role }, { existing, live: existingLive });
  } catch (error) { return { ok: false, error: error.message }; }
  const { provider, role: effectiveRole, permissionMode: effectivePermission, customProviderId: effectiveCustomProviderId,
    taskMode: effectiveTaskMode, readOnly: effectiveReadOnly, model: effectiveModel, effort: effectiveEffort } = resolved;
  if (!provider) {
    return { ok: false, error: `无效的 provider（支持 codex / antigravity / claude）：${rawProvider}` };
  }
  if (!getAdapter(provider)) {
    return { ok: false, error: `找不到适配器：${provider}` };
  }

  if (provider === "antigravity") {
    const ver = checkAgyVersion();
    if (!ver.ok) return { ok: false, error: ver.error };
  }

  const isResume = Boolean(inputSessionId && !fork);
  const isFork = Boolean(inputSessionId && fork);

  if (isFork && provider !== "codex") {
    return { ok: false, error: `仅 codex 支持 fork，${provider} 请直接续接或新开会话。` };
  }

  // Enforce single-active-turn serial lock per sessionId (checked atomically below as well)
  const isTurnActive = (live, meta) => {
    const now = Date.now();
    if (live && (live.status === "running" || live.status === "starting")) {
      if (live.pid ? isPidAlive(live.pid) : now - (live.updatedAtMs || live.turnStartedAtMs || 0) < 30_000) {
        return { active: true, pid: live.pid || null, status: live.status };
      }
      // Worker PID was recorded and is no longer alive -> do not deadlock for 30s
      if (live.pid && !isPidAlive(live.pid)) return { active: false };
    }
    if (
      meta &&
      meta.status === "starting" &&
      now - (meta.updatedAtMs || meta.turnStartedAtMs || 0) < 30_000 &&
      (!live || live.turnId !== meta.activeTurnId)
    ) {
      return { active: true, pid: null, status: "starting" };
    }
    return { active: false };
  };
  if (isResume && existing) {
    const active = isTurnActive(readLiveState(existing.sessionId), getSessionMeta(existing.sessionId));
    if (active.active) {
      return {
        ok: false,
        error: `会话 ${existing.sessionId} 当前正在${active.status === "starting" ? "启动预检中" : "运行中"}${active.pid ? `（pid=${active.pid}）` : ""}，请等待当前轮次结束或先中断后再续接。`,
      };
    }
  }

  // Codex native writer lock inspection (desktop / terminal / exec)
  const targetNativeId = existing?.nativeSessionId || (inputSessionId && !existing ? inputSessionId : "");
  if (provider === "codex" && isResume && targetNativeId) {
    const lockInfo =
      waitLockSec > 0
        ? await waitForCodexUnlock(targetNativeId, Number(waitLockSec))
        : inspectCodexLock(targetNativeId);
    if (lockInfo.locked) {
      return {
        ok: false,
        locked: true,
        lockInfo,
        error: formatLockAdvice(targetNativeId, lockInfo),
      };
    }
  }

  const workDir = cwd || existing?.cwd || masterCwd || resolved.defaultCwd || process.cwd();
  const isNewSession = !isResume;
  const sessionId = isResume && existing ? existing.sessionId : randomUUID();
  const turnId = `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  const effectiveSandbox = effectiveReadOnly ? "read-only" : effectivePermission === "turbo" ? "danger-full-access" : "workspace-write";
  const effectiveAllowMcp = Array.isArray(allowMcp) && allowMcp.length ? allowMcp : existing?.allowMcp || [];

  const effectiveMasterCaller =
    effectiveRole === "master" && isNewSession ? provider : (isResume && existing?.masterCaller) || masterCaller;
  const effectiveMasterSessionId =
    effectiveRole === "master" && isNewSession
      ? sessionId
      : masterSessionId || existing?.masterSessionId || "";

  let finalTitle = title || (isResume && existing?.title) || "";
  if (!finalTitle && isNewSession) {
    const key = counterKey(effectiveMasterSessionId, masterTitle, effectiveMasterCaller);
    const n = reservedNumber > 0 ? reservedNumber : reserveTitleNumber(key);
    finalTitle = formatSessionTitle({
      caller: effectiveMasterCaller,
      cwd: masterCwd || workDir,
      masterTitle,
      prompt,
      n,
      project,
    });
  }
  const effectiveMasterTitle =
    effectiveRole === "master" && isNewSession
      ? masterTitle || finalTitle
      : masterTitle || existing?.masterTitle || "";

  const startedAtMs = Date.now();
  const effectivePrompt = buildEffectivePrompt(prompt, {
    isNew: isNewSession,
    readOnly: effectiveReadOnly,
    role: effectiveRole,
    sessionId,
    title: finalTitle,
    cwd: workDir,
    provider,
  });

  await ensureMonitorRunning();

  let pid;
  let busyError = null;
  withDirLock(livePath(sessionId), () => {
    if (isResume) {
      const active = isTurnActive(readLiveState(sessionId), getSessionMeta(sessionId));
      if (active.active) {
        busyError = `会话 ${sessionId} 当前正在${active.status === "starting" ? "启动预检中" : "运行中"}${active.pid ? `（pid=${active.pid}）` : ""}，请等待当前轮次结束或先中断后再续接。`;
        return;
      }
    }

    upsertSessionMeta(sessionId, {
      provider,
      sessionRole: effectiveRole,
      nativeSessionId: isResume ? targetNativeId || null : null,
      forkedFromId: isFork ? targetNativeId || existing?.sessionId || null : existing?.forkedFromId || null,
      title: finalTitle,
      cwd: workDir,
      readOnly: effectiveReadOnly,
      permissionMode: effectivePermission,
      taskMode: effectiveTaskMode,
      customProviderId: effectiveCustomProviderId,
      sandbox: effectiveSandbox,
      model: effectiveModel,
      effort: effectiveEffort,
      requestedModel: effectiveModel,
      requestedEffort: effectiveEffort,
      allowMcp: effectiveAllowMcp,
      masterCaller: effectiveMasterCaller,
      masterSessionId: effectiveMasterSessionId,
      masterTitle: effectiveMasterTitle,
      status: "starting",
      activeTurnId: turnId,
      turnStartedAtMs: startedAtMs,
      batchId: batchId || existing?.batchId || null,
    });

    const startingLive = {
      sessionId,
      provider,
      sessionRole: effectiveRole,
      permissionMode: effectivePermission,
      taskMode: effectiveTaskMode,
      customProviderId: effectiveCustomProviderId,
      nativeSessionId: isResume ? targetNativeId || null : null,
      title: finalTitle,
      cwd: workDir,
      masterCaller: effectiveMasterCaller,
      masterSessionId: effectiveMasterSessionId,
      masterTitle: effectiveMasterTitle,
      turnId,
      status: "starting",
      pid: null,
      pgid: null,
      turnStartedAtMs: startedAtMs,
      model: effectiveModel || null,
      effort: effectiveEffort || null,
      sandbox: effectiveSandbox,
      currentStep: { kind: "thinking", label: "启动预检中", startedAtMs, lastActionLabel: "" },
      deniedActions: [],
      error: null,
      batchId: batchId || null,
    };
    writeLiveState(sessionId, startingLive);

    try {
      pid = spawnDetachedWorker({
        sessionId,
        turnId,
        provider,
        role: effectiveRole,
        mode: isFork ? "fork" : isResume ? "resume" : "new",
        nativeSessionId: targetNativeId,
        prompt,
        effectivePrompt,
        cwd: workDir,
        title: finalTitle,
        readOnly: effectiveReadOnly,
        permissionMode: effectivePermission,
        taskMode: effectiveTaskMode,
        customProviderId: effectiveCustomProviderId,
        sandbox: effectiveSandbox,
        model: effectiveModel,
        effort: effectiveEffort,
        allowMcp: effectiveAllowMcp,
        masterCaller: effectiveMasterCaller,
        masterSessionId: effectiveMasterSessionId,
        masterTitle: effectiveMasterTitle,
        batchId,
        taskIndex,
      });
      writeLiveState(sessionId, { ...startingLive, pid, pgid: pid });
    } catch (err) {
      const errMsg = String(err?.message || "启动子执行器失败");
      writeLiveState(sessionId, { ...startingLive, status: "failed", error: errMsg, completedAtMs: Date.now() });
      upsertSessionMeta(sessionId, { status: "failed", error: errMsg });
      throw err;
    }
  });
  if (busyError) return { ok: false, error: busyError };

  if (effectiveMasterSessionId) {
    trackMasterAssociation(effectiveMasterSessionId, { sessionId, cwd: workDir, masterTitle: effectiveMasterTitle });
  }

  const waitCommand = buildWaitCommand({ sessionId, sinceMs: startedAtMs });
  const monitorUrl = effectiveMasterSessionId
    ? `${MONITOR_URL}/?masterSessionId=${encodeURIComponent(effectiveMasterSessionId)}&sessionId=${encodeURIComponent(sessionId)}`
    : `${MONITOR_URL}/?sessionId=${encodeURIComponent(sessionId)}`;

  if (!waitForCompletion) {
    return {
      ok: true,
      sessionId,
      turnId,
      provider,
      title: finalTitle,
      pid,
      cwd: workDir,
      startedAtMs,
      waitCommand,
      monitorUrl,
    };
  }

  // Synchronous wait mode (for short tasks or Codex/Antigravity master without background wake)
  const deadline = Date.now() + syncTimeoutSec * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1200));
    const live = readLiveState(sessionId);
    if (!live || live.turnId !== turnId) continue;
    if (live.status !== "running" && live.status !== "starting") {
      return {
        ok: live.status === "completed" || live.status === "waiting_input",
        sessionId,
        nativeSessionId: live.nativeSessionId || null,
        provider,
        title: finalTitle,
        status: live.status,
        durationMs: live.durationMs || Date.now() - startedAtMs,
        finalMessage: live.finalMessage || "",
        questionInfo: live.questionInfo || null,
        deniedActions: live.deniedActions || [],
        error: live.error || null,
        monitorUrl,
      };
    }
    if (!isPidAlive(live.pid) && Date.now() - startedAtMs > 5000) {
      return {
        ok: false,
        sessionId,
        provider,
        title: finalTitle,
        status: "failed",
        error: `Worker 进程（pid=${live.pid}）异常退出，请查看日志：${logPath(sessionId)}`,
        monitorUrl,
      };
    }
  }

  return {
    ok: false,
    sessionId,
    provider,
    title: finalTitle,
    status: "running",
    error: `等待超过 ${syncTimeoutSec}s，任务仍在后台运行。可查看监听页或用 agent_view 查看进度。`,
    waitCommand,
    monitorUrl,
  };
}

/**
 * Start a parallel batch of independent tasks (each writable task in a git repo
 * automatically gets its own git worktree & branch; queued up to maxParallel).
 */
export async function startBatch({
  tasks = [],
  provider: defaultProvider = "codex",
  cwd: defaultCwd = "",
  sandbox: defaultSandbox = "",
  readOnly: defaultReadOnly,
  permissionMode,
  taskMode = "build",
  customProviderId,
  model,
  effort,
  maxParallel = 3,
  masterCaller = process.env.AGENT_BRIDGE_CALLER || "cli",
  masterSessionId = "",
  masterTitle = "",
  masterCwd = "",
  project = "",
}) {
  ensureDirs();
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.some((t) => !t || !t.prompt)) {
    return { ok: false, error: "agent_batch 需要非空 tasks 数组，每项至少包含 prompt。" };
  }

  const batchId = `b${Date.now().toString(36)}`;
  const limit = Math.min(Math.max(Number(maxParallel) || 3, 1), 6);
  const cKey = counterKey(masterSessionId, masterTitle, masterCaller);

  const batch = {
    id: batchId,
    createdAtMs: Date.now(),
    maxParallel: limit,
    masterCaller,
    masterSessionId,
    masterTitle,
    masterCwd: masterCwd || defaultCwd || process.cwd(),
    project,
    tasks: [],
  };

  tasks.forEach((t, i) => {
    const options = resolveSessionOptions({ provider: t.provider || defaultProvider,
      readOnly: t.readOnly ?? defaultReadOnly, permissionMode: t.permissionMode ?? permissionMode,
      sandbox: t.sandbox || defaultSandbox, taskMode: t.taskMode ?? taskMode,
      customProviderId: t.customProviderId ?? customProviderId, model: t.model ?? model, effort: t.effort ?? effort });
    const prov = options.provider;
    const label =
      String(t.label || `task${i + 1}`)
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 30) || `task${i + 1}`;
    const taskCwd = t.cwd || defaultCwd || masterCwd || process.cwd();
    const taskReadOnly = options.readOnly;
    const taskSandbox = t.sandbox || defaultSandbox || (taskReadOnly ? "read-only" : "");
    const iso = t.isolation || "auto";

    const entry = {
      index: i,
      label,
      provider: prov,
      prompt: t.prompt,
      cwd: taskCwd,
      readOnly: taskReadOnly,
      sandbox: taskSandbox,
      model: options.model,
      effort: options.effort,
      permissionMode: options.permissionMode,
      taskMode: options.taskMode,
      customProviderId: options.customProviderId,
      isolation: iso,
      state: "queued",
      sessionId: null,
      nativeSessionId: null,
      reservedNumber: 0,
      worktree: null,
      branch: null,
      base: null,
      error: null,
    };

    try {
      if (iso === "worktree" || (iso === "auto" && !taskReadOnly && isGitRepo(taskCwd))) {
        Object.assign(entry, makeWorktree(taskCwd, prov, label, batchId));
      }
    } catch (e) {
      entry.state = "failed";
      entry.error = `git worktree 创建失败：${String(e.message || e).split("\n")[0]}`;
    }

    if (entry.state !== "failed") {
      entry.reservedNumber = reserveTitleNumber(cKey);
    }
    batch.tasks.push(entry);
  });

  const bp = batchPath(batchId);
  atomicWriteJson(bp, batch);

  if (masterSessionId) {
    trackMasterAssociation(masterSessionId, { batchId, cwd: batch.masterCwd, masterTitle });
  }

  await ensureMonitorRunning();
  await launchNextBatchTasks(batchId);

  const fresh = readJsonSafe(bp, batch);
  const waitCommand = buildWaitCommand({ batchId });
  const monitorUrl = masterSessionId
    ? `${MONITOR_URL}/?masterSessionId=${encodeURIComponent(masterSessionId)}`
    : MONITOR_URL;

  return { ok: true, batch: fresh, waitCommand, monitorUrl };
}

/**
 * Atomically claim queued tasks up to `maxParallel` and spawn detached workers.
 * Safe to invoke from both runner.mjs and detached worker-exec.mjs on completion.
 */
export async function launchNextBatchTasks(batchId) {
  if (isUpdateLocked()) return [];
  const bp = batchPath(batchId);
  const toLaunch = [];

  withDirLock(bp, () => {
    const b = readJsonSafe(bp, null);
    if (!b || !Array.isArray(b.tasks)) return;

    const nowMs = Date.now();
    // Reconcile crashed workers or tasks stuck in `starting` without a sessionId
    for (const t of b.tasks) {
      if ((t.state === "running" || t.state === "starting") && t.sessionId) {
        const live = readLiveState(t.sessionId);
        if (live && live.status !== "running" && live.status !== "starting") {
          t.state = live.status === "completed" ? "done" : live.status;
        }
      } else if (t.state === "starting" && !t.sessionId && t.startedAtMs && nowMs - t.startedAtMs > 60_000) {
        t.state = "failed";
        t.error = t.error || "批次任务启动超时（未成功分配子会话）";
      }
    }

    let active = b.tasks.filter((t) => t.state === "running" || t.state === "starting").length;
    for (const t of b.tasks) {
      if (active >= b.maxParallel) break;
      if (t.state !== "queued") continue;
      t.state = "starting";
      t.startedAtMs = nowMs;
      active += 1;
      toLaunch.push({ batch: b, task: { ...t } });
    }
    atomicWriteJson(bp, b);
  });

  if (!toLaunch.length) return [];

  return Promise.allSettled(
    toLaunch.map(async ({ batch: b, task: t }) => {
      const res = await startWorkerSession({
        provider: t.provider,
        prompt: t.prompt,
        cwd: t.cwd,
        project: b.project,
        readOnly: t.readOnly,
        sandbox: t.sandbox,
        permissionMode: t.permissionMode,
        taskMode: t.taskMode,
        customProviderId: t.customProviderId,
        model: t.model,
        effort: t.effort,
        masterCaller: b.masterCaller,
        masterSessionId: b.masterSessionId,
        masterTitle: b.masterTitle ? `${b.masterTitle} [${t.label}]` : t.label,
        masterCwd: b.masterCwd,
        batchId: b.id,
        taskIndex: t.index,
        reservedNumber: t.reservedNumber,
        waitForCompletion: false,
      });
      if (!res.ok) {
        withDirLock(bp, () => {
          const cur = readJsonSafe(bp, null);
          if (cur?.tasks?.[t.index]) {
            cur.tasks[t.index].state = "failed";
            cur.tasks[t.index].error = res.error;
            atomicWriteJson(bp, cur);
          }
        });
        await launchNextBatchTasks(batchId);
      }
      return res;
    })
  );
}

export function interruptSession(sessionId) {
  const meta = getSessionMeta(sessionId) || findSessionByNativeId(sessionId);
  const sid = meta?.sessionId || sessionId;
  const live = readLiveState(sid);
  if (!live || !live.pid) {
    return { ok: false, error: `未找到正在运行的会话：${sessionId}` };
  }
  const pgid = live.pgid || live.pid;
  let killed = false;
  if (isPidAlive(live.pid)) {
    try {
      process.kill(-pgid, "SIGTERM");
      killed = true;
    } catch {
      try {
        process.kill(live.pid, "SIGTERM");
        killed = true;
      } catch {}
    }
  }
  writeLiveState(sid, { ...live, status: "interrupted", completedAtMs: Date.now() });
  upsertSessionMeta(sid, { status: "interrupted" });
  appendEvent(sid, { type: "turn_complete", turnId: live.turnId, status: "interrupted", finalMessage: "" });
  return { ok: true, sessionId: sid, killed, pid: live.pid };
}

export function listSessions({ provider = "", masterCaller = "", masterSessionId = "", status = "", limit = 25 } = {}) {
  const idx = readSessionsIndex();
  let list = Object.values(idx.sessions || {}).map((s) => {
    const live = readLiveState(s.sessionId);
    let st = live?.status || s.status || "completed";
    if ((st === "running" || st === "starting") && live?.pid && !isPidAlive(live.pid)) {
      st = "failed";
    }
    return {
      ...s,
      status: st,
      currentStep: live?.currentStep || null,
      turnStartedAtMs: live?.turnStartedAtMs || s.turnStartedAtMs || null,
      questionInfo: live?.questionInfo || s.questionInfo || null,
    };
  });

  if (provider) {
    const norm = normalizeProvider(provider);
    list = list.filter((s) => s.provider === norm);
  }
  if (masterCaller) list = list.filter((s) => s.masterCaller === masterCaller);
  if (masterSessionId) list = list.filter((s) => s.masterSessionId === masterSessionId);
  if (status) list = list.filter((s) => s.status === status);

  list.sort((a, b) => {
    const ar = a.status === "running" || a.status === "waiting_input" ? 1 : 0;
    const br = b.status === "running" || b.status === "waiting_input" ? 1 : 0;
    if (ar !== br) return br - ar;
    return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
  });

  return list.slice(0, Math.min(Math.max(Number(limit) || 25, 1), 100));
}
