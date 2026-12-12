#!/usr/bin/env node
import { collectTurnImages } from "../core/session-content.mjs";
import { appendEvent } from "../core/store.mjs";
import { resumePendingDeletes } from "../core/session-management.mjs";
import { defaultEditor, detectEditors, EDITOR_IDS, openInEditor } from "../core/editors.mjs";
import { redactCredentialText } from "../core/session-interactions.mjs";
import { exportDirectory, revealExport } from "./export-files.mjs";
import { exportDiagnostics } from "./diagnostics.mjs";
import { exportSession } from "./session-export.mjs";
import { createSessionSearch } from "./session-search.mjs";
import { allowsPhoneCommand, createMobileServer } from "./mobile-server.mjs";
import { attachmentImage, uploadAttachment } from "../core/attachments.mjs";
import { closeSessionTerminals, connectTerminalPanel, terminalPanelCommand } from "../core/terminal-panel.mjs";
import { turnGitCommand } from "../core/turn-git.mjs";
/**
 * Unified 0-token Live Monitor HTTP server for Clef.
 *
 * Endpoints:
 *   GET  /                     index.html
 *   GET  /styles.css, /app.js  static assets
 *   GET  /api/health           liveness check
 *   GET  /api/status           lightweight { running, waitingHigh, total } for clef-watch mod
 *   GET  /api/sessions         lightweight summary list (no `turns` payload) + ETag
 *   GET  /api/session          single-session full detail (lossless Codex rollout + incremental events) + ETag
 *   POST /api/interrupt        interrupt a running worker by sessionId
 */

import { execGit, gitExecutable, resetGitCache } from "../core/git.mjs";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  DatabaseSync = null;
}

const LEGACY_RUNS_FILE = join(homedir(), ".cache", "codex-bridge", "claude-runs.jsonl");
const LEGACY_CODEX_DB = join(homedir(), ".codex", "state_5.sqlite");
let legacyCache = { mtimeMs: 0, size: 0, dbMtimeMs: 0, items: [] };
import { BRIDGE_CODEX_HOME } from "../adapters/codex.mjs";
import { PROVIDER_CATALOG, PROVIDER_IDS, getDescriptor, driversForProtocol, visibleProviderIds } from "../adapters/index.mjs";
import { recoverDirectSession } from "../core/direct-api.mjs";
import { ensureHostSupervisor, forgetSessionHost, hostControl, hosts, persistentTransport, prepareTerminalTakeover, shutdownSessionHost } from "../core/session-runtime.mjs";
import { nativeCapabilities } from "../core/session-protocols.mjs";
import { featurePreview, sessionCheckpoint } from "../core/session-features.mjs";
import { projectFiles } from "./project-files.mjs";
import { checkpointAvailability } from "../core/checkpoints.mjs";
import { quoteShell } from "../core/shell.mjs";
import { testProviderConnection } from "../core/provider-test.mjs";
import { subscriptionProviders } from "../core/native-profile.mjs";
import { findExecTurn } from "../core/codex-turns.mjs";
import { modelCatalog, createModelCatalog } from "../core/models.mjs";
import { checkClaudeProxyGuard, validateProxyGuard } from "../core/proxy-guard.mjs";
import { resolvePermissionMode, PERMISSION_LABELS } from "../core/permissions.mjs";
import { normalizeModelProfiles, normalizeProviderModels, validateModelProfiles } from "../core/model-profiles.mjs";
import { reconcileCommandDeliveries, resolveSessionOptions } from "../core/runner.mjs";
import { resolveProviderSelection } from "../core/provider-selection.mjs";
import { CUSTOM_PROTOCOLS, normalizeCustomProtocol, APP_ROOT, DATA_ROOT, STATE_DIR, sanitizeSettingsForPublic, validateProviderBaseUrl, CUSTOM_PROVIDER_ID_RE } from "../core/store.mjs";
import { validateProviderNetwork } from "../core/provider-network.mjs";
import { activeDescendants, resolveWaitingSession, supersedeWaitingSessions, cleanupBatchWorktree, cleanupSessionWorktree, mergeSessionWorktree, promoteQueuedToWorktree } from "../core/runner.mjs";
import { readDispatchTree, addDispatchBudget, dispatchRootId, isDispatchMaster } from "../core/dispatch-tree.mjs";
import { masterCallerLabel } from "../core/master-identity.mjs";
import { changeRun, listRuns } from "../core/runs.mjs";
import { canQueueSession, readSessionCommands, readQueuedMessages } from "../core/store.mjs";
import { quotaReader } from "../core/quota.mjs";
import { nativeSessions } from "../core/native-sessions.mjs";
import { getIntegrations, toggleIntegration, resetIntegrationCache, syncAgentSkill } from "../core/integrations.mjs";
import { cliAuth } from "../core/cli-auth.mjs";
import { INSTALL_ACTIVATION } from "../core/cli-install.mjs";
import { loginShellEnv } from "../core/shell.mjs";
import { providerInstaller } from "../core/provider-install.mjs";
import { monitorIdentity } from "../core/monitor-runtime.mjs";
import { logStartupTiming } from "../core/startup-timing.mjs";
import { updater } from "../core/updater.mjs";
import { normalizeUsage } from "../core/usage.mjs";
import {
  BATCHES_DIR,
  batchPath,
  deleteBridgeSession,
  eventsPath,
  findSessionByNativeId,
  getSessionMeta,
  hideLegacySession,
  isWorkerAlive,
  hasPendingWorktree,
  isWorkerSession,
  logPath,
  parseBridgeEventsIncremental,
  projectInfo,
  sessionProject,
  readHiddenLegacySet,
  readJsonSafe,
  readLiveState,
  readMasterAssociation,
  readSessionsIndex,
  readSettings,
  truncateText,
  writeSettings,
} from "../core/store.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
net.setDefaultAutoSelectFamilyAttemptTimeout(1000);
void loginShellEnv().then(() => { resetIntegrationCache(); }).catch(() => {});
const PORT = Number(process.env.AGENT_BRIDGE_PORT || 43917);
const HOST = "127.0.0.1";
const MONITOR_IDENTITY = monitorIdentity();
const startupRequests = process.env.CLEF_STARTUP_TIMING === "1" ? new Set() : null;
const BRIDGE_TOKEN = randomBytes(24).toString("hex");
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);

const PROVIDER_LABEL = Object.fromEntries(PROVIDER_IDS.map((id) => [id, getDescriptor(id).label]));

function takeoverFor(provider, nativeId, cwd, legacy = false) {
  return nativeId ? getDescriptor(provider)?.takeoverCommand?.(nativeId, cwd, legacy) || "" : "";
}

function queryLegacyCodexDb(ids) {
  if (!ids.length || !existsSync(LEGACY_CODEX_DB)) return new Map();
  const placeholders = ids.map(() => "?").join(",");
  const sql = `SELECT id, name, title, cwd, model, reasoning_effort, created_at, updated_at, archived, tokens_used
               FROM threads WHERE id IN (${placeholders}) AND archived = 0`;
  let rows = [];
  if (DatabaseSync) {
    let db;
    try {
      db = new DatabaseSync(LEGACY_CODEX_DB, { readOnly: true });
      rows = db.prepare(sql).all(...ids);
    } catch {
    } finally {
      try { db?.close(); } catch {}
    }
  } else {
    try {
      let bound = sql;
      for (const id of ids) bound = bound.replace("?", `'${String(id).replaceAll("'", "''")}'`);
      const out = execFileSync("/usr/bin/sqlite3", ["-readonly", "-json", LEGACY_CODEX_DB, bound], {
        encoding: "utf8",
        timeout: 3000,
      }).trim();
      rows = out ? JSON.parse(out) : [];
    } catch {}
  }
  const map = new Map();
  for (const r of rows) map.set(r.id, r);
  return map;
}

/**
 * Read-only historical sessions spawned by the legacy Claude codex-bridge
 * (~/.cache/codex-bridge/claude-runs.jsonl), cached by file mtime/size.
 */
function loadLegacyCodexMetas() {
  if (!existsSync(LEGACY_RUNS_FILE)) return [];
  let stRuns, stDb;
  try {
    stRuns = statSync(LEGACY_RUNS_FILE);
    stDb = existsSync(LEGACY_CODEX_DB) ? statSync(LEGACY_CODEX_DB) : { mtimeMs: 0 };
  } catch {
    return [];
  }
  if (legacyCache.mtimeMs === stRuns.mtimeMs && legacyCache.size === stRuns.size && legacyCache.dbMtimeMs === stDb.mtimeMs) {
    const hidden = readHiddenLegacySet();
    return legacyCache.items.filter((x) => !hidden.has(x.sessionId));
  }

  const byId = new Map();
  try {
    for (const line of readFileSync(LEGACY_RUNS_FILE, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (!o?.id) continue;
        const prev = byId.get(o.id) || { id: o.id, at: 0, claudeSessionId: "", claudeTitle: "" };
        byId.set(o.id, {
          id: o.id,
          at: Math.max(prev.at, Number(o.at) || 0),
          claudeSessionId: o.claudeSessionId || prev.claudeSessionId,
          claudeTitle: o.claudeTitle || prev.claudeTitle,
        });
      } catch {}
    }
  } catch {}

  const ids = [...byId.keys()];
  const dbRows = queryLegacyCodexDb(ids);
  const items = [];
  for (const [id, rec] of byId.entries()) {
    const row = dbRows.get(id);
    if (!row) continue; // skip archived or deleted legacy sessions
    const cleanFallbackTitle = truncateText(String(row.title || "").replace(/\s+/g, " ").trim(), 68);
    items.push({
      sessionId: id,
      nativeSessionId: id,
      provider: "codex",
      masterCaller: "claude",
      masterSessionId: rec.claudeSessionId || "",
      masterTitle: rec.claudeTitle || "",
      title: row.name || cleanFallbackTitle || `Codex ${id.slice(0, 8)}`,
      cwd: row.cwd || "",
      model: row.model || null,
      effort: row.reasoning_effort || null,
      sandbox: "workspace-write",
      status: "completed",
      legacy: true,
      tokens_used: row.tokens_used,
      createdAtMs: row.created_at ? row.created_at * 1000 : rec.at,
      updatedAtMs: Math.max(row.updated_at ? row.updated_at * 1000 : 0, rec.at),
    });
  }

  legacyCache = { mtimeMs: stRuns.mtimeMs, size: stRuns.size, dbMtimeMs: stDb.mtimeMs, items };
  const hidden = readHiddenLegacySet();
  return items.filter((x) => !hidden.has(x.sessionId));
}

function computeSmartRunningStep(live, turns, now) {
  const lastTurn = turns[turns.length - 1] || null;
  const steps = lastTurn?.steps || [];
  const latestTool = steps.findLast(step => step && !["agentMessage", "reasoning", "userReply"].includes(step.kind));
  const activeTool = steps.findLast(step => step?.status === "running" && !["agentMessage", "reasoning", "userReply"].includes(step.kind));
  if (activeTool) {
    return {
      id: activeTool.id, kind: activeTool.kind, label: activeTool.label, status: "running",
      startedAtMs: activeTool.startedAtMs || live?.turnStartedAtMs || now,
    };
  }
  const reasoning = steps.findLast(step => step?.kind === "reasoning" && step.status === "running");
  if (reasoning) return { id: reasoning.id, kind: "thinking", label: "正在思考", status: "running", startedAtMs: reasoning.startedAtMs };
  // Token totals and a completed tool are not evidence of active reasoning.
  const st = live?.stream;
  const cs = live?.currentStep;
  const streamSinceMs = cs?.startedAtMs || lastTurn?.startedAtMs || live?.turnStartedAtMs || now;
  if (st && typeof st === "object") {
    if (st.activeTool) {
      return {
        kind: "toolCall",
        label: `正在准备 ${st.activeTool}…`,
        startedAtMs: streamSinceMs,
        lastActionLabel: latestTool?.label || cs?.lastActionLabel || "",
      };
    }
    if (st.text || cs?.kind === "agentMessage") {
      return {
        kind: "agentMessage",
        label: "正在生成回复…",
        startedAtMs: streamSinceMs,
        lastActionLabel: latestTool?.label || cs?.lastActionLabel || "",
      };
    }
  }
  return {
    kind: "running",
    label: "进行中",
    startedAtMs: steps.at(-1)?.completedAtMs || lastTurn?.processStartedAtMs || lastTurn?.startedAtMs || live?.turnStartedAtMs || now,
    lastActionLabel: latestTool?.label || cs?.lastActionLabel || "",
  };
}

function collectMasterSessionIds(masterSessionId) {
  const idSet = new Set();
  if (!masterSessionId) return idSet;
  idSet.add(masterSessionId);
  const tracked = readMasterAssociation(masterSessionId);
  if (tracked) {
    for (const sid of tracked.sessionIds || []) idSet.add(sid);
    for (const bid of tracked.batchIds || []) {
      const b = readJsonSafe(batchPath(bid), null);
      for (const t of b?.tasks || []) {
        if (t.sessionId) idSet.add(t.sessionId);
      }
    }
  }
  const idx = readSessionsIndex();
  for (const s of Object.values(idx.sessions || {})) {
    if (s.masterSessionId === masterSessionId) idSet.add(s.sessionId);
  }
  return idSet;
}

