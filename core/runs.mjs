import {
  RUNS_FILE, appendEvent, atomicWriteJson, batchPath, eventsPath, formatWorkerTitle, getSessionMeta,
  hasPendingWorktree, isTurnActive, isWorkerSession, parseBridgeEventsIncremental, readJsonSafe,
  readLiveState, readSessionsIndex, sessionChanges, upsertSessionMeta, withDirLock,
} from "./store.mjs";

// Delivery receipts start with the first run record; turns that returned earlier were already read the old way.
const LEGACY_FILE = RUNS_FILE.replace(/\.json$/, "-receipts-since.json");
function receiptsSinceMs() {
  let ms = readJsonSafe(LEGACY_FILE, null)?.ms;
  if (!ms) atomicWriteJson(LEGACY_FILE, { ms: ms = Date.now() });
  return ms;
}

const activeStatuses = ["starting", "queued", "running", "interrupting"];
const returnedStatuses = ["completed", "waiting_input", "interrupted", "failed"];

function editRuns(edit) {
  let changed = false;
  const result = withDirLock(RUNS_FILE, () => {
    const runs = Object.assign(Object.create(null), readJsonSafe(RUNS_FILE, {}));
    const before = JSON.stringify(runs);
    const value = edit(runs);
    changed = JSON.stringify(runs) !== before;
    if (changed) atomicWriteJson(RUNS_FILE, runs);
    return value;
  });
  if (changed) sessionChanges.emit("change");
  return result;
}

function reopen(run, now) {
  Object.assign(run, { status: "running", completedAtMs: null, completedBy: null, summary: "", reopenedAtMs: now, updatedAtMs: now });
}

function addMember(runs, { runId, masterSessionId, sessionId, turnId, startedAtMs, runTitle, roleLabel, title, prompt, batchId, taskIndex }, dispatch = false) {
  const run = runs[runId] ||= {
    runId, masterSessionId, title: "", status: "running", createdAtMs: startedAtMs, updatedAtMs: startedAtMs,
    completedAtMs: null, completedBy: null, summary: "", reopenedAtMs: null, members: {}, titleRank: -1,
  };
  if (run.masterSessionId !== masterSessionId) {
    if (dispatch) throw Error("该 run_id 已归属其他主会话");
    return;
  }
  const rank = runTitle ? 2 : roleLabel ? 1 : 0;
  if (rank > run.titleRank) {
    run.title = runTitle || roleLabel || title || formatWorkerTitle("", prompt);
    run.titleRank = rank;
  }
  run.createdAtMs = Math.min(run.createdAtMs, startedAtMs);
  const previous = Object.hasOwn(run.members, sessionId) ? run.members[sessionId] : null;
  if (previous && (previous.turnId === turnId || previous.startedAtMs > startedAtMs)) return;
  run.members = { ...run.members, [sessionId]: { turnId, startedAtMs, batchId, taskIndex } };
  if (run.completedAtMs && (dispatch || startedAtMs > run.completedAtMs)) reopen(run, dispatch ? Date.now() : startedAtMs);
  run.updatedAtMs = Math.max(run.updatedAtMs, startedAtMs);
}

export function registerRunTurn(job, startedAtMs, publish) {
  if (!job.runId || !job.masterSessionId || job.sessionId === job.masterSessionId) return publish();
  return editRuns((runs) => {
    if (!Object.keys(runs).length) reconcileRuns(runs);
    addMember(runs, { ...job, startedAtMs }, true);
    return publish();
  });
}

function runJournal(sessionId) {
  const file = eventsPath(sessionId);
  const old = parseBridgeEventsIncremental(`${file}.old`, "", { allTurns: true });
  const current = parseBridgeEventsIncremental(file, "", { allTurns: true });
  return {
    turns: new Map([...old.turns, ...current.turns].map((turn) => [turn.turnId, turn])),
    deliveries: new Map([...(old.resultDeliveries || []), ...(current.resultDeliveries || [])]),
  };
}

