import { gitExecutable } from "./git.mjs";
import { isImagePath } from "./session-content.mjs";
/** Bounded shadow Git snapshots. Never write the project's index or object database. */
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdir, readFile, readdir, stat, unlink, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { STATE_DIR, atomicWriteJson, readJsonSafe } from "./store-base.mjs";

export const CHECKPOINTS_DIR = join(STATE_DIR, "sessions");
export const CHECKPOINT_LIMIT = 64 * 1024 * 1024;
export const CHECKPOINT_FILE_LIMIT = 20_000;
export const CHECKPOINT_SCAN_BUDGET_MS = 1500;
// Runtime state only: .claude/commands and .opencode/plugins remain user content.
export const CHECKPOINT_EXCLUDED_DIRS = [".git", ".clef", ".omo", "node_modules", ".venv", "venv", "dist", "build", "vendor", "__pycache__", ".pytest_cache", ".next", ".nuxt"];
export const CHECKPOINT_RUNTIME_PATHS = [".claude/projects", ".claude/debug", ".claude/todos", ".codex/sessions", ".codex/log", ".opencode/cache", ".opencode/log"];
const DISABLED_MESSAGE = "目录过大，未启用改动追踪";
const idPart = (id) => { if (!/^[\w-]{1,128}$/.test(id)) throw Error("无效的检查点 id"); return id; };
const directory = (id, turn = "") => join(CHECKPOINTS_DIR, idPart(id), "checkpoints", ...(turn ? [idPart(turn)] : []));
const gitDir = (id) => join(directory(id), "shadow.git");
const statePath = (id) => join(directory(id), "tracking.json");
const manifestPath = (id, turn) => join(directory(id, turn), "manifest.json");
const shadowEnv = () => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0",
    GIT_AUTHOR_NAME: "Clef", GIT_AUTHOR_EMAIL: "checkpoint@local", GIT_COMMITTER_NAME: "Clef", GIT_COMMITTER_EMAIL: "checkpoint@local" };
  for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG_COUNT"]) delete env[key];
  return env;
};
function budgetError() { return Object.assign(Error("checkpoint budget exceeded"), { code: "CHECKPOINT_LIMIT" }); }
function run(bin, args, { deadline, env = shadowEnv(), input, maxFiles, fence = () => {}, isCancelled = () => false, allowExit1 = false } = {}) {
  fence();
  return new Promise((resolve, reject) => {
    const executable = bin === "git" ? gitExecutable() : bin;
    if (!executable) { reject(Error("未检测到 Git")); return; }
    const remaining = deadline - performance.now(); if (remaining <= 0) { reject(budgetError()); return; }
    const child = spawn(executable, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    const chunks = []; let bytes = 0, count = 0, error, stderr = "";
    const stop = (e) => { error ||= e; child.kill("SIGKILL"); };
    const timer = setTimeout(() => stop(budgetError()), remaining);
    const cancellation = setInterval(() => { if (isCancelled()) stop(Object.assign(Error("checkpoint cancelled"), { code: "CHECKPOINT_CANCELLED" })); }, 25);
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (maxFiles) { for (const c of chunk) if (c === 0) count++; if (count >= maxFiles) stop(budgetError()); }
      if (bytes > CHECKPOINT_LIMIT) stop(budgetError()); else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.stdin.on("error", () => {}); child.stdin.end(input);
    child.once("error", (e) => { error ||= e; });
    child.once("close", (code) => {
      clearTimeout(timer); clearInterval(cancellation);
      try { fence(); } catch (e) { reject(e); return; }
      if (error) reject(error);
      else if (code && !(allowExit1 && code === 1)) reject(Error(stderr || `git exited ${code}`));
      else resolve({ output: Buffer.concat(chunks), code });
    });
  });
}
const git = async (cp, args, extra = {}) => (await run("git", ["--git-dir", gitDir(cp.sessionId), "--work-tree", cp.cwd,
  "-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", "-c", "maintenance.auto=false", ...args], { ...cp.options, ...extra })).output;
async function ignoredConfig(cp) {
  const patterns = [...CHECKPOINT_EXCLUDED_DIRS.map((p) => `${p}/`), ...CHECKPOINT_RUNTIME_PATHS.map((p) => `${p}/`)];
  // Only these read-only queries use user configuration. Snapshot writes always use shadowEnv.
  const global = await run("git", ["config", "--global", "--path", "--get", "core.excludesFile"], { ...cp.options, env: process.env, allowExit1: true });
  const globalPath = global.output.toString().trim() || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "git/ignore");
  try { patterns.push(await readFile(globalPath, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
  const project = await run("git", ["-C", cp.cwd, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"], cp.options).catch(() => null);
  if (project) { try { patterns.push(await readFile(project.output.toString().trim(), "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; } }
  return patterns.join("\n") + "\n";
}
async function initialize(cp) {
  if (existsSync(join(gitDir(cp.sessionId), "HEAD"))) return;
  const exclude = await ignoredConfig(cp);
  await run("git", ["init", "--bare", "--quiet", "--initial-branch=checkpoints", gitDir(cp.sessionId)], cp.options);
  cp.options.fence(); await writeFile(join(gitDir(cp.sessionId), "info/exclude"), exclude, { mode: 0o600 });
}
async function objectBytes(path, deadline) {
  let total = 0;
  const entries = await readdir(path, { withFileTypes: true });
  for (let start = 0; start < entries.length; start += 64) {
    if (performance.now() >= deadline) throw budgetError();
    const sizes = await Promise.all(entries.slice(start, start + 64).map(async (item) => item.isDirectory() ? objectBytes(join(path, item.name), deadline) : (await stat(join(path, item.name))).size));
    total += sizes.reduce((a, b) => a + b, 0);
    if (total > CHECKPOINT_LIMIT) return total;
  }
  if (performance.now() >= deadline) throw budgetError();
  return total;
}
async function signatures(cwd, paths, deadline) {
  const entries = [];
  for (let start = 0; start < paths.length; start += 64) {
    if (performance.now() >= deadline) throw budgetError();
    entries.push(...await Promise.all(paths.slice(start, start + 64).map(async (path) => { try { const s = await stat(join(cwd, path)); return [path, `${s.mtimeMs}:${s.size}`]; } catch (e) { if (e.code !== "ENOENT") throw e; return [path, ""]; } })));
  }
  if (performance.now() >= deadline) throw budgetError();
  return Object.fromEntries(entries);
}
async function snapshot(cp) {
  const state = readJsonSafe(statePath(cp.sessionId), {});
  let ignoredPaths = new Set();
  let watched = state.watched;
  const rescan = !watched || JSON.stringify(await signatures(cp.cwd, Object.keys(watched), cp.options.deadline)) !== JSON.stringify(watched);
  if (rescan) {
    const names = await git(cp, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { maxFiles: CHECKPOINT_FILE_LIMIT });
    const dirs = new Set(["."]);
    for (const path of names.toString().split("\0").filter(Boolean)) {
      if (performance.now() >= cp.options.deadline) throw budgetError();
      for (let d = dirname(path); d !== "."; d = dirname(d)) dirs.add(d);
    }
    watched = await signatures(cp.cwd, [...dirs].flatMap((d) => [d, join(d, ".gitignore")]), cp.options.deadline);
    if (state.commit) {
      const excluded = await git(cp, ["ls-files", "--cached", "--ignored", "--exclude-standard", "-z"]);
      if (excluded.length) {
        ignoredPaths = new Set(excluded.toString().split("\0"));
        await git(cp, ["update-index", "--force-remove", "-z", "--stdin"], { input: excluded });
      }
    }
  }
  await git(cp, ["add", "--all", "--", "."]);
  const index = await readFile(join(gitDir(cp.sessionId), "index")).catch((e) => { if (e.code !== "ENOENT") throw e; return null; });
  if (index && index.readUInt32BE(8) >= CHECKPOINT_FILE_LIMIT) throw budgetError();
  // No writer can alter this staged tree until the snapshot completes. Read its
  // stats while Git commits it; expanded patches/restore still use both commits.
  const [commit, raw] = await Promise.all([
    (async () => {
      await git(cp, ["commit", "--quiet", "--no-verify", "--allow-empty", "-m", "Clef checkpoint"]);
      const commit = (await readFile(join(gitDir(cp.sessionId), "refs/heads/checkpoints"), "utf8")).trim();
      if ((cp.finishing || rescan) && await objectBytes(join(gitDir(cp.sessionId), "objects"), cp.options.deadline) > CHECKPOINT_LIMIT) throw budgetError();
      return commit;
    })(),
    cp.finishing ? git(cp, ["diff", "--cached", "--no-renames", "--numstat", "-z", cp.beforeCommit, "--"]) : null,
  ]);
  cp.options.fence(); atomicWriteJson(statePath(cp.sessionId), { cwd: cp.cwd, commit, watched }, { mode: 0o600 });
  return { commit, ignoredPaths, raw };
}
function publish(cp, value) { cp.options.fence(); atomicWriteJson(manifestPath(cp.sessionId, cp.turnId), value, { mode: 0o600 }); }
function disable(cp, reason) {
  cp.options.fence();
  const value = { version: 2, sessionId: cp.sessionId, turnId: cp.turnId, cwd: cp.cwd, ready: true, disabled: true, reason, message: DISABLED_MESSAGE, complete: false, files: [] };
  atomicWriteJson(statePath(cp.sessionId), { disabled: true, reason, message: DISABLED_MESSAGE }, { mode: 0o600 });
  atomicWriteJson(join(directory(cp.sessionId), "index.json"), {}, { mode: 0o600 }); publish(cp, value);
  // Only private data is removed; cleanup cannot delay command delivery.
  void rm(gitDir(cp.sessionId), { recursive: true, force: true }).catch(() => {});
  return { ...cp, disabled: true, manifest: value };
}
function failed(cp, error) { if (error.code === "STALE_LEASE") throw error; if (error.code === "CHECKPOINT_CANCELLED") return null; return disable(cp, error.code === "CHECKPOINT_LIMIT" ? "limit" : "unavailable"); }
export async function beginCheckpoint(sessionId, turnId, cwd, { budgetMs = CHECKPOINT_SCAN_BUDGET_MS, fence = () => {}, isCancelled } = {}) {
  const cp = { sessionId, turnId, cwd: resolve(cwd), options: { deadline: performance.now() + budgetMs, fence, isCancelled } };
  await mkdir(directory(sessionId, turnId), { recursive: true, mode: 0o700 });
  const state = readJsonSafe(statePath(sessionId), {}), old = readCheckpoint(sessionId, turnId);
  if (state.disabled || cp.cwd === sep || cp.cwd === resolve(homedir())) return disable(cp, state.reason || "broad-directory");
  if (old?.beforeCommit && !old.ready) return { ...cp, beforeCommit: old.beforeCommit };
  try {
    await initialize(cp);
    const { commit } = await snapshot(cp); cp.beforeCommit = commit;
    publish(cp, { version: 2, sessionId, turnId, cwd: cp.cwd, beforeCommit: commit, ready: false, capturedAtMs: Date.now() });
    return cp;
  } catch (error) { return failed(cp, error); }
}
export async function finishCheckpoint(cp) {
  if (!cp) return null;
  if (cp.disabled) return checkpointSummary(cp.manifest);
  cp.options.deadline = performance.now() + CHECKPOINT_SCAN_BUDGET_MS;
  cp.finishing = true;
  try {
    const { commit, ignoredPaths, raw } = await snapshot(cp);
    const records = raw.toString().split("\0").filter(Boolean), files = [];
    for (const row of records) {
      const match = row.match(/^([^\t]+)\t([^\t]+)\t([\s\S]+)$/); if (!match) continue;
      files.push({ ...(isImagePath(match[3]) && !existsSync(join(cp.cwd, match[3])) ? { deleted: true } : {}), path: match[3], added: Number(match[1]) || 0, removed: Number(match[2]) || 0, binary: match[1] === "-" });
    }
    for (let i = files.length - 1; i >= 0; i--) if (ignoredPaths.has(files[i].path)) files.splice(i, 1);
    const manifest = { ...readCheckpoint(cp.sessionId, cp.turnId), afterCommit: commit, ready: true, complete: true, completedAtMs: Date.now(), files };
    publish(cp, manifest);
    const index = readJsonSafe(join(directory(cp.sessionId), "index.json"), {}); index[cp.turnId] = true;
    cp.options.fence(); atomicWriteJson(join(directory(cp.sessionId), "index.json"), index, { mode: 0o600 });
    return checkpointSummary(manifest);
  } catch (error) { const result = failed(cp, error); return result ? checkpointSummary(result.manifest) : null; }
}
export function readCheckpoint(sessionId, turnId) { return readJsonSafe(manifestPath(sessionId, turnId), null); }
export function checkpointAvailability(sessionId) { return readJsonSafe(statePath(sessionId), {}).disabled || !existsSync(gitDir(sessionId)) ? {} : readJsonSafe(join(directory(sessionId), "index.json"), {}); }
export function checkpointSummary(manifest) {
  if (!manifest?.ready) return null;
  return { turnId: manifest.turnId, disabled: manifest.disabled === true, message: manifest.message || "", fileCount: manifest.files.length,
    added: manifest.files.reduce((n, f) => n + f.added, 0), removed: manifest.files.reduce((n, f) => n + f.removed, 0), restorable: manifest.complete === true, files: manifest.files };
}
export async function checkpointDiff(sessionId, turnId) {
  const manifest = readCheckpoint(sessionId, turnId), result = checkpointSummary(manifest);
  if (!result || !manifest.beforeCommit) return result;
  const cp = { sessionId, cwd: manifest.cwd, options: { deadline: performance.now() + 5000 } }; let remaining = 2 * 1024 * 1024;
  const files = [];
  for (const file of result.files) {
    const raw = await git(cp, ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", manifest.beforeCommit, manifest.afterCommit, "--", file.path]);
    const diff = raw.subarray(0, Math.max(0, Math.min(remaining, 120000))).toString(); remaining -= Buffer.byteLength(diff);
    files.push({ ...file, diff });
  }
  return { ...result, files };
}
export function previewRestore(sessionId, turnIds) {
  const selected = turnIds.map((id) => readCheckpoint(sessionId, id));
  if (!selected.length || readJsonSafe(statePath(sessionId), {}).disabled || selected.some((m) => !m?.ready || !m.complete || !m.beforeCommit)) return { ok: false, error: "这些轮次的检查点已不可恢复" };
  const files = new Map();
  for (const m of selected) for (const f of m.files) if (!files.has(f.path)) files.set(f.path, { ...f, cwd: m.cwd, beforeCommit: m.beforeCommit });
  return { ok: true, files: [...files.values()], turnIds };
}
export async function restoreCheckpoint(sessionId, turnIds) {
  const preview = previewRestore(sessionId, turnIds); if (!preview.ok) throw Error(preview.error);
  const groups = new Map();
  for (const file of preview.files) {
    if (!resolve(file.cwd, file.path).startsWith(resolve(file.cwd) + sep)) throw Error("检查点路径超出工作目录");
    const group = groups.get(file.beforeCommit) || { cwd: file.cwd, paths: [] }; group.paths.push(file.path); groups.set(file.beforeCommit, group);
  }
  for (const [commit, group] of groups) {
    const cp = { sessionId, cwd: group.cwd, options: { deadline: performance.now() + 5000 } };
    const present = (await git(cp, ["ls-tree", "-r", "--name-only", "-z", commit, "--", ...group.paths])).toString().split("\0");
    const restore = group.paths.filter((path) => present.includes(path));
    if (restore.length) await git(cp, ["restore", `--source=${commit}`, "--worktree", "--", ...restore]);
    for (const path of group.paths.filter((path) => !present.includes(path))) { try { await unlink(join(group.cwd, path)); } catch (e) { if (e.code !== "ENOENT") throw e; } }
  }
  return preview.files.map((f) => f.path);
}
export function deleteCheckpoints(sessionId) { const path = join(CHECKPOINTS_DIR, idPart(sessionId)); if (existsSync(path)) rmSync(path, { recursive: true }); }

/** The shadow objects remain in the session; only work-tree paths move. */
export async function relocateCheckpoints(sessionId, cwd) {
  let entries; try { entries = await readdir(directory(sessionId), { withFileTypes: true }); } catch (e) { if (e.code === "ENOENT") return; throw e; }
  for (const entry of entries.filter((e) => e.isDirectory() && e.name !== "shadow.git")) {
    const path = manifestPath(sessionId, entry.name), manifest = readJsonSafe(path, null);
    if (manifest) atomicWriteJson(path, { ...manifest, cwd });
  }
  const path = statePath(sessionId), tracking = readJsonSafe(path, null);
  if (tracking) atomicWriteJson(path, { ...tracking, cwd });
}