function loadSessionTimeline(meta, live, allTurns = false) {
  const sid = meta.sessionId;
  const provider = meta.provider || live?.provider || "codex";

  const evs = parseBridgeEventsIncremental(eventsPath(sid), provider, { allTurns, fullContent: allTurns });
  // Lossless Codex native rollout reader (also captures manual `codex resume` turns!)
  if (getDescriptor(provider)?.liveTimeline && meta.nativeSessionId && !meta.forkPending) {
    const rollout = getDescriptor(provider).liveTimeline(meta.nativeSessionId, { allTurns });
    if (rollout.turns.length || rollout.usage) {
      const last = rollout.turns.at(-1);
      const complete = evs.turns.findLast((turn) => turn.completedAtMs);
      if (evs.commands.length || evs.turns.some(turn => turn.nativeTurnId || turn.nativeTurnIds?.length || turn.firstOutputMs != null || turn.reconnecting)) {
        const managed = evs.turns.filter((turn) => turn.clientMessageId || turn.nativeTurnId || turn.nativeTurnIds?.length || turn.firstOutputMs != null || turn.reconnecting);
        const boundary = Math.min(...managed.filter((turn) => turn.provider).map((turn) => turn.processStartedAtMs || turn.startedAtMs));
        // Identity wins over timestamps: native startup can precede process.started.
        const matched = new Set(), nativeByJournal = new Map();
        for (const record of managed) {
          const history = rollout.turns.filter((turn) => turn.turnId === record.nativeTurnId || record.nativeTurnIds?.includes(turn.turnId));
          if (!history.length) {
            const byClient = rollout.turns.find((turn) => turn.clientUserMessageId && turn.clientUserMessageId === record.clientMessageId);
            if (byClient) history.push(byClient);
          }
          for (const turn of history) matched.add(turn);
          if (history.length) nativeByJournal.set(record, history.at(-1));
        }
        const legacy = managed.filter(record => !nativeByJournal.has(record) && !record.nativeTurnId && !record.nativeTurnIds?.length);
        const pairs = legacy.map(record => [record, findExecTurn(record, rollout.turns.filter(turn => !matched.has(turn)))]);
        for (const [record, turn] of pairs) {
          if (!turn || pairs.some(([other, candidate]) => other !== record && candidate === turn)) continue;
          matched.add(turn);
          nativeByJournal.set(record, turn);
        }
        const native = rollout.turns.filter((turn) => !matched.has(turn) && turn.startedAtMs < boundary).map((turn) => turn === last && turn.status === "running" && complete && turn.startedAtMs <= complete.completedAtMs + 2000 ? { ...turn, status: complete.status, completedAtMs: complete.completedAtMs, durationMs: complete.durationMs, stoppedDescendants: complete.stoppedDescendants } : turn);
        const journal = evs.turns.filter((turn) => managed.includes(turn) || turn.startedAtMs >= boundary).map((turn) => {
          const history = nativeByJournal.get(turn);
          return history ? { ...turn, nativeTurnId: turn.nativeTurnId || history.turnId, userMessage: turn.userMessage || history.userMessage,
            steps: [...turn.steps, ...(history.steps || []).filter(step => ["imageView", "imageGeneration"].includes(step.kind) && !turn.steps.some(existing => existing.id === step.id))],
            finalMessage: turn.finalMessage || history.finalMessage, latestMessage: turn.latestMessage || history.latestMessage } : turn;
        });
        const terminal = rollout.turns.filter((turn) => !matched.has(turn) && turn.startedAtMs >= boundary && complete && turn.startedAtMs > complete.completedAtMs + 2000 && !journal.some((record) => ["starting", "running"].includes(record.status)));
        const turns = [...native, ...journal, ...terminal].sort((a, b) => a.startedAtMs - b.startedAtMs);
        return { ...evs, turns, totalTurns: turns.length, terminalTurn: terminal.at(-1)?.status === "running", source: "bridge-events+native-history" };
      }
      if (last?.status === "running" && complete && last.startedAtMs <= complete.completedAtMs + 2000) {
        return { ...rollout, turns: [...rollout.turns.slice(0, -1), { ...last, status: complete.status,
          completedAtMs: complete.completedAtMs, durationMs: complete.durationMs }] };
      }
      return { ...rollout, terminalTurn: Boolean(last?.status === "running" && complete && last.startedAtMs > complete.completedAtMs + 2000) };
    }
  }
  return { ...evs, source: "bridge-events" };
}

function collaborationPromptPreview(prompt, secrets) {
  return [...redactCredentialText(prompt || "", secrets)].slice(0, 200).join("");
}

function buildSessionRecord(meta, { includeDetail = false, allTurns = false } = {}) {
  if (meta.external) {
    const { sessionId, nativeSessionId, masterSessionId, rootSessionId, masterCaller, provider, title, cwd, createdAtMs, updatedAtMs } = meta;
    const client = masterCallerLabel(masterCaller), project = projectInfo(cwd);
    return { sessionId, nativeSessionId, masterSessionId, rootSessionId, masterCaller, masterCallerLabel: client, provider, providerLabel: client,
      title, cwd, project: project.name, projectRoot: project.root, projectRootExists: project.exists, createdAtMs, updatedAtMs, recordUpdatedAtMs: updatedAtMs,
      ...sessionProject(meta, project),
      manualTitle: meta.manualTitle || "", pinned: meta.pinned === true, archived: meta.archived === true,
      external: true, source: "bridge", sessionRole: "master", status: "completed", totalTurns: 0, turns: [], canQueue: false };
  }
  if (meta.runMode === "direct") recoverDirectSession(meta);
  const now = Date.now();
  const sid = meta.sessionId;
  const live = readLiveState(sid);
  const provider = meta.provider || live?.provider || "codex";
  const masterCaller = meta.masterCaller || live?.masterCaller || "cli";

  let status = live?.status || meta.status || "completed";
  if (
    meta.status === "starting" &&
    meta.activeTurnId &&
    live?.turnId &&
    meta.activeTurnId !== live.turnId &&
    now - (meta.turnStartedAtMs || meta.updatedAtMs || 0) < 30_000
  ) {
    status = "starting";
  }
  if (["running", "starting", "interrupting"].includes(status)) {
    const deadPid = live?.runMode !== "direct" && live?.pid && !isWorkerAlive(live.pid, sid) && now - (live.updatedAtMs || meta.updatedAtMs || 0) > 4000;
    const neverStarted = status === "starting" && !live && now - (meta.updatedAtMs || 0) > 15_000;
    if (deadPid || neverStarted) status = "failed";
  }

  // Only parse timeline on detail view, active/recently updated sessions, or older bridge sessions lacking cached meta.usage
  const isFresh = ["running", "starting", "interrupting"].includes(status) || now - (meta.updatedAtMs || 0) < 30 * 60 * 1000;
  const needBackfillUsage = !meta.legacy && !meta.usage && Boolean(getDescriptor(provider)?.normalizeUsage);
  const timeline = includeDetail || isFresh || needBackfillUsage
    ? loadSessionTimeline(meta, live, allTurns)
    : { turns: [], totalTurns: 0, totalCommands: 0, totalFilesChanged: 0, fileSize: 0 };

  const lastTurn = timeline.turns[timeline.turns.length - 1] || null;
  const activeTurnId = status === "starting" && meta.activeTurnId ? meta.activeTurnId : live?.turnId || meta.activeTurnId;
  // A durable completion can precede the host's atomic live/index updates.
  // Do not project another empty running turn during that cross-file interval.
  if (["starting", "running", "interrupting"].includes(status) && lastTurn?.clientMessageId && lastTurn.turnId === activeTurnId && lastTurn.completedAtMs && ["completed", "waiting_input", "interrupted", "failed"].includes(lastTurn.status)) status = lastTurn.status;
  if (includeDetail) {
    const available = checkpointAvailability(sid);
    timeline.turns = timeline.turns.map((t) => t.changes ? { ...t, changes: { ...t.changes, restorable: available[t.turnId] === true && !t.changesRestored } } : t);
  }
  if (timeline.commands?.some((c) => ["send", "resume"].includes(c.commandType) && !c.content.queued && !c.content.resumeQueue && ["accepted", "dispatching"].includes(c.status)) && !["running", "interrupting", "queued"].includes(status)) status = "starting";

  // If user manually resumed a Codex session in terminal (active within last 15 min), reflect running state
  const rolloutActiveMs = lastTurn?.lastActivityAtMs || lastTurn?.startedAtMs || 0;
  if (
    getDescriptor(provider)?.liveTimeline &&
    lastTurn &&
    lastTurn.status === "running" &&
    ["completed", "interrupted", "failed"].includes(status) && timeline.terminalTurn &&
    rolloutActiveMs > 0 &&
    now - rolloutActiveMs < 15 * 60 * 1000
  ) {
    status = "running";
  }

  let currentStep = null;
  if (["running", "starting", "interrupting"].includes(status)) {
    currentStep = computeSmartRunningStep(live, timeline.turns, now);
  } else if (status === "queued") {
    currentStep = { kind: "queued", label: "排队等待工作区释放" };
  } else if (status === "waiting_input") {
    const q = live?.questionInfo || meta.questionInfo || lastTurn?.questionInfo;
    currentStep = {
      kind: "waiting_input",
      riskLevel: q?.riskLevel || "high",
      label: q?.riskLevel === "normal" ? "待主会话确认" : "待用户确认（高风险）",
      detail: truncateText(q?.question || "", 200),
    };
  } else if (status === "failed") {
    currentStep = { kind: "error", label: "执行失败", detail: truncateText(live?.error || meta.error || "", 200) };
  } else if (status === "interrupted") {
    currentStep = { kind: "interrupted", label: "已中断" };
  } else {
    const finalMsg = live?.finalMessage || lastTurn?.finalMessage || meta.lastFinalMessage || "";
    currentStep = {
      kind: "done",
      label: live?.resolvedReason ? live.currentStep?.label || "已处理" : timeline.totalTurns ? `已完成（共 ${timeline.totalTurns} 轮）` : "已完成",
      detail: truncateText(finalMsg, 220),
    };
  }

  const questionInfo = status === "waiting_input" ? live?.questionInfo || meta.questionInfo || lastTurn?.questionInfo || null : null;
  const deniedActions = live?.deniedActions || lastTurn?.deniedActions || [];
  const cwd = meta.cwd || live?.cwd || "";
  const repoCwd = meta.isolation?.repoCwd || live?.isolation?.repoCwd || meta.repoCwd || live?.repoCwd;
  const project = projectInfo(repoCwd || cwd);
  const nativeSessionId = meta.nativeSessionId || live?.nativeSessionId || null;

  const totalTurns = timeline.totalTurns || Number(meta.totalTurns) || 0;
  const totalCommands = timeline.totalCommands || Number(meta.totalCommands) || 0;
  const totalFilesChanged = timeline.totalFilesChanged || Number(meta.totalFilesChanged) || 0;
  const lastPreview = truncateText(
    live?.finalMessage || lastTurn?.finalMessage || lastTurn?.latestMessage || meta.lastFinalMessage || "",
    160
  );

  const resolvedSandbox = meta.sandbox || live?.sandbox || null;
  const isReadOnly = Boolean(
    meta.readOnly
  );
  const inferredPermissionMode = isReadOnly
    ? "read-only"
    : resolvedSandbox === "bypassPermissions" || resolvedSandbox === "danger-full-access"
      ? "turbo"
      : resolvedSandbox === "accept-edits" || resolvedSandbox === "acceptEdits" || resolvedSandbox === "accept-edits+sandbox"
        ? "accept-edits"
        : "auto";

  const customProviderName = meta.customProviderName || (meta.customProviderId ? readSettings().customProviders.find((p) => p.id === meta.customProviderId)?.name || "" : "");
  const summary = {
    sessionId: sid,
    nativeSessionId,
    provider,
    providerLabel: meta.runMode === "direct" ? `${meta.providerName || "API"} · 直接 API` : customProviderName ? `${customProviderName} · ${PROVIDER_LABEL[provider] || provider}` : PROVIDER_LABEL[provider] || provider,
    runMode: meta.runMode || "cli", protocol: meta.protocol || "",
    masterCaller,
    masterCallerLabel: masterCallerLabel(masterCaller),
    masterSessionId: meta.masterSessionId || live?.masterSessionId || "",
    masterTitle: meta.masterTitle || live?.masterTitle || "",
    title: meta.title || live?.title || sid.slice(0, 8),
    recordUpdatedAtMs: meta.updatedAtMs || 0, manualTitle: meta.manualTitle || "", pinned: meta.pinned === true, archived: meta.archived === true, noProject: meta.noProject === true,
    attention: !meta.legacy && !isWorkerSession(meta) ? readSessionCommands(sid).attention : null, readAtMs: meta.readAtMs || 0,
    cwd,
    ...sessionProject({ cwd, repoCwd, noProject: meta.noProject, projectName: meta.projectName }, project),
    project: meta.noProject ? "无" : meta.projectName || project.name, projectRoot: project.root, projectRootExists: project.exists,
    model: meta.model || live?.model || null,
    effort: meta.effort ?? live?.effort ?? "",
    modelProfileId: meta.modelProfileId || live?.modelProfileId || "default", modelProfileAlias: meta.modelProfileAlias || live?.modelProfileAlias || "默认",
    requestedModel: meta.requestedModel ?? live?.requestedModel ?? meta.model ?? "", requestedEffort: meta.requestedEffort ?? live?.requestedEffort ?? meta.effort ?? "", fast: meta.fast ?? live?.fast ?? false,
    customProviderName,
    sandbox: resolvedSandbox,
    readOnly: isReadOnly,
    permissionMode: meta.permissionMode || live?.permissionMode || inferredPermissionMode,
    modelTier: meta.modelTier || live?.modelTier || (["deep", "plan"].includes(meta.taskMode || live?.taskMode) ? "deep" : "standard"),
    taskIntent: live?.taskIntent || meta.taskIntent || "write", mode: meta.mode || "new",
    worktreeRoot: meta.worktreeRoot || live?.worktreeRoot || "",
    queueInfo: live?.queueInfo || meta.queueInfo || null,
    isolation: meta.isolation ? { ...meta.isolation, ...(includeDetail ? { diff: inspectWorktreeDiff(meta.isolation) } : {}) } : null,
    workspaceWarning: meta.workspaceWarning || "",
    workspaceNotice: meta.workspaceNotice || "",
    roleLabel: meta.roleLabel || "", runId: meta.runId || "", runTitle: meta.runTitle || "", workflowStage: meta.workflowStage || "",
    ...Object.fromEntries(["rootSessionId", "parentSessionId", "depth", "promptHash"].filter((key) => meta[key] !== undefined).map((key) => [key, meta[key]])),
    dispatchBudget: (() => { const tree = !isDispatchMaster(meta) && readDispatchTree(dispatchRootId(meta)); return tree?.schemaVersion === 2 ? { used: tree.used, limit: tree.limit } : undefined; })(),
    customProviderId: meta.customProviderId || live?.customProviderId || "",
    forkedFromId: meta.forkedFromId || null,
    batchId: meta.batchId || live?.batchId || null,
    legacy: Boolean(meta.legacy),
    source: "bridge",
    readonlyNative: false,
    sessionRole: meta.sessionRole || live?.sessionRole || "worker",
    status,
    currentStep,
    questionInfo,
    activeTurnId: live?.turnId || meta.activeTurnId || null,
    completedAtMs: live?.completedAtMs || meta.completedAtMs || lastTurn?.completedAtMs || null,
    userDecision: meta.userDecision || null,
    resolvedReason: live?.resolvedReason || meta.resolvedReason || null, masterDecision: meta.masterDecision || null,
    lastPreview,
    images: collectTurnImages(lastTurn || {}, meta.cwd),
    deniedCount: deniedActions.length || meta.deniedActionsCount || 0,
    turnStartedAtMs: live?.turnStartedAtMs || lastTurn?.startedAtMs || meta.turnStartedAtMs || null,
    lastDurationMs: live?.durationMs || lastTurn?.durationMs || meta.lastDurationMs || null,
    totalTurns,
    totalCommands,
    totalFilesChanged,
    usage: timeline.usage || meta.usage || (meta.legacy ? normalizeUsage("codex", meta.tokens_used) : null),
    fileSize: timeline.fileSize || 0,
    lastTurnStepsCount: lastTurn?.steps?.length || 0,
    error: status === "failed" ? live?.error || meta.error || null : null,
    stopCause: live?.stopCause || meta.stopCause || lastTurn?.stopCause || null,
    takeoverCommand: meta.residentTransport && nativeSessionId ? [process.execPath, join(APP_ROOT, "core", "session-terminal.mjs"), meta.sessionId].map(quoteShell).join(" ") : takeoverFor(provider, nativeSessionId, cwd, Boolean(meta.legacy)),
    createdAtMs: meta.createdAtMs || meta.updatedAtMs || now,
    permissionSource: meta.permissionSource || "settings-default",
    sessionPermissionMode: meta.sessionPermissionMode || live?.sessionPermissionMode || meta.permissionMode,
    host: live?.host || meta.host || null,
    compacting: meta.compacting === true,
    contextUsage: live?.contextUsage || meta.contextUsage || null,
    forkedFromSessionId: meta.forkedFromSessionId || "", forkedFromTitle: meta.forkedFromTitle || "", forkedFromTurnId: meta.forkedFromTurnId || "",
    pendingApprovals: timeline.turns.flatMap((turn) => (turn.approvals || []).filter((approval) => approval.status === "pending" && !approval.automatic).map((approval) => ({ ...approval, sessionId: meta.sessionId, sessionTitle: meta.title, permissionLabel: approval.source === "delegation" ? `${PERMISSION_LABELS[approval.permissionMode]} · 本次指定` : `${PERMISSION_LABELS[meta.sessionPermissionMode || meta.permissionMode] || "请求批准"} · ${meta.permissionSource === "explicit" ? "本次指定" : "设置默认"}` }))),
    capabilities: meta.runMode === "direct" ? { transport: "http", steering: "queue", interrupt: "abort", resume: "replay", approvals: "none", rewind: false, fork: false, compact: false, contextUsage: false, imagePrompts: true } : { ...(live?.capabilities || meta.capabilities || getDescriptor(meta.provider)?.capabilities || {}), rewind: timeline.turns.some((t) => t.changes?.restorable && !t.changesRestored) },
    updatedAtMs: Math.max(meta.updatedAtMs || 0, live?.updatedAtMs || 0, lastTurn?.lastActivityAtMs || 0) || now,
  };

  if (!includeDetail) return summary;
  const promptSecrets = [...new Set([
    ...Object.entries(process.env).filter(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/i.test(key) && value).map(([, value]) => value),
    ...readSettings().customProviders.map((item) => item.apiKey).filter(Boolean),
  ])].sort((a, b) => b.length - a.length);

  let liveStream = null;
  if (
    (["running", "starting", "interrupting"].includes(status)) &&
    live?.stream &&
    typeof live.stream === "object" &&
    lastTurn?.status === "running" &&
    (!live.turnId || live.turnId === lastTurn.turnId)
  ) {
    const rawText = String(live.stream.text || "");
    const lastMsg = String(lastTurn.latestMessage || "").trim();
    const text = rawText && lastMsg && rawText.trim() === lastMsg ? "" : rawText;
    const thinking = String(live.stream.thinking || "");
    const thinkingTokens = Number(live.stream.thinkingTokens || 0);
    const activeTool = String(live.stream.activeTool || "");
    if (text || thinking || thinkingTokens > 0 || activeTool) {
      liveStream = { text, thinking, thinkingTokens, activeTool, updatedAtMs: live.stream.updatedAtMs || live.updatedAtMs || now };
    }
  }

  return {
    ...summary,
    deniedActions,
    turns: timeline.turns.map((turn) => ({ ...turn, images: collectTurnImages(turn, meta.cwd) })), compactions: timeline.compactions || [],
    collaborationTurns: parseBridgeEventsIncremental(eventsPath(meta.sessionId), provider, { allTurns: true }).turns.map((turn) => ({
      turnId: turn.turnId, index: turn.index, provider: turn.provider,
      ...Object.fromEntries(["runId", "runTitle", "workflowStage", "label", "roleLabel", "taskTitle", "taskIntent", "masterSessionId", "parentSessionId", "rootSessionId", "clientMessageId", "commandType", "deliveryStatus", "resultDeliveredAtMs", "queued", "supersededBy", "stoppedBeforeDelivery", "stoppedDescendants", "permissionMode", "permissionOverrideOnce", "retryTurnId", "permissionEscalated", "injections", "approvals"]
        .filter((key) => Object.hasOwn(turn, key)).map((key) => [key, turn[key]])),
      status: turn.sourceStatus || turn.status, startedAtMs: turn.startedAtMs,
      completedAtMs: turn.sourceCompletedAtMs || turn.completedAtMs, durationMs: turn.sourceDurationMs ?? turn.durationMs,
      usage: turn.usage || null, resolvedAtMs: turn.resolvedAtMs || null, questionInfo: turn.questionInfo,
      prompt: collaborationPromptPreview(turn.userMessage, promptSecrets),
      images: collectTurnImages(turn, meta.cwd), summary: (turn.finalMessage || turn.latestMessage || "").slice(0, 1200), currentStep: turn.steps.at(-1) || null,
    })),
    liveStream,
  };
}

