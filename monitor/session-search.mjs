import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readdirSync, statSync, watch } from "node:fs";
import { join } from "node:path";
import { setImmediate as yieldToEvents } from "node:timers/promises";
import { isMainThread, parentPort, Worker } from "node:worker_threads";
import { EVENTS_DIR, STATE_DIR, eventsPath, parseBridgeEventsIncremental } from "../core/store.mjs";

const indexPath = join(STATE_DIR, "conversation-search.sqlite");
const journalId = name => name?.match(/^(.+)\.jsonl(?:\.old)?$/)?.[1];
const journalIds = () => new Set(readdirSync(EVENTS_DIR).map(journalId).filter(Boolean));

function turnRows(sessionId) {
  const { turns } = parseBridgeEventsIncremental(eventsPath(sessionId), "", { allTurns: true, fullContent: true });
  return turns.filter(turn => !turn.hidden && !turn.queued && !turn.supersededBy && turn.status !== "removed").map(turn => {
    const steps = turn.steps || [];
    const prompt = [turn.originalPrompt || turn.userMessage, ...steps.filter(step => step.kind === "userReply").map(step => step.detail),
      ...(turn.injections || []).filter(item => !item.supersededBy).map(item => item.text)].filter(Boolean).join("\n");
    const reply = [...new Set([turn.finalMessage || turn.latestMessage, ...steps.filter(step => step.kind === "agentMessage").map(step => step.detail)])].filter(Boolean).join("\n");
    const tool = steps.map(step => {
      const output = step.outputPreview || step.toolInput?.output;
      return typeof output === "string" ? output : output == null ? "" : JSON.stringify(output);
    }).filter(Boolean).join("\n");
    return { sessionId, turnId: turn.turnId, number: turn.index, at: turn.startedAtMs, prompt, reply, tool };
  });
}

function journalStamp(sessionId) {
  const file = eventsPath(sessionId);
  return [file, `${file}.old`].map(path => {
    const stat = statSync(path, { throwIfNoEntry: false });
    return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : "";
  }).filter(Boolean).join("|");
}

