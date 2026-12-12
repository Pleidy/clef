/** Durable host coordination. No monitor or MCP process owns a native conversation. */
import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { STATE_DIR, atomicWriteJson, readJsonSafe, withDirLock, isPidAlive } from "./store-base.mjs";
import { withEnvProxy, withoutClaudeSessionEnv } from "./shell.mjs";

export const HOSTS_DIR = join(STATE_DIR, "hosts");
export const CONTINUE_PROMPT = "请从中断处继续完成上一轮任务。";
export const HOST_REGISTRY = join(HOSTS_DIR, "registry.json");
const script = (name) => fileURLToPath(new URL(name, import.meta.url));
export function hostPaths(id) {
  if (!/^[\w-]{1,128}$/.test(id)) throw Error("无效的会话 id");
  const dir = join(HOSTS_DIR, id);
  mkdirSync(dir, { recursive: true });
  return { dir, lease: join(dir, "lease.json"), inbox: join(dir, "inbox.jsonl"), job: join(dir, "job.json"), control: join(dir, "control.jsonl") };
}
export function readLease(id) { return readJsonSafe(hostPaths(id).lease, null); }
// Mailbox delivery trusts the host's fenced registration, not a synchronous ps
// probe. This never authorizes signals; those still verify the process command.
export const hasResidentLease = (lease, entry) => lease?.owner === "chat" && entry?.status === "resident" && entry.requestedClose !== true &&
  lease.pid === entry.pid && lease.generation === entry.generation && isPidAlive(lease.pid);