const active = (s) => ["queued", "running", "starting", "interrupting", "waiting_input"].includes(s.status);
function activeRowFilter(sessions) {
  const activeMasters = new Set(sessions.filter(active).map((s) => s.masterSessionId).filter(Boolean));
  return (s) => active(s) || Boolean(s.masterSessionId && activeMasters.has(s.masterSessionId));
}

export function buildSessionsList({ masterSessionId = "", scope = "all", provider = "all", caller = "all", statusFilter = "all", source = "all", includeWorkspace = false } = {}) {
  const idx = readSessionsIndex();
  const seenIds = new Set();
  let metas = Object.values(idx.sessions || {}).filter((m) => !m.deletedUntil);
  for (const meta of metas) {
    seenIds.add(meta.sessionId);
    if (meta.nativeSessionId) seenIds.add(meta.nativeSessionId);
  }
  for (const meta of loadLegacyCodexMetas()) {
    if (seenIds.has(meta.sessionId) || seenIds.has(meta.nativeSessionId)) continue;
    metas.push(meta);
    seenIds.add(meta.sessionId);
    if (meta.nativeSessionId) seenIds.add(meta.nativeSessionId);
  }
  const allBridge = metas.map((m) => buildSessionRecord(m));
  const byId = new Map(allBridge.flatMap((s) => [[s.sessionId, s], ...(s.nativeSessionId ? [[s.nativeSessionId, s]] : [])]));
  const owners = new Map(), chains = new Map();
  for (const session of allBridge) {
    if (!session.masterSessionId) continue;
    const chain = chains.get(session.masterSessionId) || [];
    chain.push(session); chains.set(session.masterSessionId, chain);
  }
  for (const [id, chain] of chains) {
    const root = byId.get(id);
    const caller = chain.find((s) => PROVIDER_IDS.includes(s.masterCaller))?.masterCaller;
    owners.set(id, root?.provider || caller || chain[0].provider);
  }
  for (const session of allBridge) session.chainOwner = owners.get(session.masterSessionId) ||
    (PROVIDER_IDS.includes(session.masterCaller) ? session.masterCaller : session.provider);
  const isActiveRow = activeRowFilter(allBridge);
  const running = (s) => !s.readonlyNative && ["running", "starting", "interrupting"].includes(s.status);
  const waitingHigh = (s) => !s.readonlyNative && s.status === "waiting_input" && s.questionInfo?.riskLevel === "high";
  // Desktop badges/notifications always see all bridge tasks, independent of UI filters.
  const desktop = {
    running: allBridge.filter(running).length,
    waitingHigh: allBridge.filter(waitingHigh).length,
    notificationsEnabled: readSettings().notificationsEnabled,
    sessions: allBridge.map((s) => ({ sessionId: s.sessionId, title: s.title, status: s.status, attention: s.attention, readAtMs: s.readAtMs, riskLevel: s.questionInfo?.riskLevel || null })),
  };
  let bridge = source === "native" ? [] : allBridge;
  if (scope === "current" && masterSessionId) {
    const allowed = collectMasterSessionIds(masterSessionId);
    bridge = bridge.filter((m) => allowed.has(m.sessionId) || m.masterSessionId === masterSessionId);
  }
  if (provider !== "all") bridge = bridge.filter((m) => m.chainOwner === provider);
  if (caller !== "all") bridge = bridge.filter((m) => m.masterCaller === caller);

  const includeNative = source !== "bridge" && !(scope === "current" && masterSessionId) && (caller === "all" || caller === "native");
  const native = includeNative ? nativeSessions.list({ excludeIds: seenIds, provider, limitPerProvider: 30 }) : { sessions: [], counts: { codex: 0, claude: 0 } };
  const nativeCount = provider === "all" ? Object.values(native.counts).reduce((sum, count) => sum + count, 0) : native.counts[provider] || 0;
  const counts = {
    all: bridge.filter((s) => !s.archived).length + nativeCount,
    archived: bridge.filter((s) => s.archived).length,
    active: bridge.filter((s) => !s.archived && isActiveRow(s)).length,
    history: bridge.filter((s) => !s.archived && !isActiveRow(s)).length + nativeCount,
  };
  let sessions = [...bridge, ...native.sessions];
  if (statusFilter !== "any") sessions = sessions.filter((s) => statusFilter === "archived" ? s.archived : !s.archived);
  if (statusFilter === "running" || statusFilter === "active") sessions = sessions.filter(isActiveRow);
  else if (statusFilter === "history") sessions = sessions.filter((s) => !isActiveRow(s));
  sessions.sort((a, b) => {
    const score = (s) => waitingHigh(s) ? 3 : running(s) ? 2 : s.status === "waiting_input" ? 1 : 0;
    return score(b) - score(a) || (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
  });
  // Bridge + legacy stay intact; native providers each have their own 30-record bucket.
  const runningCount = sessions.filter(running).length;
  const waitingHighCount = sessions.filter(waitingHigh).length;
  const runs = listRuns();
  const visibleIds = new Set(sessions.map((s) => s.sessionId));
  const otherBridgeSessions = includeWorkspace ? allBridge.filter((s) => !visibleIds.has(s.sessionId)) : [];
  const sig = [...sessions, ...otherBridgeSessions].map((s) => [s.sessionId, s.source, s.status, s.title, s.provider, s.chainOwner, s.updatedAtMs, s.totalTurns,
    s.fileSize, s.lastTurnStepsCount, s.currentStep?.kind, s.currentStep?.label, s.currentStep?.lastActionLabel, s.deniedCount, s.projectKey, s.projectLabel, JSON.stringify(s.isolation)].join(":" )).join("|");
  const etag = createHash("sha256").update(JSON.stringify([masterSessionId, scope, source, provider, caller, statusFilter, counts, desktop, sig, runs])).digest("hex");
  return { masterSessionId: masterSessionId || null, scope, source, provider, caller, statusFilter, counts,
    sourceCounts: { bridge: bridge.length, native: nativeCount }, runningCount, waitingHighCount, desktop,
    totalCount: sessions.length, sessions, runs, ...(otherBridgeSessions.length && { otherBridgeSessions }), etag };
}

function inspectWorktreeDiff(task) {
  if (!task?.worktree || !existsSync(task.worktree)) return null;
  let shortstat = "";
  let files = [];
  try {
    shortstat = execGit(["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", task.worktree, "diff", "--shortstat", task.base || "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
  } catch {}
  try {
    const raw = execGit(["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", task.worktree, "status", "--short"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    files = raw ? raw.split("\n").slice(0, 40) : [];
  } catch {}
  return { shortstat, files };
}

function buildBatchInfo(batchId) {
  if (!batchId) return null;
  const b = readJsonSafe(batchPath(batchId), null);
  if (!b || !Array.isArray(b.tasks)) return null;
  const tasks = b.tasks.map((t) => {
    const live = t.sessionId ? readLiveState(t.sessionId) : null;
    const diff = inspectWorktreeDiff(t);
    return {
      index: t.index,
      label: t.label,
      provider: t.provider,
      sessionId: t.sessionId,
      state: live?.status || t.state,
      branch: t.retainedBranch || t.branch,
      worktree: t.worktree,
      base: t.base,
      baseBranch: t.baseBranch,
      baseCommit: t.baseCommit,
      mergedAtMs: t.mergedAtMs || null,
      cleanedAtMs: t.cleanedAtMs || null,
      branchRetained: Boolean(t.branchRetained),
      durationMs: live?.durationMs || t.durationMs || null,
      diff,
    };
  });
  const branches = tasks.map((t) => t.branch).filter(Boolean);
  return {
    id: b.id,
    createdAtMs: b.createdAtMs,
    maxParallel: b.maxParallel,
    doneCount: tasks.filter((t) => t.state === "done" || t.state === "completed").length,
    totalCount: tasks.length,
    mergeCommand: branches.length ? `git merge ${branches.join(" ")}` : "",
    tasks,
  };
}

export async function buildSingleDetail(inputId, { turnId = "", fullTurn = false, allTurns = false } = {}) {
  const candidate = getSessionMeta(inputId) || findSessionByNativeId(inputId);
  if (candidate?.external) {
    const session = buildSessionRecord(candidate);
    return { sessionId: session.sessionId, session, queuedMessages: [], etag: `${session.sessionId}|${session.updatedAtMs}|${session.projectKey}|${session.projectLabel}` };
  }
  if (candidate) reconcileCommandDeliveries(candidate.sessionId);
  if (candidate?.masterSessionId) await supersedeWaitingSessions(candidate.masterSessionId);
  let meta = getSessionMeta(inputId) || findSessionByNativeId(inputId);
  if (!meta) {
    meta = loadLegacyCodexMetas().find((m) => m.sessionId === inputId) || null;
  }
  const session = meta ? buildSessionRecord(meta, { includeDetail: true, allTurns }) : await nativeSessions.detail(inputId, { allTurns });
  if (!session) return null;
  if (turnId && meta) {
    session.focusedTurn = parseBridgeEventsIncremental(eventsPath(meta.sessionId), session.provider, { allTurns: true, fullContent: fullTurn }).turns.find((turn) => turn.turnId === turnId) || null;
  }
  session.queuedMessages = meta && !session.legacy ? readQueuedMessages(session.sessionId) : [];
  session.canQueue = canQueueSession(session);
  session.queuePaused = meta ? readSessionCommands(meta.sessionId).queuePaused : false;
  const journal = meta ? readSessionCommands(meta.sessionId) : null;
  session.commands = journal?.commands || [];
  session.delegations = session.commands.filter(command => command.commandType === "delegate").map(command => {
    const target = command.content.delegation, childId = command.result?.childSessionId, childMeta = childId && getSessionMeta(childId);
    const child = childMeta && buildSessionRecord(childMeta);
    return { clientMessageId: command.clientMessageId, prompt: command.content.prompt, attachments: command.content.attachments || [], target, ts: command.ts,
      childSessionId: childId || "", status: child ? child.pendingApprovals?.length ? "waiting_approval" : child.status : command.status,
      title: child?.title || target?.name || "子会话", summary: child && ["completed", "waiting_input", "failed"].includes(child.status) ? child.lastPreview : "",
      permissionMode: child?.sessionPermissionMode || child?.permissionMode, permissionSource: child?.permissionSource,
      images: childMeta ? collectTurnImages(parseBridgeEventsIncremental(eventsPath(childId)).turns.at(-1) || {}, childMeta.cwd) : [], error: command.error || child?.error || "" };
  });
  session.childResults = Object.values(readSessionsIndex().sessions || {}).filter(child => child.sessionId !== session.sessionId && (child.parentSessionId === session.sessionId || child.masterSessionId === session.sessionId)).map(child => {
    const record = buildSessionRecord(child);
    return { sessionId: child.sessionId, title: record.title, status: record.status, images: collectTurnImages(parseBridgeEventsIncremental(eventsPath(child.sessionId)).turns.at(-1) || {}, child.cwd), summary: record.questionInfo?.question || record.lastPreview.split(/<agent_bridge_question\b/i)[0], permissionMode: record.sessionPermissionMode || record.permissionMode, permissionSource: record.permissionSource, provider: record.provider, createdAtMs: child.createdAtMs || child.updatedAtMs, parentTurnId: [...session.turns].reverse().find(turn => turn.startedAtMs <= (child.createdAtMs || child.updatedAtMs))?.turnId || "" };
  });
  session.promptHistory = (journal?.turns || session.turns).filter((t) => !t.hidden && !t.queued && t.status !== "removed" && !t.supersededBy && t.commandType !== "resume" && !t.permissionOverrideOnce)
    .flatMap((t) => [t.originalPrompt || t.userMessage, ...(t.injections || []).filter((i) => !i.supersededBy).map((i) => i.text)]).filter(Boolean);
  if (session.batchId) {
    session.batchInfo = buildBatchInfo(session.batchId);
  }
  const lastTurn = session.turns[session.turns.length - 1] || null;
  const lastStep = lastTurn?.steps?.[lastTurn.steps.length - 1] || null;
  const etag = [
    session.sessionId,
    turnId,
    JSON.stringify(session.queuedMessages),
    JSON.stringify(session.delegations),
    JSON.stringify(session.childResults),
    JSON.stringify(session.turns.map(turn => [turn.images, turn.plan, turn.steps.filter(step => step.kind === "reasoning")])),
    JSON.stringify(session.isolation),
    JSON.stringify(session.queueInfo),
    JSON.stringify(session.capabilities),
    JSON.stringify(session.batchInfo?.tasks?.map((t) => t.cleanedAtMs) || []),
    session.title,
    session.status,
    session.projectKey,
    session.projectLabel,
    session.updatedAtMs,
    session.fileSize,
    session.totalTurns,
    lastTurn?.turnId || "",
    lastTurn?.status || "",
    lastTurn?.steps?.length || 0,
    (lastTurn?.finalMessage || "").length,
    (lastTurn?.latestMessage || "").length,
    lastStep?.id || "",
    lastStep?.status || "",
    (lastStep?.outputPreview || "").length,
    session.deniedCount,
    session.batchInfo ? `${session.batchInfo.doneCount}/${session.batchInfo.totalCount}` : "",
    session.currentStep?.kind || "",
    session.currentStep?.label || "",
    session.currentStep?.lastActionLabel || "",
    session.currentStep?.startedAtMs || "",
    session.liveStream ? `${(session.liveStream.text || "").length}:${(session.liveStream.thinking || "").length}:${session.liveStream.thinkingTokens || 0}:${session.liveStream.activeTool || ""}` : "",
  ].join("|");
  return { sessionId: session.sessionId, session, queuedMessages: session.queuedMessages, etag };
}

const MODEL_NAME_RE = /^[A-Za-z0-9._:/+@\[\]-]{1,160}$/;

function validateDirectoryPath(raw, { allowEmpty = false } = {}) {
  if (typeof raw !== "string" || raw.includes("\0")) throw new Error("工作目录必须是有效路径");
  const trimmed = raw.trim();
  if (!trimmed) {
    if (allowEmpty) return "";
    throw new Error("工作目录必须是已存在的绝对路径");
  }
  if (!isAbsolute(trimmed)) throw new Error("工作目录必须是已存在的绝对路径");
  try {
    if (!statSync(trimmed).isDirectory()) throw new Error();
  } catch {
    throw new Error("工作目录不存在或不是目录");
  }
  return trimmed;
}

function objectFields(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((k) => !allowed.includes(k))) throw new Error(`${label} 包含非法字段`);
}
function validateModel(model) {
  if (typeof model !== "string" || (model && !MODEL_NAME_RE.test(model))) throw new Error("模型名称格式无效");
  return model;
}
function validateEffort(effort, provider) {
  if (!provider) {
    if (typeof effort !== "string" || (effort && !/^[a-z]{1,16}$/.test(effort))) throw new Error("无效的思考强度");
    return effort;
  }
  const supported = provider === "codex" ? ["", "none", "minimal", ...PROVIDER_CATALOG.codex.efforts] : PROVIDER_CATALOG[provider]?.efforts || [""];
  if (typeof effort !== "string" || !supported.includes(effort)) throw new Error("无效的思考强度");
  return effort;
}
function validateProfile(cfg, provider, extra = []) {
  objectFields(cfg, ["deep", "standard", "plan", "build", "guardrails", "model", "effort", "readOnly", "permissionMode", "modelProfiles", "allowMasterOrchestration", ...extra], "服务商配置");
  const out = {};
  for (const mode of ["deep", "standard", "plan", "build"]) if (cfg[mode] !== undefined) {
    objectFields(cfg[mode], ["model", "effort"], mode);
    out[mode] = {};
    if (cfg[mode].model !== undefined) out[mode].model = validateModel(cfg[mode].model);
    if (cfg[mode].effort !== undefined) out[mode].effort = validateEffort(cfg[mode].effort, provider);
  }
  if (cfg.guardrails !== undefined) {
    objectFields(cfg.guardrails, ["enabled", "text"], "guardrails");
    if (cfg.guardrails.enabled !== undefined && typeof cfg.guardrails.enabled !== "boolean") throw new Error("guardrails.enabled 必须为布尔值");
    if (cfg.guardrails.text !== undefined && typeof cfg.guardrails.text !== "string") throw new Error("guardrails.text 必须为文本");
    out.guardrails = cfg.guardrails;
  }
  if (cfg.model !== undefined) out.model = validateModel(cfg.model);
  if (cfg.effort !== undefined) out.effort = validateEffort(cfg.effort, provider);
  if (cfg.permissionMode !== undefined) {
    if (!(extra.includes("id") && cfg.permissionMode === "")) cfg.permissionMode = resolvePermissionMode(cfg);
    out.permissionMode = cfg.permissionMode;
  }
  for (const key of ["readOnly", "allowMasterOrchestration"]) if (cfg[key] !== undefined) {
    if (!(extra.includes("id") && key === "allowMasterOrchestration" && cfg[key] === null) && typeof cfg[key] !== "boolean") throw new Error(`${key} 必须是布尔值`);
    out[key] = cfg[key];
  }
  if (cfg.modelProfiles !== undefined) {
    validateModelProfiles(cfg.modelProfiles);
    out.modelProfiles = cfg.modelProfiles.map((p) => {
      const profile = validateProfile(p, provider, ["id", "alias", "fast"]);
      if (p.fast !== undefined && typeof p.fast !== "boolean") throw new Error("fast 必须为布尔值");
      return { ...profile, id: p.id, alias: p.alias.trim(), fast: p.fast ?? false };
    });
  }
  return out;
}

export function providersPayload() {
  const settings = readSettings(), visible = visibleProviderIds(settings);
  const allProviders = PROVIDER_IDS.map((id) => {
      const d = getDescriptor(id);
      return { id, enabled: settings.providers[id].enabled, order: d.order, aliases: d.aliases, label: d.label, shortLabel: d.shortLabel, color: d.color, binName: d.binName, binEnv: d.binEnv, experimental: Boolean(d.experimental), preview: d.preview, install: d.install,
        catalog: d.catalog, defaults: d.defaults, customProtocols: d.customProtocols, capabilities: d.capabilities,
        successRule: d.successRule, interruptSignal: d.interruptSignal, callerWaitStrategy: d.callerWaitStrategy,
        loginCommand: d.loginCommand?.(undefined, { profile: settings.providers[id] }) || "", auth: Boolean(d.authProbe), integration: Boolean(d.integration) };
    });
  return { ok: true, installActivation: INSTALL_ACTIVATION, workspaceConflictPolicy: settings.workspaceConflictPolicy || "queue",
    providers: allProviders.filter((provider) => visible.includes(provider.id)), allProviders,
    templates: [],
    protocols: CUSTOM_PROTOCOLS.map((id) => ({ id, label: { anthropic: "Anthropic Messages 兼容", "openai-responses": "OpenAI Responses 兼容", "openai-chat": "OpenAI Chat Completions 兼容" }[id], drivers: driversForProtocol(id).filter((driver) => visible.includes(driver)) })),
  };
}

async function terminalCommand(body) {
  objectFields(body, ["action", "provider", "sessionId"], "终端命令");
  if (body.action === "login") {
    const descriptor = getDescriptor(body.provider);
    if (!descriptor?.loginCommand) throw new Error("执行端没有可用的登录命令");
    const profile = readSettings().providers[descriptor.id];
    return { ok: true, title: descriptor.loginTitle || `${descriptor.label} CLI 授权登录`,
      command: await descriptor.loginCommand(profile?.proxyGuard, { desktop: true, profile }) };
  }
  if (body.action === "takeover") {
    const detail = await buildSingleDetail(body.sessionId);
    const session = detail?.session;
    const descriptor = getDescriptor(session?.provider);
    if (!session?.nativeSessionId || session.external || !descriptor?.takeoverCommand) throw new Error("会话暂时没有可接管的原生 ID");
    if (typeof session.cwd !== "string" || !isAbsolute(session.cwd) || session.cwd.includes("\0")) throw new Error("需要本地绝对路径");
    const cwd = realpathSync(session.cwd);
    if (!statSync(cwd).isDirectory()) throw new Error("会话目录不存在");
    if (getSessionMeta(session.sessionId)?.residentTransport) {
      const ticket = await prepareTerminalTakeover(session.sessionId);
      return { ok: true, title: `${descriptor.label} 会话接管`, command: [process.execPath, join(APP_ROOT, "core", "session-terminal.mjs"), session.sessionId, ticket].map(quoteShell).join(" ") };
    }
    return { ok: true, title: `${descriptor.label} 会话接管`,
      command: await descriptor.takeoverCommand(session.nativeSessionId, cwd, session.source === "native" || Boolean(session.legacy), { desktop: true }) };
  }
  throw new Error("无效的终端命令操作");
}

function settingsPayload(settings) {
  return { ok: true, settings: sanitizeSettingsForPublic(settings), catalog: PROVIDER_CATALOG,
    warnings: settings.customProviders.filter((provider) => provider.runMode !== "direct" && !driversForProtocol(provider.protocol).some((id) => settings.providers[id].enabled))
      .map((provider) => ({ customProviderId: provider.id, message: "暂无已启用的兼容执行端；请在 Clef 设置 → 执行端中开启" })),
  };
}

export function validateSettingsUpdate(body, settings = readSettings()) {
  objectFields(body, ["notificationsEnabled", "workspaceConflictPolicy", "dispatch", "providers", "customProviders", "updater", "residentSessions", "onboarding", "defaultEditor"], "设置");
  const out = {};
  if (body.defaultEditor !== undefined) {
    if (!EDITOR_IDS.includes(body.defaultEditor)) throw new Error("无效的默认编辑器");
    out.defaultEditor = body.defaultEditor;
  }
  if (body.onboarding !== undefined) {
    objectFields(body.onboarding, ["completedAt", "integrationSkippedAt", "promptedTargets"], "首次接入");
    for (const key of ["completedAt", "integrationSkippedAt"]) if (body.onboarding[key] != null && (!Number.isFinite(body.onboarding[key]) || body.onboarding[key] < 0)) throw Error(`onboarding.${key} 无效`);
    if (body.onboarding.promptedTargets !== undefined && (!Array.isArray(body.onboarding.promptedTargets) || body.onboarding.promptedTargets.some((id) => !PROVIDER_IDS.includes(id)))) throw Error("无效的接入提示目标");
    out.onboarding = body.onboarding;
  }
  if (body.notificationsEnabled !== undefined) { if (typeof body.notificationsEnabled !== "boolean") throw Error("notificationsEnabled 必须是布尔值"); out.notificationsEnabled = body.notificationsEnabled; }
  if (body.residentSessions !== undefined) {
    objectFields(body.residentSessions, ["enabled", "idleMinutes", "maxSessions"], "常驻会话");
    out.residentSessions = {};
    for (const [key, value] of Object.entries(body.residentSessions)) {
      if (key === "enabled" ? typeof value !== "boolean" : typeof value !== "number" || value <= 0 || !Number.isFinite(value) || key === "maxSessions" && !Number.isSafeInteger(value)) throw Error(`residentSessions.${key} 无效`);
      out.residentSessions[key] = value;
    }
  }
  const enabled = (id) => body.providers?.[id]?.enabled ?? settings.providers[id]?.enabled;
  if (body.dispatch !== undefined) {
    objectFields(body.dispatch, ["allowNested", "budget", "maxDepth"], "派发设置");
    out.dispatch = {};
    if (body.dispatch.allowNested !== undefined) {
      if (typeof body.dispatch.allowNested !== "boolean") throw new Error("dispatch.allowNested 必须是布尔值");
      out.dispatch.allowNested = body.dispatch.allowNested;
    }
    for (const key of ["budget", "maxDepth"]) if (body.dispatch[key] !== undefined) {
      if (!Number.isSafeInteger(body.dispatch[key]) || body.dispatch[key] < (key === "budget" ? 1 : 0)) throw new Error(`dispatch.${key} 必须是${key === "budget" ? "正" : "非负"}整数`);
      out.dispatch[key] = body.dispatch[key];
    }
  }
  if (body.workspaceConflictPolicy !== undefined) {
    if (!["queue", "worktree"].includes(body.workspaceConflictPolicy)) throw new Error("无效的工作区冲突策略");
    out.workspaceConflictPolicy = body.workspaceConflictPolicy;
  }
  if (body.updater !== undefined) {
    objectFields(body.updater, ["autoCheck", "autoInstall"], "更新设置");
    out.updater = {};
    for (const k of ["autoCheck", "autoInstall"]) {
      if (body.updater[k] !== undefined) {
        if (typeof body.updater[k] !== "boolean") throw new Error(`updater.${k} 必须是布尔值`);
        out.updater[k] = body.updater[k];
      }
    }
  }
  if (body.providers !== undefined) {
    objectFields(body.providers, PROVIDER_IDS, "providers");
    out.providers = {};
    for (const [key, cfg] of Object.entries(body.providers)) {
      const descriptor = getDescriptor(key);
      const extra = ["enabled", "authMode", ...Object.keys(descriptor.defaults.extraProfileFields)];
      const next = validateProfile(cfg, key, extra);
      if (cfg.enabled !== undefined && typeof cfg.enabled !== "boolean") throw new Error("enabled 必须是布尔值");
      for (const field of extra) if (cfg[field] !== undefined) next[field] = cfg[field];
      Object.assign(next, descriptor.validateProfile?.(cfg));
      if (cfg.authMode !== undefined) {
        if (!(cfg.authMode === "native_env" || (cfg.authMode === "oauth" && subscriptionProviders.includes(key)))) throw Error("无效的认证模式");
        next.authMode = cfg.authMode;
      }
      if (key === "claude" && cfg.environmentSource !== undefined) {
        if (!["auto", "cli", "cc-switch-desktop"].includes(cfg.environmentSource)) throw Error("无效的环境配置来源");
        next.environmentSource = cfg.environmentSource;
      }
      out.providers[key] = next;
    }
  }
  if (body.customProviders !== undefined) {
    if (!Array.isArray(body.customProviders) || body.customProviders.length > 30) throw new Error("customProviders 必须为至多 30 项的数组");
    const ids = new Set();
    out.customProviders = body.customProviders.map((cfg) => {
      const extra = ["id", "name", "enabled", "protocol", "baseUrl", "apiKey", "models", "defaultDriver", "runMode", "residentSession", "credentialType", "modelMap", "network"];
      const protocol = normalizeCustomProtocol(cfg?.protocol);
      const runMode = cfg?.runMode ?? "cli";
      if (!["cli", "direct"].includes(runMode)) throw new Error("无效的运行方式");
      const driver = cfg?.defaultDriver ?? driversForProtocol(protocol).find(enabled) ?? "";
      const next = validateProfile(cfg, runMode === "direct" ? "" : driver, extra);
      if (cfg.modelMap !== undefined) {
        objectFields(cfg.modelMap, ["haiku", "sonnet", "opus"], "档位映射");
        next.modelMap = Object.fromEntries(["haiku", "sonnet", "opus"].map((tier) => [tier, validateModel(cfg.modelMap[tier] || "")]));
      }
      if (cfg.network !== undefined) {
        objectFields(cfg.network, ["mode", "proxyUrl"], "网络出口");
        next.network = validateProviderNetwork(cfg.network);
      }
      if (cfg.residentSession !== undefined) {
        if (typeof cfg.residentSession !== "boolean") throw Error("residentSession 必须是布尔值");
        next.residentSession = cfg.residentSession;
      }
      if (cfg.credentialType !== undefined) {
        if (!["", "api-key", "bearer"].includes(cfg.credentialType)) throw new Error("无效的认证方式");
        next.credentialType = protocol === "anthropic" ? cfg.credentialType : "";
      }
      if (cfg.id !== undefined && (!CUSTOM_PROVIDER_ID_RE.test(cfg.id) || ids.has(cfg.id) || PROVIDER_IDS.includes(cfg.id))) throw new Error("自定义服务商 ID 无效或重复");
      if (cfg.id) { ids.add(cfg.id); next.id = cfg.id; }
      if (typeof cfg.name !== "string" || !cfg.name.trim() || cfg.name.length > 80) throw new Error("服务商名称必须为 1–80 字符");
      if (!CUSTOM_PROTOCOLS.includes(protocol)) throw new Error("无效的服务商协议");
      const drivers = driversForProtocol(protocol).filter(enabled);
      if (runMode === "cli" && (typeof driver !== "string" || (driver && !drivers.includes(driver)))) throw new Error("驱动 CLI 与服务商协议不匹配或尚未启用；请在 Clef 设置 → 执行端中开启");
      if (cfg.enabled !== undefined && typeof cfg.enabled !== "boolean") throw new Error("enabled 必须为布尔值");
      next.enabled = cfg.enabled ?? true;
      next.name = cfg.name.trim(); next.runMode = runMode; next.protocol = protocol; next.defaultDriver = driver; next.baseUrl = validateProviderBaseUrl(cfg.baseUrl);
      if (cfg.apiKey !== undefined) {
        if (typeof cfg.apiKey !== "string" || cfg.apiKey.length > 4096 || /[\x00-\x20\x7f]/.test(cfg.apiKey)) throw new Error("API Key 格式无效");
        next.apiKey = cfg.apiKey;
      }
      if (cfg.models !== undefined) {
        if (!Array.isArray(cfg.models) || cfg.models.length > 1000) throw new Error("models 必须为模型名称数组");
        next.models = normalizeProviderModels(cfg.models.map((m) => {
          if (typeof m === "string") return validateModel(m);
          objectFields(m, ["id", "label", "contextWindow", "efforts"], "模型");
          validateModel(m.id);
          if (m.label !== undefined && typeof m.label !== "string") throw new Error("模型显示名必须为文本");
          if (m.contextWindow != null && (!Number.isInteger(m.contextWindow) || m.contextWindow < 1)) throw new Error("上下文窗口必须为空或正整数");
          if (m.efforts !== undefined && (!Array.isArray(m.efforts) || m.efforts.some((e) => typeof e !== "string" || !/^[a-z]{1,16}$/.test(e)))) throw new Error("思考等级必须为文本数组");
          return m;
        }));
      }
      return next;
    });
  }
  return out;
}

export function validateStartRequest(body, settings = readSettings()) {
  objectFields(body, ["noProject", "attachments", "sessionId", "clientMessageId", "provider", "customProviderId", "modelTier", "modelProfile", "fast", "taskMode", "isolation", "conflictPolicy", "taskIntent", "label", "roleLabel", "runId", "runTitle", "workflowStage", "permissionMode", "prompt", "cwd", "readOnly", "title", "model", "effort", "asMaster"], "新建会话");
  const attachments = body.attachments ?? [];
  if (!Array.isArray(attachments)) throw Error("附件格式无效");
  if (body.noProject !== undefined && typeof body.noProject !== "boolean") throw Error("noProject 必须是布尔值");
  if (typeof body.prompt !== "string" || !body.prompt.trim() && !attachments.length || body.prompt.length > 100_000) throw new Error("任务指令不能为空且不能超过 100000 字符");
  if (body.title !== undefined && (typeof body.title !== "string" || body.title.length > 200)) throw new Error("标题必须是 200 字符以内的文本");
  if (body.model !== undefined) validateModel(body.model);
  const selection = resolveProviderSelection({ ...body, provider: body.provider === "direct" ? undefined : body.provider }, { settings });
  if (body.effort !== undefined) validateEffort(body.effort, selection.custom?.runMode === "direct" || !body.provider ? "" : selection.provider);
  if (selection.custom?.runMode === "direct") return { ...body, customProviderId: selection.customProviderId, prompt: body.prompt.trim(), provider: "direct", cwd: "", noProject: true, asMaster: true, title: (body.title || "").trim() };
  const resolved = resolveSessionOptions({ ...body, customProviderId: selection.customProviderId }, { settings });
  const asMaster = body.asMaster !== undefined ? body.asMaster : true;
  if (typeof asMaster !== "boolean") throw new Error("asMaster 必须是布尔值");
  return { ...body, provider: resolved.provider, ...(resolved.customProviderId ? { customProviderId: resolved.customProviderId } : {}), prompt: body.prompt.trim(), cwd: body.noProject ? "" : validateDirectoryPath(body.cwd, { allowEmpty: false }),
    title: (body.title || "").trim(), asMaster,
    // Default resolution remains exclusively in runner; omitted model/effort stay omitted.
  };
}

function readJsonBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function readTailFile(filePath, maxBytes = 24 * 1024) {
  if (!filePath || !existsSync(filePath)) return { exists: false, content: "", sizeBytes: 0 };
  try {
    const st = statSync(filePath);
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.allocUnsafe(len);
    const fd = openSync(filePath, "r");
    try {
      readSync(fd, buf, 0, len, start);
    } finally {
      closeSync(fd);
    }
    let text = buf.toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      if (nl >= 0) text = `…（已省略前 ${Math.round(start / 1024)} KB）\n` + text.slice(nl + 1);
    }
    return { exists: true, content: text, sizeBytes: st.size };
  } catch {
    return { exists: false, content: "", sizeBytes: 0 };
  }
}

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'",
};

const IMAGE_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
};
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

function cleanLocalPath(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\//i, "");
    try { s = decodeURIComponent(s); } catch {}
  }
  return s;
}

