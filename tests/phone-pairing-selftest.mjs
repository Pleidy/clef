#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request, Server } from "node:http";
import { createServer } from "node:net";
import os from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { setTimeout as wait } from "node:timers/promises";

const home = mkdtempSync(join(os.tmpdir(), "clef-phone-"));
Object.assign(process.env, { HOME: home, ZDOTDIR: home, CLEF_HOME: join(home, ".clef"), SHELL: "/usr/bin/false",
  PATH: home + ":" + process.env.PATH, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
  CLEF_CODEX_HOME: join(home, "codex-home"), BRIDGE_CODEX_HOME: join(home, "codex-home"), CLEF_UPDATER_DISABLED: "1" });
const loopback = "127.0.0.1";
const reservations = [createServer(), createServer()];
await Promise.all(reservations.map((s) => new Promise((done) => s.listen(0, loopback, done))));
const [desktopPort, phonePort] = reservations.map((s) => s.address().port);
await Promise.all(reservations.map((s) => new Promise((done) => s.close(done))));
process.env.AGENT_BRIDGE_PORT = String(desktopPort);
process.env.CLEF_PHONE_PORT = String(phonePort);

// Probe synthetic interfaces, but bind both actual HTTP listeners only to loopback.
const lan = "192.168.1.32", mesh = "100.89.1.4", dns = "mac.example.ts.net";
const addresses = { en0: [{ family: "IPv4", address: lan }] };
mock.method(os, "networkInterfaces", () => addresses);
const bindings = [], listen = Server.prototype.listen;
mock.method(Server.prototype, "listen", function (port, host, ...args) {
  if (port === phonePort) { bindings.push(host); host = loopback; }
  return listen.call(this, port, host, ...args);
});
function tailscale(self) {
  writeFileSync(join(home, "tailscale"), `#!/bin/sh
[ "$*" = "status --json" ] && echo '${JSON.stringify({ Self: self })}'
`, { mode: 0o700 });
}
tailscale({});
const { detectPhoneEntries } = await import("../core/phone-pairing.mjs");
assert.equal((await detectPhoneEntries(phonePort))[0].entry.host, lan);
addresses.utun2 = [{ family: "IPv4", address: mesh }];
assert.equal((await detectPhoneEntries(phonePort))[0].entry.host, mesh);
tailscale({ DNSName: dns + ".", TailscaleIPs: [mesh] });
const { SETTINGS_FILE, STATE_DIR } = await import("../core/store.mjs");
const { server } = await import("../monitor/server.mjs");
let now = Date.now();
mock.method(Date, "now", () => now);

function http(port, path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const method = body === undefined ? "GET" : "POST";
    const req = request({ host: loopback, port, path, method, headers, agent: false }, resolve);
    req.on("error", reject);
    req.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });
}

async function response(promise) {
  const res = await promise;
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString();
  const data = res.headers["content-type"]?.includes("application/json") ? JSON.parse(text) : text;
  return { status: res.statusCode, data, cookie: res.headers["set-cookie"]?.[0] };
}

let entry, bridgeToken;
const desktop = (body, headers) => response(http(desktopPort, "/api/phone",
  { "X-Bridge-Token": bridgeToken, "Content-Type": "application/json", ...headers }, body));
async function settings(action, fields) {
  const { status, data } = await desktop(action && { action, ...fields });
  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.ok, true);
  entry = data.entry;
  return data;
}
const headers = (cookie = "") => ({ Host: new URL(entry.url).host, Origin: entry.url, Cookie: cookie,
  "Content-Type": "application/json", "User-Agent": "Mobile Safari/605" });
const phone = (path, body, cookie, extra) => response(http(phonePort, "/m/api/" + path, { ...headers(cookie), ...extra }, body));
const scan = ({ pairing }) => phone("pair/start", { code: new URL(pairing.url).searchParams.get("c"), deviceName: "iPhone" });
const poll = (id) => phone("pair/status?requestId=" + id);
const diskPhone = () => JSON.parse(readFileSync(SETTINGS_FILE, "utf8")).phone;
async function expectError(result, status, code) {
  const res = await result;
  assert.equal(res.status, status, JSON.stringify(res.data));
  assert.equal(res.data.code, code);
  assert.equal(res.data.ok, false);
}
async function pair(readOnly = false) {
  const { data: { requestId } } = await scan(await settings("set-readonly", { readOnly }));
  assert.equal((await settings()).pending[0].readOnly, readOnly);
  const { devices: [device] } = await settings("approve", { requestId });
  assert.equal(device.readOnly, readOnly);
  const approved = await poll(requestId);
  assert.equal(approved.data.status, "approved");
  assert.match(approved.cookie, /^clef_device=[\w-]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000$/);
  assert.equal((await poll(requestId)).cookie, undefined);
  return { id: device.id, cookie: approved.cookie.split(";")[0] };
}
const closedPort = () => assert.rejects(http(phonePort, "/m/"), { code: "ECONNREFUSED" });

