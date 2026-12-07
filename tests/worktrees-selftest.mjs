#!/usr/bin/env node
/** Repository-local lifecycle and sandbox grants; all Git writes use temporary repositories. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "clef-worktrees-")));
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"),
  BRIDGE_CODEX_HOME: join(root, "codex-home"), CLEF_UPDATER_DISABLED: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" });
installFakeClis(root);
const socket = createServer(); await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(socket.address().port); await new Promise((resolve) => socket.close(resolve));
const worktrees = await import("../core/worktrees.mjs"), runner = await import("../core/runner.mjs"), store = await import("../core/store.mjs");
const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}`;
const token = (await (await fetch(url)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = async (path, body, auth = true) => {
  const response = await fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { "X-Bridge-Token": token } : {}) }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const put = (file, data) => { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, data); };
const repo = join(root, "repository"); mkdirSync(repo); git(repo, "init", "-q", "-b", "main");
put(join(repo, "file.txt"), "base\n"); put(join(repo, "untouched.txt"), "base\n"); put(join(repo, "sub/code.txt"), "base\n");
git(repo, "add", "-A"); git(repo, "commit", "-qm", "base");
const baseCommit = git(repo, "rev-parse", "HEAD");
const make = (label, cwd = repo) => ({ mode: "worktree", ...runner.makeWorktree(cwd, "codex", label, randomUUID().slice(0, 8)) });
const seed = (isolation, title = "会话标题") => {
  const sessionId = randomUUID(), turnId = `fixture-${sessionId}`;
  store.upsertSessionMeta(sessionId, { provider: "codex", title, cwd: isolation.cwd, isolation, permissionMode: "auto", sessionRole: "worker", status: "completed", activeTurnId: turnId });
  store.writeLiveState(sessionId, { sessionId, turnId, provider: "codex", status: "completed", cwd: isolation.cwd, isolation });
  return sessionId;
};
const until = async (predicate) => {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) { const result = predicate(); if (result) return result; await new Promise((resolve) => setTimeout(resolve, 25)); }
  throw new Error("temporary Worker did not reach its expected state");
};
const done = (id) => until(() => store.readLiveState(id)?.status === "completed");
const pids = new Set(), clients = [];
const start = async (input) => {
  const result = await runner.startWorkerSession({ provider: "codex", prompt: "fixture worktree task", cwd: repo, ...input });
  assert(result.ok, result.error); if (result.pid) pids.add(result.pid); return result;
};
const release = (id) => put(join(process.env.CLEF_FIXTURE_DIR, `${id}.release`), "go");

try {
  put(join(repo, "file.txt"), "uncommitted source\n"); put(join(repo, "local.txt"), "source only\n");
  const created = runner.makeWorktree(join(repo, "sub"), "codex", "fallback", "abcdef123", { title: "Fix Uploader!" });
  assert.equal(created.worktree, join(repo, ".clef/worktrees/fix-uploader-abcdef12"));
  assert.equal(created.branch, "clef/fix-uploader-abcdef12");
  assert.equal(created.cwd, join(created.worktree, "sub"));
  assert.equal(created.baseBranch, "main"); assert.equal(created.baseCommit, baseCommit);
  assert(created.workspaceWarning.includes("主工作区有 2 项未提交改动"));
  assert.equal(readFileSync(join(created.worktree, "file.txt"), "utf8"), "base\n");
  assert(!existsSync(join(created.worktree, "local.txt"))); assert(!existsSync(join(repo, ".gitignore")));
  assert.equal(readFileSync(join(repo, ".git/info/exclude"), "utf8").split("\n").filter((line) => line === ".clef/").length, 1);
  assert(!git(repo, "status", "--short").includes(".clef"));
  const fallback = runner.makeWorktree(repo, "codex", "Fallback Label", "11223344", { title: "中文任务" });
  assert.equal(fallback.branch, "clef/fallback-label-11223344");
  assert(worktrees.discardWorktree(created, true).cleaned); assert(worktrees.discardWorktree(fallback, true).cleaned);
  put(join(repo, "file.txt"), "base\n"); unlinkSync(join(repo, "local.txt"));
  const linked = join(root, "linked-source"); git(repo, "worktree", "add", "-b", "linked", linked, "HEAD");
  const fromLinked = make("from-linked", join(linked, "sub"));
  assert(fromLinked.worktree.startsWith(join(linked, ".clef/worktrees/"))); assert.equal(fromLinked.baseBranch, "linked");
  assert.equal(readFileSync(join(repo, ".git/info/exclude"), "utf8").split("\n").filter((line) => line === ".clef/").length, 1);
  assert(worktrees.discardWorktree(fromLinked, true).cleaned);
  console.log("PASS worktrees create: repository path; slug/fallback; subdirectory cwd; source dirty notice without copying; common-dir exclude is idempotent for linked source; gitignore untouched");

  const successful = make("merge-success"), successId = seed(successful, "实现上传");
  put(join(successful.worktree, "committed.txt"), "committed\n"); git(successful.worktree, "add", "-A"); git(successful.worktree, "commit", "-qm", "worker change");
  put(join(successful.worktree, "pending.txt"), "auto commit\n"); put(join(repo, "untouched.txt"), "unrelated source edit\n");
  const beforeHead = git(repo, "rev-parse", "HEAD");
  assert.equal((await post("/api/session/merge-worktree", { sessionId: successId }, false)).status, 403);
  const preview = await post("/api/session/merge-worktree", { sessionId: successId });
  assert(preview.data.needsConfirm); assert.equal(preview.data.summary.commitCount, 1);
  assert(preview.data.summary.files.includes("pending.txt")); assert(preview.data.summary.shortstat.includes("file"));
  assert.equal(git(repo, "rev-parse", "HEAD"), beforeHead); assert(git(successful.worktree, "status", "--short"));
  const merged = await post("/api/session/merge-worktree", { sessionId: successId, confirm: true });
  assert(merged.data.merged, merged.data.error); assert(merged.data.cleaned);
  assert(!existsSync(successful.worktree)); assert(!git(repo, "branch", "--list", successful.branch));
  assert.equal(readFileSync(join(repo, "pending.txt"), "utf8"), "auto commit\n");
  assert.equal(readFileSync(join(repo, "untouched.txt"), "utf8"), "unrelated source edit\n");
  assert.equal(git(repo, "log", "-1", "--format=%P").split(" ").length, 2);
  assert.equal(git(repo, "log", "-1", "--format=%s", "HEAD^2"), "clef: 实现上传");
  assert(store.getSessionMeta(successId).isolation.mergedAtMs); assert(store.readLiveState(successId).isolation.cleanedAtMs);
  put(join(repo, "untouched.txt"), "base\n");

  const wrong = make("wrong-branch"), wrongId = seed(wrong);
  put(join(wrong.worktree, "wrong.txt"), "saved before refusing\n");
  git(repo, "branch", "other"); git(repo, "symbolic-ref", "HEAD", "refs/heads/other");
  const wrongResult = runner.mergeSessionWorktree({ sessionId: wrongId, confirm: true });
  assert(!wrongResult.ok); assert(wrongResult.error.includes("必须切回 main"));
  assert.equal(git(wrong.worktree, "log", "-1", "--format=%s"), "clef: 会话标题");
  assert(existsSync(wrong.worktree)); git(repo, "symbolic-ref", "HEAD", "refs/heads/main");
  assert(runner.cleanupSessionWorktree({ sessionId: wrongId, force: true }).cleaned);
  const dirty = make("dirty-main"), dirtyId = seed(dirty);
  put(join(dirty.worktree, "file.txt"), "worker\n"); put(join(repo, "file.txt"), "source dirty\n");
  const refused = runner.mergeSessionWorktree({ sessionId: dirtyId, confirm: true });
  assert.deepEqual(refused.conflictingFiles, ["file.txt"]); assert(!refused.ok);
  assert.equal(readFileSync(join(repo, "file.txt"), "utf8"), "source dirty\n"); assert(existsSync(dirty.worktree));
  put(join(repo, "file.txt"), "base\n"); assert(runner.cleanupSessionWorktree({ sessionId: dirtyId, force: true }).cleaned);
  const conflict = make("merge-conflict"), conflictId = seed(conflict);
  put(join(conflict.worktree, "file.txt"), "worker conflict\n");
  put(join(repo, "file.txt"), "source conflict\n"); git(repo, "add", "file.txt"); git(repo, "commit", "-qm", "source conflict");
  const sourceHead = git(repo, "rev-parse", "HEAD");
  const failed = await post("/api/session/merge-worktree", { sessionId: conflictId, confirm: true });
  assert(!failed.data.ok); assert.deepEqual(failed.data.conflictFiles, ["file.txt"]); assert(failed.data.error.includes("已中止合并"));
  assert.equal(git(repo, "rev-parse", "HEAD"), sourceHead); assert.equal(git(repo, "status", "--porcelain"), "");
  assert(!existsSync(join(repo, ".git/MERGE_HEAD"))); assert(existsSync(conflict.worktree)); assert(git(repo, "branch", "--list", conflict.branch));
  const discardPreview = runner.cleanupSessionWorktree({ sessionId: conflictId });
  assert(discardPreview.needsConfirm); assert.equal(discardPreview.summary.commitCount, 1);
  put(join(conflict.worktree, "discarded.txt"), "uncommitted\n");
  assert((await post("/api/session/discard-worktree", { sessionId: conflictId, force: true })).data.cleaned);
  assert(!existsSync(conflict.worktree)); assert(!git(repo, "branch", "--list", conflict.branch));
  console.log("PASS worktrees merge/discard: authenticated preview/confirmation; auto commit and no-ff merge; unrelated source edit preserved; branch/dirty-file refusal; conflict abort preserves checkout/branch; confirmed discard deletes both");

  const resumed = await start({ sessionId: successId }); await done(resumed.sessionId);
  assert.equal(resumed.isolation.branch, successful.branch); assert.equal(resumed.isolation.worktree, successful.worktree);
  assert.equal(resumed.isolation.baseCommit, sourceHead); assert.equal(resumed.workspaceNotice, "已重新创建工作树");
  assert(!resumed.isolation.mergedAtMs && !resumed.isolation.cleanedAtMs);
  assert(readFileSync(store.eventsPath(successId), "utf8").includes("已重新创建工作树"));
  assert(runner.cleanupSessionWorktree({ sessionId: successId, force: true }).cleaned);
  const resumedDiscard = await start({ sessionId: conflictId }); await done(resumedDiscard.sessionId);
  assert.equal(resumedDiscard.isolation.branch, conflict.branch); assert.equal(resumedDiscard.isolation.baseCommit, sourceHead);
  assert(runner.cleanupSessionWorktree({ sessionId: conflictId, force: true }).cleaned);
  const missing = make("external-removal"), missingId = seed(missing);
  git(repo, "worktree", "remove", missing.worktree); // The old branch deliberately remains.
  const recreated = await start({ sessionId: missingId }); await done(recreated.sessionId);
  assert.equal(recreated.isolation.branch, `${missing.branch}-2`); assert(git(repo, "branch", "--list", missing.branch));
  assert(runner.cleanupSessionWorktree({ sessionId: missingId, force: true }).cleaned);
  console.log("PASS worktrees resume: merged/discarded sessions recreate from latest base branch with visible event; retained branch gets a suffix");


  const parent = await start({ prompt: "FIXTURE_GATE root shared worktree", isolation: "worktree" });
  await until(() => store.getSessionMeta(parent.sessionId)?.dispatchAllowed);
  const actor = { sessionId: parent.sessionId, rootSessionId: parent.sessionId, turnId: parent.turnId };
  const child = await start({ prompt: "descendant on root checkout", cwd: linked, isolation: "worktree", dispatchFrom: actor }); await done(child.sessionId);
  assert.equal(child.cwd, parent.cwd); assert.equal(child.isolation.worktree, parent.isolation.worktree); assert(!child.queued);
  const nested = await runner.startBatch({ provider: "codex", cwd: linked, dispatchFrom: actor, isolation: "worktree", tasks: [{ prompt: "nested batch A" }, { prompt: "nested batch B" }] });
  assert(nested.ok, nested.error); assert(nested.batch.tasks.every((task) => task.worktree === parent.isolation.worktree));
  await Promise.all(nested.batch.tasks.map((task) => done(task.sessionId)));
  assert(!runner.mergeSessionWorktree({ sessionId: child.sessionId, confirm: true }).ok, "active root still owns the shared worktree");
  release(parent.sessionId); await done(parent.sessionId);
  assert(runner.cleanupSessionWorktree({ sessionId: parent.sessionId, force: true }).cleaned);
  assert(store.getSessionMeta(child.sessionId).isolation.cleanedAtMs);
  // A lone "auto" batch task has no conflict and edits the checkout directly.
  const solo = await runner.startBatch({ provider: "codex", cwd: repo, tasks: [{ label: "solo", prompt: "batch direct" }] });
  assert(solo.ok, solo.error); assert(!solo.batch.tasks[0].worktree); await done(solo.batch.tasks[0].sessionId);
  assert.equal(store.getSessionMeta(solo.batch.tasks[0].sessionId).isolation, null); assert.equal(store.getSessionMeta(solo.batch.tasks[0].sessionId).cwd, repo);
  // Two concurrent writers conflict: one keeps the checkout, the other gets its own worktree at launch.
  const batch = await runner.startBatch({ provider: "codex", cwd: repo, tasks: [{ label: "same", prompt: "FIXTURE_GATE batch A" }, { label: "same", prompt: "FIXTURE_GATE batch B" }], maxParallel: 2 });
  assert(batch.ok, batch.error);
  const ids = batch.batch.tasks.map((task) => task.sessionId);
  await until(() => ids.every((id) => ["running", "starting"].includes(store.readLiveState(id)?.status)));
  const isolated = ids.filter((id) => store.getSessionMeta(id).isolation?.worktree);
  assert.equal(isolated.length, 1, "exactly the conflicting task is isolated");
  ids.forEach(release); await Promise.all(ids.map(done));
  const task = store.readJsonSafe(store.batchPath(batch.batch.id)).tasks.find((entry) => entry.sessionId === isolated[0]);
  assert(task.worktree); assert.equal(store.getSessionMeta(task.sessionId).isolation.baseBranch, "main");
  assert((await post("/api/batch/cleanup", { batchId: batch.batch.id, taskIndex: task.index })).data.needsConfirm);
  assert((await post("/api/batch/cleanup", { batchId: batch.batch.id, taskIndex: task.index, force: true })).data.cleaned);
  assert(store.getSessionMeta(task.sessionId).isolation.cleanedAtMs);
  console.log("PASS worktrees orchestration: root/descendants and nested batches share checkout and writer lock; active shared checkout blocks cleanup; auto batch tasks edit directly and only a conflicting task gets a worktree; legacy batch cleanup API works");

  const client = mcpClient({ CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", AGENT_BRIDGE_MASTER_SESSION: "" }); clients.push(client);
  put(join(repo, "file.txt"), "mcp source edit\n");
  const started = await client.call("agent_start", { provider: "codex", cwd: repo, isolation: "worktree", prompt: "MCP dirty checkout" });
  assert(!started.isError, toolText(started)); assert(toolText(started).includes("主工作区有 1 项未提交改动"));
  const mcpId = toolText(started).match(/^session_id: (\S+)/m)[1]; await done(mcpId);
  assert(!(await client.call("agent_merge_worktree", { session_id: mcpId })).isError);
  const mcpDiscard = await client.call("agent_discard_worktree", { session_id: mcpId });
  assert(!mcpDiscard.isError); assert(toolText(mcpDiscard).includes("改动和未合并提交将丢失"));
  const discarded = await client.call("agent_discard_worktree", { session_id: mcpId, confirm: true }); assert(!discarded.isError, toolText(discarded));
  const legacyPath = join(store.WORKTREES_DIR, "legacy-layout"); mkdirSync(store.WORKTREES_DIR, { recursive: true });
  git(repo, "worktree", "add", "-b", "agent/legacy", legacyPath, "HEAD");
  const legacyId = seed({ worktree: legacyPath, cwd: legacyPath, branch: "agent/legacy", base: sourceHead, repoCwd: repo });
  assert(runner.cleanupSessionWorktree({ sessionId: legacyId, force: true }).cleaned);
  const legacyResume = await start({ sessionId: legacyId }); await done(legacyId);
  assert(legacyResume.isolation.worktree.startsWith(join(repo, ".clef/worktrees/")));
  assert(legacyResume.isolation.branch.startsWith("clef/"));
  assert(runner.cleanupSessionWorktree({ sessionId: legacyId, force: true }).cleaned);
  console.log("PASS worktrees MCP/compatibility: dirty warning in tool text; merge/discard previews; explicit discard; pre-upgrade global worktree remains manageable");
} finally {
  for (const client of clients) client.close();
  for (const pid of pids) { try { process.kill(pid, 0); process.kill(pid, "SIGTERM"); } catch {} }
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
}
