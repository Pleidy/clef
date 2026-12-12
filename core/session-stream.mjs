import { existsSync, watch, watchFile, unwatchFile } from "node:fs";
import { atomicWriteJson, ensureDirs, eventsPath, livePath, readSessionsIndex, sessionChanges, RUNS_FILE, SESSIONS_FILE, withDirLock } from "./store.mjs";

/** Files remain the cross-process bus; SSE transports projection deltas, never dispatches commands. */
export function createSessionStream({ list, detail }) {
  const clients = new Set(), watchers = new Map();
  const generation = Date.now().toString(36);
  let revision = 0, timer;
  const send = (client, event, data) => {
    if (!client.res.destroyed && !client.res.writableEnded) client.res.write(`id: ${generation}:${revision}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const flush = async (client, reset = false) => {
    if (client.flushing) { client.again = true; return; }
    client.flushing = true;
    try {
      do {
        client.again = false;
        const listAtMs = Date.now();
        const snapshot = list(client.options);
        const listMs = Date.now() - listAtMs;
        if (reset || snapshot.etag !== client.listEtag) {
          send(client, "list", { snapshot }); client.listEtag = snapshot.etag;
        }
        for (const id of client.ids) {
          const detailAtMs = Date.now();
          const result = await detail(id);
          if (!result) continue;
          const previous = client.sessions.get(id);
          if (!reset && previous?.etag === result.etag) continue;
          const old = previous?.session || {}, session = result.session, patch = {};
          for (const [key, value] of Object.entries(session)) if (key !== "turns" && (reset || JSON.stringify(old[key]) !== JSON.stringify(value))) patch[key] = value;
          const oldTurns = new Map((old.turns || []).map((t) => [t.turnId, JSON.stringify(t)]));
          const turns = session.turns.filter((t) => reset || oldTurns.get(t.turnId) !== JSON.stringify(t));
          send(client, "projection", { sessionId: id, etag: result.etag, reset, patch, turns, turnOrder: session.turns.map((t) => t.turnId), pushedAtMs: Date.now(), timing: { listMs, detailMs: Date.now() - detailAtMs } });
          // Projection objects are cached/mutated by store; retain a value snapshot for comparison.
          client.sessions.set(id, JSON.parse(JSON.stringify(result)));
        }
        reset = false;
      } while (client.again && !client.res.destroyed);
    } finally { client.flushing = false; }
  };
  const changed = () => {
    // Bound latency from the first change, even when another session keeps
    // appending events. A trailing debounce can starve terminal-state updates.
    if (timer) return;
    timer = setTimeout(() => { timer = null; reconcileWatchers(); revision++; for (const client of clients) void flush(client).catch(() => client.res.end()); }, 30);
    timer.unref();
  };
  const reconcileWatchers = () => {
    const ids = new Set([...clients].flatMap((client) => client.ids));
    for (const session of Object.values(readSessionsIndex().sessions)) if (["starting", "running", "interrupting", "queued"].includes(session.status)) ids.add(session.sessionId);
    const paths = new Set([SESSIONS_FILE, RUNS_FILE, ...[...ids].flatMap((id) => [eventsPath(id), livePath(id)])]);
    for (const [path, watcher] of watchers) if (!paths.has(path)) { watcher.close(); watchers.delete(path); }
    for (const path of paths) {
      if (watchers.has(path)) continue;
      // Stat watching follows atomic replacement rather than a retired inode.
      // Only metadata is sampled; event appends retain native notifications.
      if (path.endsWith(".json")) {
        const listener = (current, previous) => { if (current.ino !== previous.ino || current.size !== previous.size || current.mtimeMs !== previous.mtimeMs) changed(); };
        watchFile(path, { persistent: false, interval: 75 }, listener);
        watchers.set(path, { close: () => unwatchFile(path, listener) });
        continue;
      }
      if (!existsSync(path)) continue;
      try {
        const watcher = watch(path, () => {
          if (watchers.get(path) !== watcher) return;
          // Reattach after event appends or replacement to follow the current inode.
          watcher.close(); watchers.delete(path);
          changed();
        });
        watcher.on("error", () => { watcher.close(); watchers.delete(path); for (const client of clients) client.res.end(); });
        watcher.unref(); watchers.set(path, watcher);
      } catch (error) { if (error.code !== "ENOENT") for (const client of clients) client.res.end(); }
    }
  };
  const stop = () => { clearTimeout(timer); timer = null; for (const watcher of watchers.values()) watcher.close(); watchers.clear(); sessionChanges.off("change", changed); };
  return {
    connect(req, res, params) {
      ensureDirs();
      withDirLock(SESSIONS_FILE, () => { if (!existsSync(SESSIONS_FILE)) atomicWriteJson(SESSIONS_FILE, { sessions: {} }); });
      if (!clients.size) sessionChanges.on("change", changed);
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no" });
      res.write("retry: 1500\n\n");
      const client = { res, sessions: new Map(), ids: [...new Set((params.get("sessionIds") || params.get("sessionId") || "").split(",").filter(Boolean))], options: {
        masterSessionId: params.get("masterSessionId") || "", scope: params.get("scope") || "all", provider: params.get("provider") || "all", statusFilter: params.get("status") || "all", source: params.get("source") || "bridge", includeWorkspace: params.get("workspace") === "1",
      } };
      clients.add(client);
      reconcileWatchers();
      send(client, "reset", { reconnect: Boolean(req.headers["last-event-id"]) });
      void flush(client, true).catch(() => res.end());
      const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 15000); heartbeat.unref();
      res.once("close", () => { clearInterval(heartbeat); clients.delete(client); if (!clients.size) stop(); });
    },
    close() { for (const client of clients) client.res.end(); stop(); },
  };
}