function collectReferencedImagePaths(timeline, cwd) {
  const out = new Set();
  const addPath = (raw) => {
    const p = cleanLocalPath(raw);
    if (!p || /^https?:\/\//i.test(p) || p.startsWith("data:")) return;
    const abs = isAbsolute(p) ? p : cwd ? resolve(cwd, p) : "";
    if (!abs) return;
    out.add(abs);
    try { out.add(realpathSync(abs)); } catch {}
  };
  for (const p of timeline?.referencedImages || []) addPath(p);
  const scanMd = (txt) => {
    if (!txt) return;
    const re = /!\[[^\]]*\]\(([^)\s]+)\)/g;
    let m;
    while ((m = re.exec(txt))) addPath(m[1]);
  };
  for (const t of timeline?.turns || []) {
    for (const im of t.userImages || []) if (im?.path) addPath(im.path);
    scanMd(t.userMessage);
    scanMd(t.finalMessage);
    scanMd(t.latestMessage);
    for (const st of t.steps || []) {
      if (st?.imagePath) addPath(st.imagePath);
      if (st?.kind === "agentMessage") scanMd(st.detail);
    }
  }
  return out;
}

async function resolveAllowedSessionImage(sessionId, rawPath) {
  let meta = getSessionMeta(sessionId) || findSessionByNativeId(sessionId);
  if (!meta) meta = loadLegacyCodexMetas().find((m) => m.sessionId === sessionId) || null;
  if (!meta) meta = nativeSessions.find(sessionId)?.meta || null;
  if (!meta) return { status: 404, error: "session not found" };

  const cleaned = cleanLocalPath(rawPath);
  if (!cleaned) return { status: 400, error: "missing path" };

  const live = readLiveState(meta.sessionId);
  const cwd = meta.cwd || live?.cwd || "";
  const candidate = isAbsolute(cleaned) ? cleaned : cwd ? resolve(cwd, cleaned) : "";
  if (!candidate) return { status: 400, error: "cannot resolve relative path" };

  const ext = extname(candidate).toLowerCase();
  const mime = IMAGE_MIME[ext];
  if (!mime) return { status: 403, error: "仅允许访问常见图片格式" };

  let realTarget;
  try {
    realTarget = realpathSync(candidate);
  } catch {
    return { status: 404, error: "图片文件不存在或已清理" };
  }

  const realMime = IMAGE_MIME[extname(realTarget).toLowerCase()];
  if (!realMime) return { status: 403, error: "目标文件不是允许的图片格式" };

  let st;
  try {
    st = statSync(realTarget);
  } catch {
    return { status: 404, error: "图片文件不可读" };
  }
  if (!st.isFile()) return { status: 403, error: "目标不是普通文件" };
  if (st.size > MAX_IMAGE_BYTES) return { status: 413, error: "图片体积超过 25 MB 限制" };

  let allowed = false;
  if (cwd) {
    try {
      const realCwd = realpathSync(cwd);
      if (realTarget === realCwd || realTarget.startsWith(realCwd + sep)) allowed = true;
    } catch {}
  }
  if (!allowed) {
    const timeline = meta.readonlyNative ? await nativeSessions.detail(meta.sessionId) : loadSessionTimeline(meta, live);
    const refs = collectReferencedImagePaths(timeline, cwd);
    if (refs.has(realTarget) || refs.has(candidate)) allowed = true;
  }
  if (!allowed) return { status: 403, error: "禁止访问会话范围外的本地文件" };

  return { status: 200, filePath: realTarget, mime };
}

