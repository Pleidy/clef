import { execFile } from "node:child_process";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import os from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { cliExecutionEnv } from "./shell.mjs";
import { atomicWriteJson, readJsonSafe, readSettings, SETTINGS_FILE, STATE_DIR } from "./store.mjs";

const DEVICES_FILE = join(STATE_DIR, "phone-devices.json");
const CODE_MS = 10 * 60_000, REQUEST_MS = 2 * 60_000;
export const DEVICE_MAX_AGE = 30 * 86400;
const credentialHash = (token) => createHash("sha256").update(token).digest("hex");
const tailnetIp = (ip) => /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);
const lanIp = (ip) => /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);

/** Keep the advertised DNS name separate from the local address to bind. */
export async function detectPhoneEntries(port) {
  let tailscale;
  try {
    const { stdout } = await promisify(execFile)("tailscale", ["status", "--json"], { env: cliExecutionEnv(), timeout: 2000 });
    const status = JSON.parse(stdout);
    if (!status.BackendState || status.BackendState === "Running") tailscale = status.Self;
  } catch {} // Tailscale is optional.
  const interfaces = Object.entries(os.networkInterfaces()).flatMap(([name, addresses]) =>
    addresses.filter((a) => a.family === "IPv4" && !a.internal).map(({ address }) => ({ name, address })));
  const ts = interfaces.find(({ address }) => tailscale?.TailscaleIPs?.includes(address));
  const isMesh = ({ address, name }) => tailnetIp(address) || /^(tailscale|zerotier|zt|pgy|oray)/i.test(name);
  const mesh = ts || interfaces.find(isMesh);
  const lan = interfaces.find((item) => item !== mesh && !isMesh(item) && lanIp(item.address));
  const dns = (ts || !tailscale?.TailscaleIPs?.length) && tailscale?.DNSName?.replace(/\.$/, "").toLowerCase();
  const entries = [];
  function add(kind, address, host, label) {
    entries.push({ address, entry: { kind, host, url: `http://${host}:${port}`, label, lanOnly: kind === "lan" } });
  }
  if (mesh) add("tailnet", mesh.address, dns || mesh.address, dns ? "Tailscale MagicDNS" : "组网 IP");
  if (lan) add("lan", lan.address, lan.address, "局域网");
  return entries;
}

function deviceInfo({ id, name, browser, readOnly, pairedAt, lastSeenAt }) {
  return { id, name, browser, readOnly, pairedAt, lastSeenAt };
}

export class PhonePairing {
  settings = readJsonSafe(SETTINGS_FILE, {})?.phone;
  entry = null;
  pairing = null;
  requests = new Map();
  used = new Map();
  devices = [];
  invalid = {};

  // The general settings writer normalizes only desktop fields.
  saveSettings(settings) {
    if (!this.settings) return;
    if (!settings) {
      const normalized = readSettings();
      settings = readJsonSafe(SETTINGS_FILE, normalized);
    }
    atomicWriteJson(SETTINGS_FILE, { ...settings, phone: this.settings }, { mode: 0o600 });
  }

  saveDevices() {
    const devices = this.devices.filter((d) => d.tokenHash).map((d) =>
      ({ ...deviceInfo(d), entryHost: d.entryHost, tokenHash: d.tokenHash }));
    for (const [hash, record] of Object.entries(this.invalid)) {
      if (record.expiresAt <= Date.now()) delete this.invalid[hash];
    }
    atomicWriteJson(DEVICES_FILE, { devices, invalid: this.invalid }, { mode: 0o600 });
  }

  open(entry) {
    this.entry = entry;
    this.settings = { enabled: true, entryKind: entry.kind, entryHost: entry.host };
    const saved = readJsonSafe(DEVICES_FILE, {});
    this.devices = saved.devices || [];
    this.invalid = saved.invalid || {};
    // Returning to an earlier host must never reactivate its old cookies.
    for (const device of this.devices) {
      if (device.entryHost !== entry.host) this.remove(device.id, "entry_changed");
    }
    this.refreshCode();
    this.saveSettings();
  }

  close(disable) {
    this.entry = this.pairing = null;
    this.requests.clear();
    this.used.clear();
    this.devices = [];
    if (disable) {
      this.settings = { ...this.settings, enabled: false };
      this.saveSettings();
    }
  }

  refreshCode(readOnly = false) {
    const code = randomBytes(24).toString("base64url");
    this.pairing = { code, url: `${this.entry.url}/m/pair?c=${code}`, expiresAt: Date.now() + CODE_MS, readOnly };
  }