const hostIdentityCache = new Map();
export function isHostPid(pid, id = "") {
  const key = `${pid}:${id}`;
  if (!isPidAlive(pid)) { hostIdentityCache.delete(key); return false; }
  const lease = id ? readLease(id) : null;
  const signature = lease?.pid === pid ? `${lease.generation}:${lease.owner}:${lease.acquiredAtMs}` : "";
  const cached = hostIdentityCache.get(key), now = Date.now();
  // As for worker identity checks, reuse only a positive process match. The
  // live PID and lease are read each time; handover/generation changes recheck ps.
  if (signature && cached?.signature === signature && now - cached.at < 5000) return true;
  try {
    const command = execFileSync(process.env.CLEF_PS_BIN || "ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const alive = command.includes("/session-host.mjs ") && (!id || command.includes(` ${id}`));
    if (alive && signature) {
      if (hostIdentityCache.size >= 1024) hostIdentityCache.delete(hostIdentityCache.keys().next().value);
      hostIdentityCache.set(key, { signature, at: now });
    } else hostIdentityCache.delete(key);
    return alive;
  } catch { return false; }
}
export function isNativeSessionPid(pid, nativeSessionId) {
  if (!isPidAlive(pid) || !nativeSessionId) return false;
  try {
    const command = execFileSync(process.env.CLEF_PS_BIN || "ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return command.includes(nativeSessionId) && /(?:\s|^)(?:--resume|resume)\s/.test(command);
  } catch { return false; }
}
export function acquireLease(id, { owner = "chat", pid = process.pid, ticket = "" } = {}) {
  const { lease } = hostPaths(id);
  return withDirLock(lease, () => {
    const previous = readJsonSafe(lease, null);
    if (owner === "terminal" && (!ticket || previous?.owner !== "terminal" || previous.ticket !== ticket)) return null;
    if (previous?.pid && isPidAlive(previous.pid)) return null;
    if (previous?.owner === "terminal" && previous.ticket && previous.ticket !== ticket) return null;
    const next = { pid, generation: (previous?.generation || 0) + 1, owner, acquiredAtMs: Date.now() };
    atomicWriteJson(lease, next);
    return next;
  });
}
export function withLease(id, generation, callback, owner = "chat") {
  const { lease } = hostPaths(id);
  return withDirLock(lease, () => {
    const current = readJsonSafe(lease, null);
    if (!current || current.generation !== generation || current.owner !== owner || current.pid !== process.pid) {
      const error = Error("会话租约已交接，拒绝过期 generation 写入"); error.code = "STALE_LEASE"; throw error;
    }
    return callback(current);
  });
}
export function releaseLease(id, generation, { terminal = false } = {}) {
  return withLease(id, generation, (current) => {
    const next = { ...current, pid: 0, generation: generation + 1, acquiredAtMs: Date.now(), ...(terminal ? { owner: "terminal", ticket: randomUUID() } : {}) };
    atomicWriteJson(hostPaths(id).lease, next);
    return next;
  });
}
export function updateHost(id, patch, expectedHost = null) {
  mkdirSync(HOSTS_DIR, { recursive: true });
  return withDirLock(HOST_REGISTRY, () => {
    const registry = readJsonSafe(HOST_REGISTRY, {});
    const current = registry[id];
    if (expectedHost && (!current || current.pid !== expectedHost.pid || current.generation !== expectedHost.generation || current.requestedClose)) return null;
    registry[id] = { ...registry[id], sessionId: id, ...patch };
    atomicWriteJson(HOST_REGISTRY, registry); return registry[id];
  });
}
export const hosts = () => readJsonSafe(HOST_REGISTRY, {});
export function hostControl(id, command) {
  appendFileSync(hostPaths(id).control, JSON.stringify({ generation: readLease(id)?.generation, ...command, id: command.id || randomUUID(), atMs: Date.now() }) + "\n", { mode: 0o600 });
}
export async function shutdownSessionHost(id) {
  const entry = hosts()[id];
  if (!entry) return true;
  const lease = readLease(id);
  if (lease?.owner === "terminal" && isPidAlive(lease.pid)) return false;
  if (isHostPid(entry.pid, id)) {
    hostControl(id, { type: "shutdown" });
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (!hosts()[id]?.pid) return true;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    return false;
  }
  return true;
}
export function forgetSessionHost(id) {
  const paths = hostPaths(id);
  withDirLock(paths.lease, () => {
    for (const name of ["inbox.jsonl", "job.json", "control.jsonl", "mcp.json", "host.log", "lease.json"]) try { unlinkSync(join(paths.dir, name)); } catch {}
  });
  try { rmdirSync(paths.dir); } catch {}
  withDirLock(HOST_REGISTRY, () => { const registry = hosts(); delete registry[id]; atomicWriteJson(HOST_REGISTRY, registry); });
}
export async function prepareTerminalTakeover(id) {
  ensureHostSupervisor();
  const entry = hosts()[id];
  if (isHostPid(entry?.pid, id)) {
    hostControl(id, { type: "terminal" });
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const lease = readLease(id);
      if (lease?.owner === "terminal" && !lease.pid) return lease.ticket;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    throw Error("宿主尚未释放会话，请稍后重试终端接管");
  }
  return withDirLock(hostPaths(id).lease, () => {
    const previous = readLease(id);
    if (isPidAlive(previous?.pid)) throw Error("会话仍由其他进程持有");
    const ticket = randomUUID();
    atomicWriteJson(hostPaths(id).lease, { pid: 0, generation: (previous?.generation || 0) + 1, owner: "terminal", acquiredAtMs: Date.now(), ticket });
    updateHost(id, { status: "terminal", requestedClose: true });
    return ticket;
  });
}
export function readInbox(path, offset = 0) {
  let text; try { text = readFileSync(path, "utf8"); } catch { return { entries: [], offset }; }
  const end = text.lastIndexOf("\n") + 1;
  return { offset: end, entries: text.slice(offset, end).split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
}
function detached(file, args, log) {
  const fd = openSync(log, "a", 0o600);
  const child = spawn(process.execPath, [file, ...args], { detached: true, stdio: ["ignore", fd, fd], env: withoutClaudeSessionEnv(withEnvProxy()) });
  child.unref(); closeSync(fd); return child.pid;
}
export function ensureHostSupervisor() {
  mkdirSync(HOSTS_DIR, { recursive: true });
  const file = join(HOSTS_DIR, "supervisor.json");
  withDirLock(file, () => {
    const previous = readJsonSafe(file, {});
    if (isPidAlive(previous.pid)) return;
    const pid = detached(script("session-supervisor.mjs"), [], join(HOSTS_DIR, "supervisor.log"));
    atomicWriteJson(file, { pid });
  });
}
export function spawnSessionHost(job, { recover = false, expectedHost = null } = {}) {
  const paths = hostPaths(job.sessionId);
  ensureHostSupervisor();
  // The launch lock also covers first startup, before the child can acquire its lease.
  return withDirLock(join(paths.dir, "launch"), () => {
    const entry = hosts()[job.sessionId], lease = readLease(job.sessionId);
    if (expectedHost && (!entry || entry.pid !== expectedHost.pid || entry.generation !== expectedHost.generation || entry.requestedClose)) return 0;
    if (lease?.owner === "terminal") throw Error("会话正在终端接管；退出终端会话后即可继续");
    atomicWriteJson(paths.job, job, { mode: 0o600 });
    if (!recover) appendFileSync(paths.inbox, JSON.stringify(job) + "\n", { mode: 0o600 });
    if (hasResidentLease(lease, entry) || isHostPid(entry?.pid, job.sessionId)) {
      updateHost(job.sessionId, { requestedClose: false, lastUsedAtMs: Date.now() });
      return entry.pid;
    }
    const pid = detached(script("session-host.mjs"), [job.sessionId, ...(recover ? ["--recover"] : [])], join(paths.dir, "host.log"));
    updateHost(job.sessionId, { pid, requestedClose: false, status: "starting", lastUsedAtMs: Date.now() });
    return pid;
  });
}
export function persistentTransport(provider, version = "") {
  const v = String(version).match(/(?:^|[^\d])(\d+)\.(\d+)\.(\d+)/);
  if (provider === "codex" && v && Number(v[1]) === 0 && Number(v[2]) === 173) return "app-server";
  if (provider === "claude" && v && Number(v[1]) === 2 && Number(v[2]) >= 1) return "stream-json";
  if (provider === "opencode" && v && (Number(v[1]) > 1 || Number(v[1]) === 1 && Number(v[2]) >= 19)) return "acp";
  if (provider === "antigravity" && v && (Number(v[1]) > 1 || Number(v[1]) === 1 && (Number(v[2]) > 5 || Number(v[2]) === 5 && Number(v[3]) >= 26))) return "acp";
  if (provider === "pi" && v && (Number(v[1]) > 1 || Number(v[1]) === 1 && Number(v[2]) >= 8)) return "rpc";
  if (provider === "dsh" && v && Number(v[1]) === 0 && Number(v[2]) >= 2) return "acp";
  return "";
}
export const persistentEnabled = (settings, customId) => settings.residentSessions.enabled && (!customId || settings.customProviders.find((p) => p.id === customId)?.residentSession !== false);