function sendJson(res, obj, status = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

function sendStatic(res, file, contentType, transform = null) {
  try {
    let body = readFileSync(join(__dirname, file), "utf8");
    if (transform) body = transform(body);
    res.writeHead(200, { "Content-Type": contentType, ...SECURITY_HEADERS });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end("Not Found");
  }
}

function isAllowedHost(req) {
  const host = String(req.headers.host || "").trim().toLowerCase();
  return ALLOWED_HOSTS.has(host);
}

function safeTokenMatch(provided) {
  const a = Buffer.from(String(provided || ""), "utf8");
  const b = Buffer.from(BRIDGE_TOKEN, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function verifyMutationAuth(req, res, { requireJson = false } = {}) {
  const origin = String(req.headers.origin || "").trim().toLowerCase();
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    sendJson(res, { ok: false, error: "拒绝跨站来源请求 (Origin mismatch)", code: "forbidden_origin" }, 403);
    return false;
  }
  const fetchSite = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    sendJson(res, { ok: false, error: "拒绝跨站请求 (Sec-Fetch-Site)", code: "forbidden_site" }, 403);
    return false;
  }
  if (!safeTokenMatch(req.headers["x-bridge-token"])) {
    sendJson(
      res,
      { ok: false, error: "鉴权令牌无效或服务已重启，请按 Cmd+R 刷新页面后重试", code: "invalid_token" },
      403
    );
    return false;
  }
  if (requireJson) {
    const ct = String(req.headers["content-type"] || "").toLowerCase();
    if (!ct.startsWith("application/json")) {
      sendJson(res, { ok: false, error: "仅接受 application/json 请求", code: "invalid_content_type" }, 415);
      return false;
    }
  }
  return true;
}

import { submitNewSessionCommand, submitSessionCommand } from "../core/session-commands.mjs";
import { createSessionStream } from "../core/session-stream.mjs";
const sessionStream = createSessionStream({ list: buildSessionsList, detail: buildSingleDetail });
const sessionSearch = createSessionSearch();
resumePendingDeletes();
for (const meta of Object.values(readSessionsIndex().sessions || {})) {
  if (canQueueSession(meta) && readQueuedMessages(meta.sessionId).length && !readSessionCommands(meta.sessionId).queuePaused) appendEvent(meta.sessionId, { type: "queue.paused", reason: "monitor-restarted" });
}
export const server = createServer(async (req, res) => {
  try {
  // Block DNS rebinding on every endpoint by strictly checking Host header
  if (!isAllowedHost(req)) {
    return sendJson(res, { ok: false, error: "拒绝非法 Host 请求头" }, 403);
  }

  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const p = url.pathname;

  if (startupRequests && req.method === "GET" && !startupRequests.has(p)) {
    startupRequests.add(p);
    const started = performance.now();
    res.once("finish", () => logStartupTiming("monitor.firstRequest", performance.now() - started, { path: p, status: res.statusCode }));
  }

  if (req.method === "GET" && (p === "/" || p === "/index.html")) {
    sessionSearch.start();
    return sendStatic(res, "index.html", "text/html; charset=utf-8", (html) =>
      html.replace("</head>", `  <meta name="bridge-token" content="${BRIDGE_TOKEN}" />\n</head>`)
    );
  }
  if (req.method === "GET" && ["/styles.css", "/phone-settings.css", "/composer-menus.css", "/turn-content.css", "/attachments.css", "/standalone.css", "/session-tools.css", "/vendor/xterm/xterm-6.0.0.css"].includes(p)) {
    return sendStatic(res, p.slice(1), "text/css; charset=utf-8");
  }
  if (req.method === "GET" && ["/app.js", "/phone-settings.js", "/vendor/qrcode.js", "/composer-menus.js", "/turn-content.js", "/vendor/prism.min.js", "/attachments.js", "/standalone-files.js", "/search-ui.js", "/turn-git.js", "/terminal-panel.js", "/vendor/xterm/xterm-6.0.0.js", "/vendor/xterm/addon-fit-0.11.0.js"].includes(p)) {
    return sendStatic(res, p.slice(1), "application/javascript; charset=utf-8");
  }
  if (req.method === "GET" && (p === "/favicon.png" || p === "/favicon.ico")) {
    try {
      const buf = readFileSync(join(__dirname, "favicon.png"));
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", ...SECURITY_HEADERS });
      return res.end(buf);
    } catch {
      res.writeHead(404);
      return res.end("Not Found");
    }
  }
  if (req.method === "GET" && p === "/api/health") {
    return sendJson(res, { ok: true, pid: process.pid, port: PORT, ...MONITOR_IDENTITY });
  }
  if (p === "/api/phone" && (req.method === "GET" || req.method === "POST")) {
    if (!verifyMutationAuth(req, res, { requireJson: req.method === "POST" })) return;
    return sendJson(res, req.method === "GET" ? mobile.snapshot() : await mobile.change(await readJsonBody(req, 4096)));
  }
  if (req.method === "POST" && p === "/api/turn-git") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    const result = await turnGitCommand(await readJsonBody(req));
    return sendJson(res, result, result.ok ? 200 : 400);
  }
  if (req.method === "POST" && p === "/api/terminal-panel") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    const body = await readJsonBody(req);
    if (body.action === "connect") return connectTerminalPanel(res, SECURITY_HEADERS);
    const result = await terminalPanelCommand(body, (sessionId) => {
      const meta = getSessionMeta(sessionId);
      if (meta) return meta.deletedUntil ? "" : meta.cwd || readLiveState(sessionId)?.cwd;
      return loadLegacyCodexMetas().find((item) => item.sessionId === sessionId)?.cwd || nativeSessions.find(sessionId)?.meta.cwd;
    });
    return sendJson(res, result);
  }
  if (req.method === "GET" && p === "/api/export-location") return sendJson(res, { ok: true, directory: exportDirectory() });
  if (req.method === "GET" && p === "/api/editors") {
    await loginShellEnv({ refresh: url.searchParams.get("refresh") === "1" }).catch(() => {});
    const installed = detectEditors();
    return sendJson(res, { ok: true, editors: installed.map(({ id, name }) => ({ id, name })), selected: defaultEditor(installed, readSettings().defaultEditor)?.id || "" });
  }
  if (req.method === "POST" && ["/api/diagnostics/export", "/api/session/export", "/api/export/reveal", "/api/editor/open", "/api/session-search"].includes(p)) {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    const body = await readJsonBody(req);
    if (p === "/api/session-search") return sendJson(res, { ok: true, ...await sessionSearch.search(String(body.query || "").trim()) });
    if (p === "/api/diagnostics/export") return sendJson(res, { ok: true, ...await exportDiagnostics(body, MONITOR_IDENTITY.version) });
    if (p === "/api/export/reveal") {
      if (typeof body.path !== "string" || !isAbsolute(body.path)) throw new Error("需要本地绝对路径");
      await revealExport(body.path);
      return sendJson(res, { ok: true });
    }
    const meta = getSessionMeta(body.sessionId) || findSessionByNativeId(body.sessionId);
    if (p === "/api/editor/open") {
      const cwd = meta?.cwd || readLiveState(meta?.sessionId || body.sessionId)?.cwd || loadLegacyCodexMetas().find(item => item.sessionId === body.sessionId)?.cwd || nativeSessions.find(body.sessionId)?.meta.cwd;
      const editor = defaultEditor(detectEditors(), readSettings().defaultEditor);
      if (!editor) return sendJson(res, { ok: false, code: "no_editor" }, 404);
      await openInEditor(editor, validateDirectoryPath(cwd), { file: body.file, line: body.line });
      return sendJson(res, { ok: true });
    }
    const detail = await buildSingleDetail(body.sessionId, { allTurns: true });
    if (!detail) return sendJson(res, { ok: false, error: "找不到会话" }, 404);
    return sendJson(res, { ok: true, ...await exportSession({ ...detail.session, attachmentCwds: meta?.attachmentCwds }, body, body) });
  }
  if (req.method === "GET" && p === "/api/quota") return sendJson(res, { ok: true, quotas: quotaReader.inspect() });
  if (p === "/api/attachments" && ["GET", "POST"].includes(req.method)) {
    if (req.method === "POST" && !verifyMutationAuth(req, res)) return;
    const sessionId = url.searchParams.get("sessionId");
    const session = sessionId ? getSessionMeta(sessionId) : null;
    if (sessionId && !session) return sendJson(res, { ok: false, error: "找不到会话" }, 404);
    if (req.method === "POST") {
      try { return sendJson(res, await uploadAttachment(req, url.searchParams, session), 201); }
      catch (error) {
        req.resume();
        return sendJson(res, { ok: false, error: error.message, size: error.size }, error.status || 400);
      }
    }
    const fetchSite = req.headers["sec-fetch-site"];
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return sendJson(res, { error: "拒绝跨站加载本地图片" }, 403);
    const image = attachmentImage(url.searchParams.get("path"), url.searchParams.get("mimeType"), session);
    if (!image) return sendJson(res, { error: "图片文件不存在或已清理" }, 404);
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": image.mimeType, "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'none'" });
    return createReadStream(image.filePath).on("error", () => res.destroy()).pipe(res);
  }
  if (req.method === "POST" && p === "/api/batch/cleanup") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try {
      const body = await readJsonBody(req, 4096);
      objectFields(body, ["batchId", "taskIndex", "force"], "清理请求");
      if (body.force !== undefined && typeof body.force !== "boolean") throw new Error("force 必须是布尔值");
      const result = cleanupBatchWorktree(body);
      return sendJson(res, result, result.ok ? 200 : 400);
    } catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "GET" && p === "/api/project-files") {
    try {
      const sessionId = url.searchParams.get("sessionId");
      const meta = sessionId ? getSessionMeta(sessionId) : null;
      if (sessionId && !meta) return sendJson(res, { ok: false, error: "找不到会话" }, 404);
      const cwd = meta ? meta.cwd || readLiveState(sessionId)?.cwd : validateDirectoryPath(url.searchParams.get("cwd"));
      return sendJson(res, { ok: true, files: await projectFiles(cwd, url.searchParams.get("q") || "") });
    } catch {
      return sendJson(res, { ok: false, error: "无法列出项目文件与文件夹" }, 400);
    }
  }
  if (req.method === "GET" && ["/api/sessions/checkpoint", "/api/sessions/restore-preview"].includes(p)) {
    try {
      const sessionId = url.searchParams.get("sessionId"), turnId = url.searchParams.get("turnId");
      if (!getSessionMeta(sessionId)) return sendJson(res, { ok: false, error: "找不到会话" }, 404);
      const result = p.endsWith("restore-preview") ? featurePreview(sessionId, url.searchParams.get("type") || "undo", turnId) : { ok: true, changes: await sessionCheckpoint(sessionId, turnId) };
      let safe = JSON.stringify(result);
      for (const secret of readSettings().customProviders.map((p) => p.apiKey).filter(Boolean)) safe = safe.split(secret).join("[REDACTED]");
      return sendJson(res, JSON.parse(safe));
    } catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "POST" && p === "/api/session/rename") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try {
      const body = await readJsonBody(req, 4096);
      objectFields(body, ["id", "title", "clientMessageId"], "重命名");
      const result = await submitSessionCommand({ sessionId: body.id, title: body.title, type: "session-rename", clientMessageId: body.clientMessageId }, { waitForDispatch: true });
      return sendJson(res, result, result.ok ? 200 : 400);
    } catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "GET" && p === "/api/stream") return sessionStream.connect(req, res, url.searchParams);
  if (req.method === "POST" && ["/api/sessions/command", "/api/reply", "/api/queue", "/api/queue/remove", "/api/interrupt"].includes(p)) {
    if (!verifyMutationAuth(req, res, { requireJson: p !== "/api/interrupt" })) return;
    try {
      const body = await readJsonBody(req, 42 * 1024 * 1024);
      objectFields(body, ["delegation", "title", "value", "location", "name", "initGit", "inPlace", "attachments", "start", "sessionId", "id", "clientMessageId", "type", "prompt", "targetId", "targetTurnId", "confirmed", "resume", "immediate", "queue", "approvalId", "decision", "answers", "retryOf", "retryTurnId", "choice", "questionTurnId", "customProviderId", "modelTier", "modelProfile", "fast", "taskMode", "isolation", "conflictPolicy", "taskIntent", "label", "roleLabel", "runId", "runTitle", "workflowStage", "permissionMode", "model", "effort", "readOnly", "fork"], "会话命令");
      const sessionId = body.sessionId || (p === "/api/queue/remove" ? undefined : body.id) || url.searchParams.get("id");
      const type = p === "/api/interrupt" ? "stop" : p === "/api/queue/remove" ? "queue-remove" : body.type || (body.resume ? "resume" : "send");
      if (!allowsPhoneCommand(req, type)) return sendJson(res, { ok: false, code: "forbidden_command" }, 403);
      if (body.start) {
        const start = validateStartRequest({ ...body.start, sessionId, clientMessageId: body.clientMessageId });
        if (body.delegation) start.delegation = body.delegation;
        const result = await submitNewSessionCommand(start);
        return sendJson(res, result, result.ok ? 202 : 400);
      }
      const result = await submitSessionCommand({ ...body, sessionId, type, targetId: body.targetId || (p === "/api/queue/remove" ? body.id : undefined) }, { waitForDispatch: p !== "/api/sessions/command" || type.startsWith("session-") || ["notification-claim", "project-convert"].includes(type) });
      if (result.ok && type === "session-delete") await closeSessionTerminals(result.sessionId || sessionId);
      return sendJson(res, result, result.ok ? p === "/api/sessions/command" ? 202 : 200 : result.conflict ? 409 : 400);
    } catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "GET" && p === "/api/status") {
    const masterSessionId = url.searchParams.get("masterSessionId") || "";
    const snap = buildSessionsList({
      masterSessionId,
      scope: masterSessionId ? "current" : "all",
      source: "bridge",
    });
    const list = Array.isArray(snap.sessions) ? snap.sessions : [];
    const pickPriority = (s) => {
      if (s.status === "waiting_input" && s.questionInfo?.riskLevel === "high") return 0;
      if (["running", "starting", "interrupting"].includes(s.status)) return 1;
      if (s.status === "waiting_input") return 2;
      return 3;
    };
    const sorted = [...list].sort(
      (a, b) => pickPriority(a) - pickPriority(b) || (b.updatedAtMs || 0) - (a.updatedAtMs || 0)
    );
    const top = sorted[0] || null;
    return sendJson(res, {
      running: snap.runningCount,
      waitingHigh: snap.waitingHighCount,
      total: snap.totalCount,
      latestSessionId: top?.sessionId || "",
      latestTitle: top?.title || "",
      latestStatus: top?.status || "",
      latestProvider: top?.provider || "",
      sessions: sorted.slice(0, 5).map((s) => ({
        sessionId: s.sessionId,
        title: s.title || "",
        status: s.status || "",
        provider: s.provider || "",
        riskLevel: s.questionInfo?.riskLevel || "",
      })),
    });
  }
  if (req.method === "GET" && p === "/api/sessions") {
    const masterSessionId = url.searchParams.get("masterSessionId") || "";
    const scope = url.searchParams.get("scope") || (masterSessionId ? "current" : "all");
    const provider = url.searchParams.get("provider") || "all";
    const caller = url.searchParams.get("caller") || "all";
    const statusFilter = url.searchParams.get("status") || "all";
    const etag = url.searchParams.get("etag") || "";
    const source = url.searchParams.get("source") || "all";
    if (!["all", "bridge", "native"].includes(source)) return sendJson(res, { error: "无效的 source" }, 400);
    await supersedeWaitingSessions(masterSessionId);
    const snap = buildSessionsList({ masterSessionId, scope, provider, caller, statusFilter, source, includeWorkspace: url.searchParams.get("workspace") === "1" });
    if (etag && etag === snap.etag) {
      return sendJson(res, { unchanged: true, etag: snap.etag });
    }
    return sendJson(res, snap);
  }
  if (req.method === "POST" && ["/api/run/complete", "/api/run/reopen"].includes(p)) {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    const body = await readJsonBody(req, 4096);
    objectFields(body, ["runId"], "任务操作");
    if (typeof body.runId !== "string" || !body.runId.trim()) throw Error("缺少 runId");
    const result = changeRun(body.runId, { by: "user", reopening: p === "/api/run/reopen" });
    return sendJson(res, result, result.ok ? 200 : 404);
  }
  if (req.method === "GET" && p === "/api/session") {
    const id = (url.searchParams.get("id") || "").trim();
    const etag = url.searchParams.get("etag") || "";
    if (!id) return sendJson(res, { error: "missing id" }, 400);
    const det = await buildSingleDetail(id, { turnId: url.searchParams.get("turnId") || "", fullTurn: url.searchParams.get("fullTurn") === "1" });
    if (!det) return sendJson(res, { error: "not found" }, 404);
    if (etag && etag === det.etag) {
      return sendJson(res, { sessionId: det.sessionId, unchanged: true, etag: det.etag });
    }
    return sendJson(res, det);
  }
  if (req.method === "GET" && p === "/api/native-image") {
    const fetchSite = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return sendJson(res, { error: "拒绝跨站加载本地图片" }, 403);
    const id = url.searchParams.get("sessionId") || "";
    const uuid = url.searchParams.get("uuid") || "";
    const idx = url.searchParams.get("idx") || "";
    const image = await nativeSessions.readImage(id, uuid, idx);
    if (image.status !== 200) return sendJson(res, { ok: false, error: image.error }, image.status);
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": image.mime, "Content-Length": image.body.length, "Cache-Control": "private, max-age=300" });
    return res.end(image.body);
  }
  if (req.method === "GET" && p === "/api/image") {
    const fetchSite = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      return sendJson(res, { ok: false, error: "拒绝跨站加载本地图片" }, 403);
    }
    const sid = (url.searchParams.get("sessionId") || "").trim();
    const imgPath = (url.searchParams.get("path") || "").trim();
    if (!sid || !imgPath) return sendJson(res, { ok: false, error: "缺少 sessionId 或 path" }, 400);
    const r = await resolveAllowedSessionImage(sid, imgPath);
    if (r.status !== 200) return sendJson(res, { ok: false, error: r.error }, r.status);
    try {
      const buf = readFileSync(r.filePath);
      res.writeHead(200, {
        "Content-Type": r.mime,
        "Content-Length": buf.length,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(buf);
    } catch {
      return sendJson(res, { ok: false, error: "读取图片失败" }, 500);
    }
    return;
  }
  if (req.method === "GET" && p === "/api/logs") {
    const id = (url.searchParams.get("id") || "").trim();
    if (!id) return sendJson(res, { error: "missing id" }, 400);
    const meta = getSessionMeta(id) || findSessionByNativeId(id);
    const lp = meta ? logPath(meta.sessionId) : logPath(id);
    const tail = readTailFile(lp);
    return sendJson(res, {
      ok: true,
      path: lp,
      exists: tail.exists,
      sizeBytes: tail.sizeBytes,
      content: tail.exists ? tail.content : "（暂无 worker 原始日志；旧桥历史会话的原始记录位于 ~/.codex/sessions/）",
    });
  }
  if (req.method === "GET" && p === "/api/batch") {
    const id = (url.searchParams.get("id") || "").trim();
    if (!id) return sendJson(res, { error: "missing id" }, 400);
    const info = buildBatchInfo(id);
    if (!info) return sendJson(res, { error: "not found" }, 404);
    return sendJson(res, { ok: true, batch: info });
  }
  if (req.method === "GET" && p === "/api/project-info") return sendJson(res, projectInfo(url.searchParams.get("cwd") || ""));
  if (req.method === "GET" && p === "/api/bridge-info") {
    const idx = readSessionsIndex();
    let batchCount = 0;
    try { batchCount = readdirSync(BATCHES_DIR).filter((f) => f.endsWith(".json")).length; } catch {}
    return sendJson(res, {
      ok: true,
      port: PORT,
      pid: process.pid,
      appRoot: APP_ROOT,
      dataRoot: DATA_ROOT,
      codexHome: BRIDGE_CODEX_HOME,
      nodePath: process.env.CLEF_NODE_PATH || process.execPath,
      nodeVersion: process.versions.node,
      gitAvailable: Boolean(gitExecutable()),
      sessionsCount: Object.keys(idx.sessions || {}).length,
      batchesCount: batchCount,
      authHardened: true,
      capabilities: Object.fromEntries(PROVIDER_IDS.map((id) => [id, Object.values(idx.sessions || {}).find((s) => s.provider === id && s.host?.status === "resident")?.capabilities || getDescriptor(id).capabilities])),
    });
  }
  if (req.method === "GET" && p === "/api/updater") {
    return sendJson(res, { ok: true, updater: updater.getStatus() });
  }
  if (req.method === "POST" && p === "/api/updater/check") {
    if (!verifyMutationAuth(req, res)) return;
    try {
      const data = await updater.checkForUpdates({ force: true });
      return sendJson(res, { ok: true, updater: data });
    } catch (error) {
      return sendJson(res, { ok: false, error: error.message }, 400);
    }
  }
  if (req.method === "POST" && p === "/api/updater/apply") {
    if (!verifyMutationAuth(req, res)) return;
    try {
      const result = await updater.applyUpdate({ relaunchApp: true });
      return sendJson(res, result, result.ok ? 200 : 409);
    } catch (error) {
      return sendJson(res, { ok: false, error: error.message }, 400);
    }
  }
  if (req.method === "POST" && p === "/api/terminal-command") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try { return sendJson(res, await terminalCommand(await readJsonBody(req))); }
    catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "GET" && p === "/api/cli-auth") {
    try {
      const provider = (url.searchParams.get("provider") || "").trim();
      const force = url.searchParams.get("force") === "1" || url.searchParams.get("force") === "true";
      const all = url.searchParams.get("all") === "1";
      const shellEnv = force ? loginShellEnv({ refresh: true }) : undefined;
      if (force) { await shellEnv.catch(() => {}); resetGitCache(); cliAuth.clearCache(provider); resetIntegrationCache(); }
      const data = await cliAuth.inspect({ provider, force, all, shellEnv });
      for (const [id, auth] of Object.entries(data.auth)) {
        const transport = persistentTransport(id, auth.version);
        data.auth[id] = { ...auth, transport: transport || "exec", imagePrompts: nativeCapabilities(getDescriptor(id), transport).imagePrompts };
      }
      return sendJson(res, { ok: true, ...data });
    } catch (error) {
      return sendJson(res, { ok: false, error: error.message }, 400);
    }
  }
  if ((req.method === "GET" && p === "/api/models") || (req.method === "POST" && p === "/api/models/refresh")) {
    const refresh = req.method === "POST";
    if (refresh && !verifyMutationAuth(req, res, { requireJson: true })) return;
    try {
      const options = refresh ? await readJsonBody(req, 4096) : Object.fromEntries(url.searchParams);
      objectFields(options, ["provider", "customProviderId", "cwd"], "模型请求");
      if (options.cwd) options.cwd = validateDirectoryPath(options.cwd, { allowEmpty: false });
      await loginShellEnv().catch(() => {});
      for (const value of Object.values(options)) if (typeof value !== "string") throw new Error("模型请求参数必须是字符串");
      return sendJson(res, { ok: true, ...(refresh ? await modelCatalog.refresh(options) : modelCatalog.get(options)) });
    } catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "POST" && ["/api/provider/test", "/api/provider/models"].includes(p)) {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try {
      const body = await readJsonBody(req);
      objectFields(body, ["provider"], "服务商请求");
      const settings = readSettings();
      const input = validateSettingsUpdate({ customProviders: [body.provider] }, settings).customProviders[0];
      const previous = settings.customProviders.find((entry) => entry.id === input.id);
      const config = { ...previous, ...input, id: input.id || "draft", runMode: input.runMode || "cli",
        apiKey: input.apiKey || previous?.apiKey || "", modelProfiles: normalizeModelProfiles({ ...previous, ...input }) };
      if (p.endsWith("/test")) {
        const result = await testProviderConnection(config);
        return sendJson(res, result, result.ok ? 200 : 400);
      }
      const catalog = createModelCatalog({ settingsReader: () => ({ ...settings, customProviders: [config] }) });
      const result = await catalog.refresh({ customProviderId: config.id });
      const entry = result.catalog[config.id];
      const directoryIds = new Set(entry.directoryModelIds || []);
      return sendJson(res, { ok: !entry.error, models: entry.models.filter(m => directoryIds.has(m.id)), error: entry.error }, entry.error ? 400 : 200);
    } catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "POST" && p === "/api/proxy-test") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try {
      const body = await readJsonBody(req, 4096);
      objectFields(body, ["proxyGuard"], "代理测试");
      const guard = validateProxyGuard(body.proxyGuard);
      const { env: _env, ...result } = await checkClaudeProxyGuard({ ...guard, enabled: true }, { testRegion: true });
      return sendJson(res, result);
    } catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "GET" && p === "/api/providers") {
    return sendJson(res, providersPayload());
  }
  if (req.method === "POST" && p === "/api/providers/enable") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try { const result = await providerInstaller.enable(await readJsonBody(req, 4096)); return sendJson(res, result, result.ok ? 200 : 409); }
    catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "GET" && p === "/api/providers/latest") {
    try { return sendJson(res, { ok: true, latest: await providerInstaller.latest(url.searchParams.get("provider")) }); }
    catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "GET" && p === "/api/providers/tasks") return sendJson(res, { ok: true, tasks: providerInstaller.list() });
  if (req.method === "POST" && ["/api/providers/install-plan", "/api/providers/install", "/api/providers/install-cancel"].includes(p)) {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try {
      const body = await readJsonBody(req, 4096);
      if (p.endsWith("install-plan")) return sendJson(res, { ok: true, plan: await providerInstaller.plan(body) });
      if (p.endsWith("install-cancel")) { objectFields(body, ["id"], "安装任务"); return sendJson(res, { ok: true, task: providerInstaller.cancel(body.id) }); }
      return sendJson(res, { ok: true, task: await providerInstaller.start(body) });
    } catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "GET" && p === "/api/settings") {
    return sendJson(res, settingsPayload(readSettings()));
  }
  if (req.method === "POST" && p === "/api/settings") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try {
      const patch = validateSettingsUpdate(await readJsonBody(req));
      for (const [id, profile] of Object.entries(patch.providers || {})) if (profile.enabled === true && !readSettings().providers[id].enabled) {
        const result = await providerInstaller.checkEnable(id);
        if (!result.ok) return sendJson(res, result, 409);
      }
      const settings = writeSettings(patch);
      mobile.saveSettings(settings);
      for (const entry of Object.values(hosts())) {
        const custom = settings.customProviders.find((p) => p.id === getSessionMeta(entry.sessionId)?.customProviderId);
        if (!settings.residentSessions.enabled || custom?.residentSession === false) hostControl(entry.sessionId, { type: "shutdown" });
      }
      syncAgentSkill();
      resetIntegrationCache();
      cliAuth.clearCache();
      return sendJson(res, settingsPayload(settings));
    } catch (e) {
      return sendJson(res, { ok: false, error: String(e.message || e) }, 400);
    }
  }
  if (req.method === "GET" && p === "/api/integrations") {
    return sendJson(res, getIntegrations(url.searchParams.get("all") === "1"));
  }
  if (req.method === "POST" && p === "/api/integrations/toggle") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    const body = await readJsonBody(req, 4096);
    if (!body || Array.isArray(body) || typeof body !== "object" || Object.keys(body).some((k) => !["target", "enabled"].includes(k)) ||
      !PROVIDER_IDS.includes(body.target) || typeof body.enabled !== "boolean") {
      return sendJson(res, { ok: false, error: "仅接受 target 与布尔 enabled" }, 400);
    }
    try { return sendJson(res, await toggleIntegration(body.target, body.enabled)); }
    catch (e) { return sendJson(res, { ok: false, error: e.message, state: getIntegrations() }, 400); }
  }
  if (req.method === "POST" && ["/api/session/promote-worktree", "/api/session/cleanup-worktree", "/api/session/discard-worktree", "/api/session/merge-worktree"].includes(p)) {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    const body = await readJsonBody(req, 4096);
    objectFields(body, p.endsWith("promote-worktree") ? ["sessionId"] : p.endsWith("merge-worktree") ? ["sessionId", "confirm"] : ["sessionId", "force"], "worktree 请求");
    if (typeof body.sessionId !== "string" || (body.force !== undefined && typeof body.force !== "boolean") || (body.confirm !== undefined && typeof body.confirm !== "boolean")) return sendJson(res, { ok: false, error: "会话或确认参数无效" }, 400);
    const result = p.endsWith("promote-worktree") ? await promoteQueuedToWorktree(body.sessionId) : p.endsWith("merge-worktree") ? mergeSessionWorktree(body) : cleanupSessionWorktree(body);
    return sendJson(res, result, result.ok ? 200 : 400);
  }
  if (req.method === "POST" && p === "/api/session/resolve-waiting") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try {
      const body = await readJsonBody(req, 4096);
      objectFields(body, ["sessionId"], "待确认结案请求");
      if (typeof body.sessionId !== "string" || !body.sessionId.trim()) throw new Error("sessionId 无效");
      const result = await resolveWaitingSession(body.sessionId);
      return sendJson(res, result, result.ok ? 200 : 400);
    } catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "POST" && p === "/api/start") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try {
      const body = validateStartRequest(await readJsonBody(req, 42 * 1024 * 1024));
      const result = await submitNewSessionCommand(body, { waitForDispatch: true });
      return sendJson(res, result, result.ok ? 200 : 400);
    } catch (e) {
      return sendJson(res, { ok: false, error: String(e.message || e) }, 400);
    }
  }
  if (req.method === "POST" && p === "/api/clear-history") {
    if (!verifyMutationAuth(req, res)) return;
    const idx = readSessionsIndex();
    const bridge = Object.values(idx.sessions || {}).map((m) => buildSessionRecord(m));
    const legacy = loadLegacyCodexMetas().map((m) => buildSessionRecord(m));
    const isActiveRow = activeRowFilter([...bridge, ...legacy]);
    let clearedCount = 0;
    for (const rec of bridge.sort((a, b) => Number(Boolean(a.external)) - Number(Boolean(b.external)))) {
      if (isActiveRow(rec) || activeDescendants(rec.sessionId).length) continue;
      if (!rec.external && !await shutdownSessionHost(rec.sessionId)) continue;
      if (deleteBridgeSession(rec.sessionId)) { if (!rec.external) await closeSessionTerminals(rec.sessionId); if (hosts()[rec.sessionId]) forgetSessionHost(rec.sessionId); clearedCount += 1; }
    }
    for (const rec of legacy) {
      if (isActiveRow(rec)) continue;
      hideLegacySession(rec.sessionId);
      await closeSessionTerminals(rec.sessionId);
      clearedCount += 1;
    }
    return sendJson(res, { ok: true, clearedCount });
  }
  if (req.method === "POST" && p === "/api/dispatch-budget") {
    if (!verifyMutationAuth(req, res, { requireJson: true })) return;
    try {
      const body = await readJsonBody(req, 4096);
      objectFields(body, ["sessionId"], "追加派发额度请求");
      if (typeof body.sessionId !== "string" || !body.sessionId.trim()) throw new Error("sessionId 无效");
      const meta = getSessionMeta(body.sessionId);
      if (!meta) return sendJson(res, { ok: false, error: "找不到会话" }, 404);
      if (isDispatchMaster(meta)) return sendJson(res, { ok: false, error: "请选择需要追加额度的 Worker 子树" }, 400);
      const r = addDispatchBudget(dispatchRootId(meta));
      return sendJson(res, r, r.ok ? 200 : 400);
    } catch (error) { return sendJson(res, { ok: false, error: error.message }, 400); }
  }
  if (req.method === "POST" && p === "/api/delete") {
    if (!verifyMutationAuth(req, res)) return;
    const id = (url.searchParams.get("id") || "").trim();
    if (!id) return sendJson(res, { error: "missing id" }, 400);
    const meta = getSessionMeta(id) || findSessionByNativeId(id);
    if (meta) {
      if (hasPendingWorktree(meta)) return sendJson(res, { ok: false, error: "请先合并或放弃工作树，再删除会话。" }, 409);
      const rec = buildSessionRecord(meta, { includeDetail: false });
      if (["queued", "running", "starting", "interrupting"].includes(rec.status)) {
        return sendJson(res, { ok: false, error: "运行中的会话不可删除，请先等待结束或手动终止。" }, 409);
      }
      if (activeDescendants(meta.sessionId).length) return sendJson(res, { ok: false, error: "会话仍有活动子会话，请先结束子树再删除。" }, 409);
      const result = await submitSessionCommand({ sessionId: meta.sessionId, type: "session-delete" }, { waitForDispatch: true });
      if (result.ok) await closeSessionTerminals(meta.sessionId);
      return sendJson(res, { ...result, deleted: meta.sessionId, legacy: false }, result.ok ? 200 : 409);
    }
    const legacyMeta = loadLegacyCodexMetas().find((m) => m.sessionId === id);
    if (legacyMeta) {
      const rec = buildSessionRecord(legacyMeta, { includeDetail: false });
      if (["queued", "running", "starting", "interrupting"].includes(rec.status)) {
        return sendJson(res, { ok: false, error: "运行中的会话不可删除，请先等待结束。" }, 409);
      }
    }
    const nativeMeta = legacyMeta ? null : nativeSessions.find(id)?.meta;
    if (!legacyMeta && !nativeMeta) return sendJson(res, { ok: false, error: "会话不存在" }, 404);
    hideLegacySession(id);
    await closeSessionTerminals(id);
    return sendJson(res, { ok: true, deleted: id, legacy: Boolean(legacyMeta), readonlyNative: Boolean(nativeMeta) });
  }

  res.writeHead(404);
  res.end("Not Found");
  } catch (error) {
    if (!res.headersSent && !res.destroyed) sendJson(res, { ok: false, error: String(error.message || error) }, 400);
    else if (!res.writableEnded) res.end();
  }
});

