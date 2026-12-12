import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { execFileSync } from "node:child_process";
import { extname } from "node:path";
import { detectPhoneEntries, DEVICE_MAX_AGE, PhonePairing } from "../core/phone-pairing.mjs";

const MOBILE = new Set(["index.html", "manifest.webmanifest", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
  "base.css", "pairing.css", "home.css", "session.css", "shell.js", "pairing.js", "device.js", "home.js", "task.js", "new-task.js", "session.js"]);
const SHARED = new Set(["turn-content.js", "turn-content.css", "attachments.js", "attachments.css", "vendor/prism.min.js"]);
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json", ".png": "image/png" };
const GET = new Set(["status", "sessions", "session", "stream", "image", "native-image", "models", "providers", "quota", "project-info", "cli-auth"]);
const POST = new Set(["sessions/command", "reply", "queue", "queue/remove", "interrupt", "attachments", "session/resolve-waiting",
  "run/complete", "run/reopen", "start", "session/merge-worktree", "session/discard-worktree"]);
const COMMANDS = new Set(["send", "delegate", "resume", "respond", "approve", "stop", "queue-edit", "queue-remove", "queue-send-now",
  "session-rename", "session-pin", "session-archive"]);
const PHONE_REQUEST = Symbol("phone request");

// All command aliases pass through the same check after the monitor resolves their type.
export function allowsPhoneCommand(req, type) {
  return !req[PHONE_REQUEST] || COMMANDS.has(type);
}

// macOS keeps the user-facing name ("工作室 MacBook Pro") apart from the DNS hostname.
function friendlyComputerName() {
  if (process.platform === "darwin") {
    try { const name = execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 1000 }).trim(); if (name) return name; } catch {}
  }
  return hostname().replace(/\.local$/i, "");
}

function browserName(agent = "") {
  if (/Edg/i.test(agent)) return "Edge";
  if (/Firefox|FxiOS/i.test(agent)) return "Firefox";
  if (/Chrome|CriOS/i.test(agent)) return "Chrome";
  if (/Safari/i.test(agent)) return "Safari";
  return "浏览器";
}

function setCookie(res, token) {
  res.setHeader("Set-Cookie", `clef_device=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${token ? DEVICE_MAX_AGE : 0}`);
}