  expire() {
    const now = Date.now();
    for (const [code, expiresAt] of this.used) if (expiresAt <= now) this.used.delete(code);
    for (const [id, request] of this.requests) {
      if (request.expiresAt > now) continue;
      this.requests.delete(id);
      if (request.deviceId) this.devices = this.devices.filter((d) => d.id !== request.deviceId);
    }
    for (const device of this.devices) {
      if (!device.streaming && device.lastSeenAt + DEVICE_MAX_AGE * 1000 <= now) this.remove(device.id, "expired");
    }
  }

  start({ code, deviceName }, browser) {
    this.expire();
    if (!this.pairing) return { ok: false, code: "disabled" };
    if (this.used.has(code)) return { ok: false, code: "used" };
    if (code !== this.pairing.code || Date.now() >= this.pairing.expiresAt) return { ok: false, code: "expired" };
    const requestId = randomBytes(24).toString("base64url");
    const verifyCode = String(randomInt(1_000_000)).padStart(6, "0");
    const requestedAt = Date.now(), expiresAt = requestedAt + REQUEST_MS;
    this.requests.set(requestId, { requestId, verifyCode, requestedAt, expiresAt, browser, status: "pending",
      deviceName: String(deviceName || "").trim() || "手机", readOnly: this.pairing.readOnly });
    this.used.set(code, this.pairing.expiresAt);
    this.refreshCode();
    return { ok: true, requestId, verifyCode, expiresAt };
  }

  decide(requestId, approve) {
    this.expire();
    const request = this.requests.get(requestId);
    if (request?.status !== "pending") throw Error("配对请求已过期或已处理");
    request.status = approve ? "approved" : "denied";
    if (approve) {
      request.deviceId = randomUUID();
      this.devices.unshift({ id: request.deviceId, name: request.deviceName, browser: request.browser, readOnly: request.readOnly,
        entryHost: this.entry.host, pairedAt: Date.now(), lastSeenAt: Date.now(), active: true });
    }
  }

  status(requestId) {
    this.expire();
    const request = this.requests.get(requestId);
    if (!request) return { status: "expired" };
    if (request.status !== "approved") return { status: request.status };
    // Issue exactly once, directly into the polling response. No plaintext token is retained.
    this.requests.delete(requestId);
    const device = this.devices.find((d) => d.id === request.deviceId);
    if (!device) return { status: "expired" };
    const token = randomBytes(32).toString("base64url");
    device.tokenHash = credentialHash(token);
    this.seen(device);
    return { status: "approved", token };
  }

  seen(device, active = true) {
    device.lastSeenAt = Date.now();
    device.active = active;
    this.saveDevices();
  }

  streaming(deviceId, open) {
    const device = this.devices.find((d) => d.id === deviceId);
    if (!device) return;
    device.streaming = open;
    if (!open) this.seen(device, false);
  }

  authenticate(token) {
    if (!token) return { code: "unpaired" };
    this.expire();
    const hash = credentialHash(token);
    const device = this.devices.find((d) => d.tokenHash === hash);
    if (!device) return { code: this.invalid[hash]?.code || "unpaired" };
    this.seen(device);
    return { device: deviceInfo(device) };
  }

  remove(deviceId, code = "revoked") {
    const device = this.devices.find((d) => d.id === deviceId);
    if (!device) throw Error("设备不存在");
    this.devices = this.devices.filter((d) => d !== device);
    if (device.tokenHash) this.invalid[device.tokenHash] = { code, expiresAt: Date.now() + DEVICE_MAX_AGE * 1000 };
    this.saveDevices();
  }

  update({ action, requestId, deviceId, name, readOnly }) {
    if (!this.entry) throw Error("手机协同未开启");
    if (action === "refresh-code") return this.refreshCode(this.pairing.readOnly);
    if (action === "set-readonly") { this.pairing.readOnly = readOnly === true; return; }
    if (action === "approve" || action === "deny") return this.decide(requestId, action === "approve");
    if (action === "remove") return this.remove(deviceId);
    const device = this.devices.find((d) => d.id === deviceId);
    if (!device) throw Error("设备不存在");
    if (action === "rename" && name?.trim()) device.name = name.trim();
    else if (action === "set-permission") device.readOnly = readOnly === true;
    else throw Error("无效的设备操作");
    this.saveDevices();
  }

  snapshot() {
    this.expire();
    const pairing = this.pairing && { url: this.pairing.url, expiresAt: this.pairing.expiresAt, readOnly: this.pairing.readOnly };
    const pending = [...this.requests.values()].filter((r) => r.status === "pending").map(({ status, ...request }) => request);
    const now = Date.now();
    const devices = this.devices.map((d) => ({ ...deviceInfo(d), lastSeenAt: d.streaming ? now : d.lastSeenAt,
      online: Boolean(d.streaming || d.active && now - d.lastSeenAt < 60_000) }));
    return { entry: this.entry, pairing, pending, devices };
  }
}