const mobile = createMobileServer({ server, host: `${HOST}:${PORT}`, bridgeToken: BRIDGE_TOKEN, readJsonBody, sendJson });
server.on("close", () => { void sessionSearch.close(); });
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    // Another monitor instance is already serving this port; exit cleanly.
    process.exit(0);
  }
  console.error(`[${new Date().toISOString()}] [clef monitor] server error: ${err.message}`);
  process.exit(1);
});

const MONITOR_PID_FILE = join(STATE_DIR, PORT === 43917 ? "monitor.pid" : `monitor-${PORT}.pid`);

function cleanupPidFile() {
  try {
    if (existsSync(MONITOR_PID_FILE) && Number(readFileSync(MONITOR_PID_FILE, "utf8").trim()) === process.pid) {
      rmSync(MONITOR_PID_FILE, { force: true });
    }
  } catch {}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) server.listen(PORT, HOST, () => {
  if (Object.values(hosts()).some((entry) => !entry.requestedClose || entry.status === "terminal")) ensureHostSupervisor();
  try {
    mkdirSync(dirname(MONITOR_PID_FILE), { recursive: true });
    writeFileSync(MONITOR_PID_FILE, String(process.pid) + "\n", "utf8");
  } catch {}
  process.on("exit", cleanupPidFile);
  process.on("SIGTERM", () => { cleanupPidFile(); process.exit(0); });
  process.on("SIGINT", () => { cleanupPidFile(); process.exit(0); });
  updater.startBackgroundChecks();
  console.log(`[${new Date().toISOString()}] [clef monitor] listening on http://${HOST}:${PORT} (pid=${process.pid})`);
});