try {
  await new Promise((done) => server.listen(desktopPort, loopback, done));
  const page = await response(http(desktopPort, "/"));
  bridgeToken = page.data.match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
  assert.equal((await settings()).enabled, false);
  await closedPort();
  await expectError(desktop(undefined, { "X-Bridge-Token": "" }), 403, "invalid_token");
  await expectError(desktop({ action: "enable" }, { Origin: "http://elsewhere" }), 403, "forbidden_origin");
  const first = await settings("enable");
  assert.deepEqual(bindings, [mesh]);
  assert.equal(first.entry.host, dns);
  assert.equal(first.entries.find((e) => e.kind === "lan").lanOnly, true);
  assert.deepEqual(diskPhone(), { enabled: true, entryKind: "tailnet", entryHost: dns });
  const saved = await response(http(desktopPort, "/api/settings", { "X-Bridge-Token": bridgeToken, "Content-Type": "application/json" },
    { notificationsEnabled: false }));
  assert.equal(saved.status, 200);
  assert.equal(diskPhone().entryHost, dns);
  assert.equal(first.pairing.expiresAt, now + 600_000);
  assert(first.pairing.url.startsWith(`http://${dns}:${phonePort}/m/pair?c=`));
  assert(Buffer.from(new URL(first.pairing.url).searchParams.get("c"), "base64url").length >= 16);
  for (const path of ["/m/", "/m/pair", "/m/shared/turn-content.js", "/m/shared/vendor/prism.min.js"]) {
    const file = await response(http(phonePort, path, headers()));
    assert.equal(file.status, 200, path);
    assert(!file.data.includes(bridgeToken));
  }
  for (const path of ["/", "/api/status", "/m/server.mjs", "/m/shared/app.js", "/m/api/settings"]) {
    assert.equal((await response(http(phonePort, path, headers()))).status, 404, path);
  }
  await expectError(phone("me", undefined, "", { Host: mesh + ":" + phonePort }), 403, "forbidden_host");
  await expectError(phone("pair/start", {}, "", { Origin: "http://elsewhere" }), 403, "forbidden_origin");
  console.log("PASS optional listener, entry selection and binding, desktop auth, Host, Origin and static allowlist");

  now = first.pairing.expiresAt;
  await expectError(scan(first), 400, "expired");
  const fresh = await settings("refresh-code");
  const { data: pending } = await scan(fresh);
  assert.match(pending.verifyCode, /^\d{6}$/);
  assert.equal(pending.expiresAt, now + 120_000);
  const snapshot = await settings();
  assert.equal(snapshot.pending[0].verifyCode, pending.verifyCode);
  assert.equal(snapshot.pending[0].browser, "Safari");
  assert.notEqual(snapshot.pairing.url, fresh.pairing.url);
  await expectError(scan(fresh), 400, "used");
  const waiting = await poll(pending.requestId);
  assert.equal(waiting.data.status, "pending");
  assert.equal(waiting.cookie, undefined);
  await expectError(phone("me"), 401, "unpaired");
  await expectError(phone("sessions"), 401, "unpaired");
  await expectError(phone("reply", { prompt: "hello" }), 401, "unpaired");
  now = pending.expiresAt;
  assert.equal((await poll(pending.requestId)).data.status, "expired");
  assert.equal((await desktop({ action: "approve", requestId: pending.requestId })).status, 400);
  const { data: { requestId } } = await scan(snapshot);
  await settings("deny", { requestId });
  const denied = await poll(requestId);
  assert.equal(denied.data.status, "denied");
  assert.equal(denied.cookie, undefined);
  assert.equal((await settings()).devices.length, 0);
  console.log("PASS single-use QR, ten-minute expiry, two-minute request, verification and denial");

  const { id, cookie } = await pair(true);
  const stored = readFileSync(join(STATE_DIR, "phone-devices.json"), "utf8");
  const token = cookie.split("=")[1];
  assert(!stored.includes(token));
  assert(stored.includes(createHash("sha256").update(token).digest("hex")));
  assert.equal((await phone("me", undefined, cookie)).data.device.readOnly, true);
  assert.equal((await phone("status", undefined, cookie)).status, 200);
  for (const path of ["reply", "sessions/command", "attachments", "start", "session/merge-worktree", "session/discard-worktree"]) {
    await expectError(phone(path, {}, cookie), 403, "read_only");
  }
  await settings("rename", { deviceId: id, name: "随身 iPhone" });
  await settings("set-permission", { deviceId: id, readOnly: false });
  assert.equal((await phone("me", undefined, cookie)).data.device.name, "随身 iPhone");
  await expectError(phone("sessions/command", {}, cookie, { Origin: "" }), 403, "forbidden_origin");
  for (const path of ["delete", "settings", "terminal-panel", "session/export", "phone"]) {
    await expectError(phone(path, {}, cookie), 404, "not_found");
  }
  for (const type of ["session-delete", "project-convert", "terminal", "settings", "export", "session-undo"]) {
    await expectError(phone("sessions/command", { type }, cookie), 403, "forbidden_command");
  }
  for (const path of ["reply", "queue"]) await expectError(phone(path, { type: "session-delete" }, cookie), 403, "forbidden_command");
  const command = { sessionId: "not-present", type: "resume" };
  const direct = await response(http(desktopPort, "/api/sessions/command", { "X-Bridge-Token": bridgeToken, "Content-Type": "application/json" }, command));
  const forwarded = await phone("sessions/command", command, cookie);
  assert.equal(forwarded.status, 400);
  assert.deepEqual(forwarded.data, direct.data);
  for (const path of ["run/complete", "run/reopen"]) {
    const result = await phone(path, {}, cookie);
    assert.equal(result.data.error, "缺少 runId");
  }
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const upload = await phone("attachments?name=mobile.png&mimeType=image%2Fpng", image, cookie, { "Content-Type": "image/png" });
  assert.equal(upload.status, 201, JSON.stringify(upload.data));
  assert.deepEqual(readFileSync(upload.data.path), image);
  console.log("PASS SHA-256 storage, read-only enforcement, command filtering, monitor forwarding and attachment bytes");

  const streams = await Promise.all([1, 2].map(() => http(phonePort, "/m/api/stream", headers(cookie))));
  const ended = streams.map((stream) => {
    assert.equal(stream.statusCode, 200);
    assert.match(stream.headers["content-type"], /event-stream/);
    stream.resume();
    return once(stream, "end", { signal: AbortSignal.timeout(3000) });
  });
  now += 90_000;
  const online = (await settings()).devices[0];
  assert.equal(online.online, true);
  assert.equal(online.lastSeenAt, now);
  assert.equal((await settings("remove", { deviceId: id })).devices.length, 0);
  await Promise.all(ended);
  await expectError(phone("me", undefined, cookie), 401, "revoked");
  await expectError(phone("stream", undefined, cookie), 401, "revoked");
  console.log("PASS revocation ends every device SSE stream and prevents reconnection");

  const renewal = await pair();
  const day = 86_400_000;
  now += 29 * day;
  const renewed = await phone("me", undefined, renewal.cookie);
  assert.equal(renewed.data.device.lastSeenAt, now);
  assert.match(renewed.cookie, /Max-Age=2592000/);
  now += 29 * day;
  assert.equal((await phone("status", undefined, renewal.cookie)).status, 200);
  now += 30 * day;
  await expectError(phone("me", undefined, renewal.cookie), 401, "expired");
  assert.equal((await settings()).devices.length, 0);
  await settings("refresh-code");
  const previous = await pair();
  const switched = await settings("set-entry", { kind: "lan" });
  assert.equal(switched.entry.host, lan);
  assert.equal(bindings.at(-1), lan);
  await expectError(phone("me", undefined, previous.cookie), 421, "entry_changed");
  const current = await pair();
  await new Promise((done) => server.close(done));
  await new Promise((done) => server.listen(desktopPort, loopback, done));
  for (let i = 0; i < 100 && (await settings()).starting; i++) await wait(25);
  assert.equal(entry.host, lan);
  assert.equal((await phone("me", undefined, current.cookie)).data.device.id, current.id);
  const disconnected = await phone("me/disconnect", {}, current.cookie);
  assert.match(disconnected.cookie, /Max-Age=0$/);
  await expectError(phone("me", undefined, current.cookie), 401, "revoked");
  // A read-only phone may still remove its own pairing (pair-26).
  const viewer = await pair(true);
  assert.equal((await phone("me/disconnect", {}, viewer.cookie)).status, 200);
  await expectError(phone("me", undefined, viewer.cookie), 401, "revoked");
  await settings("set-entry", { kind: "tailnet" });
  await expectError(phone("me", undefined, previous.cookie), 421, "entry_changed");
  assert.equal((await settings("disable")).enabled, false);
  assert.equal(diskPhone().enabled, false);
  await closedPort();
  console.log("PASS sliding 30-day expiry, entry changes, startup restoration, self-disconnect and port shutdown");
} finally {
  await new Promise((done) => server.close(done));
  mock.restoreAll();
}
