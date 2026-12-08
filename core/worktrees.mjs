/** Repository-local Git worktree lifecycle, shared by sessions and batches. */
import { execGit } from "./git.mjs";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { WORKTREES_DIR, withDirLock } from "./store-base.mjs";

const gitRaw = (cwd, ...args) => execGit(["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 600_000,
});
const git = (cwd, ...args) => gitRaw(cwd, ...args).trim();
const lines = (text) => text ? text.split("\n") : [];
const paths = (text) => text.split("\0").filter(Boolean);
const slug = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "");
const branchExists = (cwd, branch) => {
  try { git(cwd, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`); return true; } catch { return false; }
};

function status(cwd) {
  const records = paths(gitRaw(cwd, "status", "--porcelain=v1", "-z", "--untracked-files=all"));
  const files = [], changedFiles = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i], file = record.slice(3);
    files.push(file); changedFiles.push(`${record.slice(0, 2)} ${file}`);
    if (/[RC]/.test(record.slice(0, 2))) files.push(records[++i]);
  }
  return { files, changedFiles };
}

export function makeWorktree(cwd, provider, label, id, { title = "", previous = null } = {}) {
  const top = realpathSync(git(cwd, "rev-parse", "--show-toplevel"));
  const commonDir = realpathSync(resolve(cwd, git(cwd, "rev-parse", "--git-common-dir")));
  const exclude = join(commonDir, "info/exclude");
  withDirLock(exclude, () => {
    const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!text.split(/\r?\n/).some((line) => /^\/?\.clef\/$/.test(line.trim()))) {
      appendFileSync(exclude, `${text && !text.endsWith("\n") ? "\n" : ""}.clef/\n`);
    }
  });
  const baseBranch = previous?.baseBranch || git(top, "branch", "--show-current");
  const baseCommit = git(top, "rev-parse", previous?.baseBranch ? `refs/heads/${baseBranch}` : "HEAD");
  const relativeCwd = previous?.relativeCwd ?? (previous ? relative(previous.worktree, previous.cwd || previous.worktree) : relative(top, realpathSync(cwd)));
  const name = previous ? basename(previous.worktree) : `${slug(title) || slug(label) || slug(provider) || "task"}-${slug(id).slice(0, 8) || randomUUID().slice(0, 8)}`;
  const directory = join(top, ".clef/worktrees");
  const branchStem = previous?.branch?.startsWith("clef/") ? previous.branch : `clef/${previous ? slug(name) : name}`;
  let worktree = join(directory, name), branch = branchStem, suffix = 1;
  while (existsSync(worktree) || branchExists(top, branch)) {
    suffix++; branch = `${branchStem}-${suffix}`; worktree = join(directory, `${name}-${suffix}`);
  }
  const changedCount = status(top).changedFiles.length;
  const workspaceWarning = changedCount ? `主工作区有 ${changedCount} 项未提交改动，工作树基于最新提交创建，子会话看不到这些改动；如需包含请先提交` : "";
  mkdirSync(directory, { recursive: true });
  git(top, "worktree", "add", "-b", branch, worktree, baseCommit);
  return { cwd: join(worktree, relativeCwd), relativeCwd, worktree, branch, base: baseCommit, baseCommit, baseBranch, repoCwd: top, workspaceWarning,
    ...(previous ? { recreatedAtMs: Date.now() } : {}) };
}

function managedRepo(task) {
  const repo = task.repoCwd || git(task.worktree, "worktree", "list", "--porcelain").match(/^worktree (.+)$/m)?.[1];
  if (!repo || repo === task.worktree) throw new Error("无法确认原仓库");
  const inside = (root) => { const path = relative(root, task.worktree); return path && path !== ".." && !path.startsWith(`..${sep}`) && !path.startsWith(sep); };
  // Keep cleanup compatible with worktrees created before repository-local storage.
  if (!inside(join(repo, ".clef/worktrees")) && !inside(WORKTREES_DIR)) throw new Error("仅可管理 Clef 创建的 worktree");
  return repo;
}

export function inspectWorktree(task) {
  const repo = managedRepo(task), changed = status(task.worktree);
  const baseBranch = task.baseBranch || git(repo, "branch", "--show-current");
  const target = baseBranch ? `refs/heads/${baseBranch}` : task.baseCommit || task.base;
  const head = git(task.worktree, "rev-parse", "HEAD");
  const mergeBase = git(repo, "merge-base", target, head);
  const unmergedCommits = lines(git(repo, "log", "--oneline", `${target}..${head}`));
  const files = [...new Set([...paths(gitRaw(repo, "diff", "--name-only", "--no-renames", "-z", mergeBase, head)), ...changed.files])];
  return { branch: task.branch, baseBranch, changedFiles: changed.changedFiles, unmergedCommits, commitCount: unmergedCommits.length,
    shortstat: git(task.worktree, "diff", "--shortstat", mergeBase), files };
}

function commitIdentity(cwd) {
  try { if (git(cwd, "config", "user.email")) return []; } catch {}
  return ["-c", "user.name=Clef", "-c", "user.email=clef@localhost"];
}

function errorResult(error) {
  return { ok: false, error: String(error.stderr || error.message || error).trim() };
}

export function mergeWorktree(task, title, confirm = false) {
  try {
    const repo = managedRepo(task);
    const workerBranch = git(task.worktree, "branch", "--show-current");
    if (!task.branch || workerBranch !== task.branch) return { ok: false, error: `工作树当前分支为 ${workerBranch || "detached HEAD"}，必须切回 ${task.branch || "创建时的分支（未记录）"} 后再合并` };
    const summary = inspectWorktree(task);
    if (!confirm) return { ok: true, needsConfirm: true, summary };
    // Commit first so the worker's changes are saved even when the merge is refused below.
    if (summary.changedFiles.length) {
      git(task.worktree, "add", "-A");
      git(task.worktree, ...commitIdentity(task.worktree), "commit", "-m", `clef: ${title}`);
    }
    const current = git(repo, "branch", "--show-current");
    if (!task.baseBranch || current !== task.baseBranch) return { ok: false, error: `主检出当前分支为 ${current || "detached HEAD"}，必须切回 ${task.baseBranch || "创建时的分支（未记录）"} 后再合并` };
    const affected = inspectWorktree(task).files;
    const conflicts = status(repo).files.filter((file) => affected.some((path) => file === path || file.startsWith(`${path}/`) || path.startsWith(`${file}/`)));
    if (conflicts.length) return { ok: false, error: `主检出以下文件有未提交改动，请先提交或移走后再合并：\n${conflicts.join("\n")}`, conflictingFiles: conflicts };
    const mergeHead = resolve(repo, git(repo, "rev-parse", "--git-path", "MERGE_HEAD"));
    if (existsSync(mergeHead)) return { ok: false, error: "主检出有尚未完成的合并，请先完成或中止该合并" };
    try {
      git(repo, ...commitIdentity(repo), "merge", "--no-ff", task.branch, "-m", `merge ${task.branch}: ${title}`);
    } catch (error) {
      const conflictFiles = paths(gitRaw(repo, "diff", "--name-only", "--diff-filter=U", "-z"));
      if (existsSync(mergeHead)) git(repo, "merge", "--abort");
      return { ...errorResult(error), ...(conflictFiles.length ? { error: `合并冲突，已中止合并：\n${conflictFiles.join("\n")}`, conflictFiles } : {}) };
    }
    task.mergedAtMs = Date.now();
    try {
      git(repo, "worktree", "remove", task.worktree);
      git(repo, "branch", "-d", task.branch);
    } catch (error) {
      task.branchRetained = branchExists(repo, task.branch);
      return { ok: true, merged: true, cleaned: false, cleanupWarning: errorResult(error).error, summary };
    }
    task.cleanedAtMs = Date.now(); task.branchRetained = false;
    return { ok: true, merged: true, cleaned: true, summary };
  } catch (error) { return errorResult(error); }
}

export function discardWorktree(task, force = false) {
  try {
    const repo = managedRepo(task);
    let summary;
    try { summary = inspectWorktree(task); }
    catch (error) { if (!force) throw error; }
    if (!force) return { ok: true, needsConfirm: true, summary };
    if (existsSync(task.worktree)) git(repo, "worktree", "remove", "--force", task.worktree);
    else git(repo, "worktree", "prune");
    if (branchExists(repo, task.branch)) git(repo, "branch", "-D", task.branch);
    task.discardedAtMs = task.cleanedAtMs = Date.now(); task.branchRetained = false;
    return { ok: true, cleaned: true, discarded: true, branchRetained: false, summary };
  } catch (error) { return errorResult(error); }
}