function projectRun(run, sessions, journals, batches, legacyBeforeMs) {
  const members = Object.entries(run.members).map(([sessionId, member]) => {
    const meta = sessions[sessionId];
    const journal = journals.get(sessionId);
    const turn = journal?.turns.get(member.turnId);
    const live = readLiveState(sessionId);
    const matchesLive = live?.turnId === member.turnId;
    const current = matchesLive || meta?.activeTurnId === member.turnId || (!meta?.activeTurnId && meta?.runId === run.runId);
    let task;
    if (member.batchId) {
      if (!batches.has(member.batchId)) batches.set(member.batchId, readJsonSafe(batchPath(member.batchId), null));
      task = batches.get(member.batchId)?.tasks[member.taskIndex];
    }
    let status = turn?.completedAtMs ? turn.status : (matchesLive ? live.status : current ? meta?.status : task?.state) || turn?.status || member.status;
    const question = (matchesLive ? live.questionInfo : current ? meta?.questionInfo : null) || turn?.questionInfo;
    if (task?.state === "failed" || activeStatuses.includes(status) && status !== "queued" && current &&
        !isTurnActive(matchesLive ? live : null, meta).active) status = "failed";
    const busy = activeStatuses.includes(status) || (status === "waiting_input" && question?.nativeInteraction);
    if (returnedStatuses.includes(status) && !question?.nativeInteraction) member.status = status;
    const completedAtMs = turn?.completedAtMs || (matchesLive ? live.completedAtMs : 0) || 0;
    const deliveredAtMs = journal?.deliveries.get(member.turnId) || member.deliveredAtMs ||
      (returnedStatuses.includes(status) && completedAtMs && completedAtMs < legacyBeforeMs ? completedAtMs : 0);
    if (deliveredAtMs) member.deliveredAtMs = deliveredAtMs;
    return { status, archived: meta?.archived || (!meta && !activeStatuses.includes(task?.state)),
      attention: status === "failed" || (status === "waiting_input" && question?.riskLevel === "high") || (!busy && hasPendingWorktree(meta)),
      deliveredAtMs, completedAtMs };
  });
  let status = "running";
  if (sessions[run.masterSessionId]?.archived || members.every((member) => member.archived)) status = "archived";
  else if (run.completedAtMs) status = "done";
  else if (members.some((member) => member.attention)) status = "attention";
  else if (members.every((member) => ["completed", "interrupted"].includes(member.status) && member.deliveredAtMs) &&
      members.some((member) => member.deliveredAtMs > (run.reopenedAtMs || 0))) {
    status = "done";
    run.completedAtMs = Math.max(...members.map((member) => member.deliveredAtMs || 0));
    run.completedBy = "delivered";
  }
  run.status = status;
  for (const member of members) run.updatedAtMs = Math.max(run.updatedAtMs, member.completedAtMs, member.deliveredAtMs);
}

function reconcileRuns(runs) {
  const sessions = readSessionsIndex().sessions;
  const journals = new Map(), batches = new Map(), historical = [];
  for (const meta of Object.values(sessions)) {
    if (!isWorkerSession(meta) || !meta.runId) continue;
    const journal = runJournal(meta.sessionId);
    journals.set(meta.sessionId, journal);
    for (const turn of journal.turns.values()) {
      if (!turn.runId || turn.queued || turn.turnId.startsWith("fork-")) continue;
      historical.push({ ...turn, sessionId: meta.sessionId, masterSessionId: turn.masterSessionId || meta.masterSessionId,
        roleLabel: turn.roleLabel || turn.label, prompt: turn.userMessage });
    }
    const live = readLiveState(meta.sessionId);
    const turnId = meta.activeTurnId || live?.turnId || [...journal.turns.keys()].at(-1) || "";
    historical.push({ ...meta, turnId, startedAtMs: meta.turnStartedAtMs || journal.turns.get(turnId)?.startedAtMs || meta.createdAtMs });
  }
  historical.sort((a, b) => a.startedAtMs - b.startedAtMs);
  for (const member of historical) if (member.masterSessionId) addMember(runs, member);
  const legacyBeforeMs = receiptsSinceMs();
  for (const run of Object.values(runs)) projectRun(run, sessions, journals, batches, legacyBeforeMs);
  return (run) => projectRun(run, sessions, journals, batches, legacyBeforeMs);
}

function publicRun({ members, titleRank, ...run }) {
  return { ...run, sessionIds: Object.keys(members) };
}

export function listRuns() {
  return editRuns((runs) => {
    reconcileRuns(runs);
    return Object.values(runs).sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.runId.localeCompare(b.runId)).map(publicRun);
  });
}

export function changeRun(runId, { by, summary, canFinish, reopening = false } = {}) {
  return editRuns((runs) => {
    const refresh = reconcileRuns(runs);
    const run = runs[runId];
    if (!run) return { ok: false, code: "run_not_found", error: "任务不存在" };
    if (canFinish && !canFinish(run.masterSessionId)) return { ok: false, code: "forbidden_run", error: "只能结束自己主会话下的任务" };
    const now = Date.now();
    if (reopening) {
      if (run.completedAtMs) reopen(run, now);
    } else {
      if (!run.completedAtMs) Object.assign(run, { completedAtMs: now, completedBy: by, updatedAtMs: now });
      if (summary !== undefined && run.summary !== summary) Object.assign(run, { summary, updatedAtMs: now });
    }
    refresh(run);
    return { ok: true, run: publicRun(run) };
  });
}

export function isReturnedResult({ status, questionInfo } = {}) {
  return returnedStatuses.includes(status) && !questionInfo?.nativeInteraction;
}

/** Receipts are written only by callers that are returning the identified turn. */
export function recordTurnDeliveries(results, canReceive = () => true) {
  let hasRun = false;
  for (const { sessionId, turnId } of results.filter(isReturnedResult)) {
    if (!sessionId || !turnId) continue;
    const meta = getSessionMeta(sessionId);
    if (!isWorkerSession(meta)) continue;
    withDirLock(`${eventsPath(sessionId)}.delivery`, () => {
      const journal = runJournal(sessionId);
      const turn = journal.turns.get(turnId);
      if (!canReceive(meta, turn)) return;
      let deliveredAtMs = journal.deliveries.get(turnId);
      if (!deliveredAtMs) {
        deliveredAtMs = Date.now();
        appendEvent(sessionId, { type: "turn.result_delivered", turnId, ts: deliveredAtMs });
      }
      if ((getSessionMeta(sessionId)?.readAtMs || 0) < deliveredAtMs) upsertSessionMeta(sessionId, { readAtMs: deliveredAtMs });
      hasRun ||= Boolean(turn?.runId || meta.runId);
    });
  }
  if (hasRun) listRuns();
}