async function openIndex() {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch { return null; }
  const db = new DatabaseSync(":memory:");
  try { db.exec("CREATE VIRTUAL TABLE supported USING fts5(body, tokenize='trigram')"); }
  catch { return null; }
  finally { db.close(); }

  closeSync(openSync(indexPath, "a", 0o600));
  const index = new DatabaseSync(indexPath);
  index.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS sessions (sessionId TEXT PRIMARY KEY, stamp TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS turns (
      id INTEGER PRIMARY KEY, sessionId TEXT NOT NULL, turnId TEXT NOT NULL,
      number INTEGER NOT NULL, at INTEGER NOT NULL, stamp TEXT NOT NULL, UNIQUE (sessionId, turnId)
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS bodies USING fts5(prompt, reply, tool, tokenize='trigram');
  `);
  return index;
}

function updateIndex(db, sessionId) {
  const stamp = journalStamp(sessionId);
  if ((db.prepare("SELECT stamp FROM sessions WHERE sessionId = ?").get(sessionId)?.stamp || "") === stamp) return;
  const rows = stamp ? turnRows(sessionId) : [];
  db.exec("BEGIN IMMEDIATE");
  try {
    const previous = new Map(db.prepare("SELECT id, turnId, stamp FROM turns WHERE sessionId = ?").all(sessionId).map(row => [row.turnId, row]));
    const insertTurn = db.prepare("INSERT INTO turns (sessionId, turnId, number, at, stamp) VALUES (?, ?, ?, ?, ?) RETURNING id");
    const insertBody = db.prepare("INSERT INTO bodies (rowid, prompt, reply, tool) VALUES (?, ?, ?, ?)");
    const removeBody = db.prepare("DELETE FROM bodies WHERE rowid = ?");
    const removeTurn = db.prepare("DELETE FROM turns WHERE id = ?");
    for (const row of rows) {
      const signature = createHash("sha256").update(JSON.stringify(row)).digest("hex");
      const old = previous.get(row.turnId);
      previous.delete(row.turnId);
      if (old?.stamp === signature) continue;
      if (old) { removeBody.run(old.id); removeTurn.run(old.id); }
      const { id } = insertTurn.get(sessionId, row.turnId, row.number, row.at, signature);
      insertBody.run(id, row.prompt, row.reply, row.tool);
    }
    for (const { id } of previous.values()) { removeBody.run(id); removeTurn.run(id); }
    if (stamp) db.prepare("INSERT OR REPLACE INTO sessions VALUES (?, ?)").run(sessionId, stamp);
    else db.prepare("DELETE FROM sessions WHERE sessionId = ?").run(sessionId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function* indexedRows(db, query) {
  const columns = "SELECT sessionId, turnId, number, at, prompt, reply, tool FROM turns JOIN bodies ON bodies.rowid = turns.id";
  if ([...query].length < 3 || query.includes("\0")) yield* db.prepare(columns).iterate();
  else yield* db.prepare(`${columns} WHERE bodies MATCH ?`).iterate(`"${query.replaceAll('"', '""')}"`);
}

function* scannedRows() {
  for (const id of journalIds()) yield* turnRows(id);
}

function matchingTurns(rows, query) {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const matches = [];
  for (const { sessionId, turnId, number, at, ...body } of rows) {
    for (const source of ["reply", "prompt", "tool"]) {
      const value = body[source], hit = pattern.exec(value);
      if (!hit) continue;
      const start = Math.max(0, hit.index - 32), end = hit.index + hit[0].length;
      const before = (start ? "…" : "") + value.slice(start, hit.index);
      const after = value.slice(end, end + 55) + (end + 55 < value.length ? "…" : "");
      matches.push({ sessionId, turnId, number, at, source, before, match: hit[0], after });
      break;
    }
  }
  return matches.sort((a, b) => b.at - a.at || b.number - a.number);
}

async function indexWorker() {
  mkdirSync(EVENTS_DIR, { recursive: true });
  const db = await openIndex();
  const changed = new Set();
  const reconcile = () => {
    for (const id of journalIds()) changed.add(id);
    for (const { sessionId } of db.prepare("SELECT sessionId FROM sessions").all()) changed.add(sessionId);
  };
  const flush = () => {
    for (const id of changed) { updateIndex(db, id); changed.delete(id); }
  };
  if (db) {
    let timer;
    watch(EVENTS_DIR, (_event, name) => {
      const id = journalId(name);
      if (id) changed.add(id);
      else if (!name) reconcile();
      if (!timer && changed.size) timer = setTimeout(() => { timer = null; flush(); }, 80);
    });
    reconcile();
    while (changed.size) {
      const id = changed.values().next().value;
      changed.delete(id);
      updateIndex(db, id);
      await yieldToEvents();
    }
  }
  parentPort.on("message", ({ sequence, query }) => {
    try {
      if (db) flush();
      const hits = matchingTurns(db ? indexedRows(db, query) : scannedRows(), query);
      parentPort.postMessage({ sequence, hits });
    } catch (error) { parentPort.postMessage({ sequence, error: error.message }); }
  });
  parentPort.postMessage({ ready: true });
}

if (!isMainThread) await indexWorker();

export function createSessionSearch() {
  let worker, ready = false, error, sequence = 0;
  const requests = new Map();
  function start() {
    if (worker) return;
    // Keep node:sqlite initialization and its optional warning in the monitor worker.
    worker = new Worker(new URL(import.meta.url), { stderr: true });
    worker.stderr.resume();
    worker.on("error", failure => {
      error = failure;
      for (const request of requests.values()) request.reject(failure);
      requests.clear();
    });
    worker.on("message", message => {
      if (message.ready) { ready = true; return; }
      const request = requests.get(message.sequence);
      requests.delete(message.sequence);
      if (!requests.size) worker.unref();
      if (message.error) request.reject(new Error(message.error));
      else request.resolve({ hits: message.hits });
    });
    worker.unref();
  }
  return {
    start,
    async search(query) {
      if (!query) return { hits: [] };
      if (error) throw error;
      start();
      if (!ready) return { indexing: true };
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        requests.set(id, { resolve, reject });
        worker.ref();
        worker.postMessage({ sequence: id, query });
      });
    },
    close() { return worker?.terminate(); },
  };
}