async function sendAsset(res, pathname) {
  const name = ["/m/", "/m/pair"].includes(pathname) ? "index.html" : pathname.slice(3);
  const file = MOBILE.has(name) ? "mobile/" + name : name.startsWith("shared/") && SHARED.has(name.slice(7)) ? name.slice(7) : null;
  if (!file) return res.writeHead(404).end();
  try {
    const data = await readFile(new URL(file, import.meta.url));
    res.writeHead(200, { "Content-Type": MIME[extname(file)], "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
}

export function createMobileServer({ server, host, bridgeToken, readJsonBody, sendJson }) {
  const port = Number(process.env.CLEF_PHONE_PORT || 43918), computerName = friendlyComputerName();
  const pairing = new PhonePairing();
  const streams = new Map();
  let entries = [], starting = null;

  function trackStream(id, res) {
    if (!streams.has(id)) {
      streams.set(id, new Set());
      pairing.streaming(id, true);
    }
    const connections = streams.get(id);
    connections.add(res);
    res.once("close", () => {
      connections.delete(res);
      if (connections.size) return;
      streams.delete(id);
      pairing.streaming(id, false);
    });
  }

  function closeStreams(id) {
    for (const res of streams.get(id) || []) res.end();
  }

  const listener = createServer(async (req, res) => {
    const fail = (status, code) => sendJson(res, { ok: false, code }, status);
    try {
      const entry = pairing.entry;
      if (!entry || req.headers.host !== `${entry.host}:${port}`) return fail(403, "forbidden_host");
      const get = req.method === "GET", post = req.method === "POST";
      if (!get && req.headers.origin !== entry.url) return fail(403, "forbidden_origin");
      const { pathname, search, searchParams } = new URL(req.url, entry.url);
      if (!pathname.startsWith("/m/api/")) {
        if (get && pathname.startsWith("/m/")) return sendAsset(res, pathname);
        return fail(404, "not_found");
      }
      const path = pathname.slice("/m/api/".length);
      if (post && path === "pair/start") {
        const result = pairing.start(await readJsonBody(req, 4096), browserName(req.headers["user-agent"]));
        if (!result.ok) return fail(400, result.code);
        return sendJson(res, { ...result, computerName, entry });
      }
      if (get && path === "pair/status") {
        const { status, token } = pairing.status(searchParams.get("requestId"));
        if (token) setCookie(res, token);
        return sendJson(res, { ok: true, status });
      }
      const me = get && path === "me", disconnect = post && path === "me/disconnect";
      if (!me && !disconnect && !(get && GET.has(path)) && !(post && POST.has(path))) return fail(404, "not_found");
      const token = req.headers.cookie?.match(/(?:^|;\s*)clef_device=([^;]+)/)?.[1];
      const { device, code } = pairing.authenticate(token);
      if (!device) return fail(code === "entry_changed" ? 421 : 401, code);
      setCookie(res, token);
      // A read-only phone may still remove its own pairing.
      if (post && device.readOnly && !disconnect) return fail(403, "read_only");
      if (disconnect) {
        pairing.remove(device.id);
        closeStreams(device.id);
        setCookie(res, "");
        return sendJson(res, { ok: true });
      }
      if (me) return sendJson(res, { ok: true, device, computerName, entry });
      if (path === "stream") trackStream(device.id, res);

      // Reuse the monitor's request parser, attachment stream and SSE response unchanged.
      req[PHONE_REQUEST] = true;
      req.url = `/api/${path}${search}`;
      req.headers.host = host;
      if (post) {
        req.headers.origin = `http://${host}`;
        req.headers["x-bridge-token"] = bridgeToken;
      }
      server.emit("request", req, res);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) sendJson(res, { ok: false, error: error.message }, 400);
    }
  });

  async function stop(disable = false) {
    if (listener.listening) {
      for (const id of streams.keys()) closeStreams(id);
      const closed = once(listener, "close");
      listener.close();
      listener.closeAllConnections();
      await closed;
    }
    pairing.close(disable);
    entries = [];
  }

  async function listen(kind) {
    const candidates = await detectPhoneEntries(port);
    const selected = kind ? candidates.find(({ entry }) => entry.kind === kind) :
      candidates.find(({ entry }) => entry.kind === pairing.settings?.entryKind) || candidates[0];
    if (!selected) throw Error("未检测到可用的组网或局域网地址");
    if (listener.listening) await stop();
    listener.listen(port, selected.address);
    await once(listener, "listening");
    entries = candidates.map(({ entry }) => entry);
    pairing.open(selected.entry);
  }

  function snapshot() {
    return { ok: true, enabled: listener.listening, starting: Boolean(starting), port, computerName, entries, ...pairing.snapshot() };
  }

  async function change(body) {
    if (starting) await starting;
    const { action, kind, deviceId } = body;
    if (action === "disable") await stop(true);
    else if (action === "enable" || action === "set-entry") {
      if (action === "set-entry" && !listener.listening) throw Error("手机协同未开启");
      if (!listener.listening || (action === "set-entry" && pairing.entry.kind !== kind)) {
        starting = listen(action === "set-entry" ? kind : undefined);
        try { await starting; } finally { starting = null; }
      }
    } else {
      pairing.update(body);
      if (action === "remove" || action === "set-permission") closeStreams(deviceId);
    }
    return snapshot();
  }

  server.on("listening", () => {
    if (pairing.settings?.enabled) void change({ action: "enable" }).catch((error) => console.error("[clef phone]", error.message));
  });
  server.on("close", () => {
    if (starting) void starting.then(() => stop(), () => {});
    else void stop();
  });
  return { snapshot, change, saveSettings: (settings) => pairing.saveSettings(settings) };
}
