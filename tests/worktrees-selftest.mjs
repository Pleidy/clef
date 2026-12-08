#!/usr/bin/env node
/** Repository-local lifecycle and Git metadata isolation; all Git writes use temporary repositories. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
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
  assert(created.workspaceNotice.includes("工作树不包含被 git 忽略的文件"));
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

  const includeRepo = join(root, "include-repo"); mkdirSync(includeRepo); git(includeRepo, "init", "-q", "-b", "main");
  put(join(includeRepo, ".gitignore"), ".env\nnode_modules/\nbig/\n"); put(join(includeRepo, "tracked.txt"), "tracked");
  git(includeRepo, "add", "-A"); git(includeRepo, "commit", "-qm", "include base");
  put(join(includeRepo, ".env"), "secret fixture"); put(join(includeRepo, "node_modules/pkg/index.js"), "dependency fixture");
  put(join(includeRepo, "plain.txt"), "untracked code"); put(join(includeRepo, "big/file"), "large"); truncateSync(join(includeRepo, "big/file"), 10 * 1024 * 1024);
  put(join(includeRepo, ".worktreeinclude"), ".env\n.env\nnode_modules\nplain.txt\ntracked.txt\n*.env\nnode_?\n../outside\n.git\n.git/info\n/absolute\n");
  const included = make("included", includeRepo);
  assert.equal(readFileSync(join(included.worktree, ".env"), "utf8"), "secret fixture");
  assert.equal(readFileSync(join(included.worktree, "node_modules/pkg/index.js"), "utf8"), "dependency fixture");
  assert(!existsSync(join(included.worktree, "plain.txt"))); assert.equal(readFileSync(join(included.worktree, "tracked.txt"), "utf8"), "tracked");
  for (const path of ["plain.txt", "tracked.txt", "*.env", "node_?", "../outside", ".git", "/absolute"]) assert(included.workspaceNotice.includes(path));
  put(join(includeRepo, ".worktreeinclude"), "");
  const copied = make("fallback-copy", includeRepo);
  put(join(includeRepo, ".worktreeinclude"), ".env\nnode_modules/\nbig/\n");
  copied.workspaceNotice = worktrees.includeIgnoredFiles(includeRepo, copied.worktree, true, {
    canClone: () => false, clone: () => assert.fail("non-APFS must never invoke cp -c"),
  });
  assert.equal(readFileSync(join(copied.worktree, ".env"), "utf8"), "secret fixture");
  assert(existsSync(join(copied.worktree, "node_modules/pkg/index.js"))); assert(!existsSync(join(copied.worktree, "big")));
  assert(copied.workspaceNotice.includes("普通复制 <10MB") && copied.workspaceNotice.includes("跳过 ≥10MB"));
  assert(worktrees.discardWorktree(included, true).cleaned && worktrees.discardWorktree(copied, true).cleaned);
  console.log("PASS P3 worktree includes: ignored literal paths cloned; untracked/tracked code and invalid paths skipped; duplicate entries preserve files; non-APFS copies small items and skips large directories with notices");

  for (const detached of [false, true]) {
    const path = join(root, detached ? "detached" : "empty"); mkdirSync(path); git(path, "init", "-q", "-b", "main");
    if (detached) { put(join(path, "base"), "base"); git(path, "add", "-A"); git(path, "commit", "-qm", "base"); git(path, "checkout", "--detach"); }
    const error = detached ? /detached HEAD/ : /尚无提交/;
    assert.throws(() => runner.makeWorktree(path, "codex", "explicit", randomUUID()), error);
    const forced = await runner.startWorkerSession({ provider: "codex", cwd: path, prompt: "explicit worktree", isolation: "worktree" });
    assert(!forced.ok && error.test(forced.error));
    const writer = await start({ cwd: path, prompt: "FIXTURE_GATE hold source" });
    await until(() => store.getSessionMeta(writer.sessionId)?.dispatchAllowed);
    const queued = await start({ cwd: path, prompt: "queued after unavailable worktree", conflictPolicy: "worktree" });
    assert(queued.queued && !queued.isolation); assert(error.test(queued.workspaceNotice) && queued.workspaceNotice.includes("退回排队"));
    const beforePromotion = JSON.stringify(store.readLiveState(queued.sessionId));
    const promotion = await runner.promoteQueuedToWorktree(queued.sessionId);
    assert(!promotion.ok && error.test(promotion.error));
    assert.equal(JSON.stringify(store.readLiveState(queued.sessionId)), beforePromotion);
    release(writer.sessionId); await done(writer.sessionId); await done(queued.sessionId);
  }
  console.log("PASS P4 worktree preflight: empty/detached repositories return clear explicit errors; conflicting automatic isolation queues and explains why");

  const grants = make("sandbox-metadata"), common = realpathSync(join(repo, ".git"));
  for (const [provider, path] of [["codex", "codex"], ["antigravity", "antigravity"], ["dsh", "dsh"]]) {
    const adapter = await import(`../adapters/${path}.mjs`);
    for (const permissionMode of ["auto", "accept-edits", "read-only", "turbo"]) for (const mode of ["new", "resume"]) {
      const command = adapter.buildCommand({ prompt: "grant fixture", cwd: grants.cwd, permissionMode, mode, nativeSessionId: "fixture", capabilities: {} });
      assert(!command.args.some((arg) => arg.includes(common)), `${provider}/${mode}/${permissionMode}: do not expose the main Git directory`);
      if (provider === "codex") assert(!command.args.some((arg) => arg.startsWith("sandbox_workspace_write.writable_roots=")));
    }
  }
  assert(worktrees.discardWorktree(grants, true).cleaned);
  console.log("PASS review 2 Git metadata isolation: Codex/agy/dsh never add the main .git path to new/resumed argv in any permission mode");

  const deletion = seed(make("delete-session"));
  assert.equal((await post(`/api/delete?id=${deletion}`, {})).status, 409);
  assert(runner.cleanupSessionWorktree({ sessionId: deletion, force: true }).cleaned);
  assert.equal((await post(`/api/delete?id=${deletion}`, {})).status, 200);
  console.log("PASS P6 worktree deletion: HTTP 409 until merged/discarded, then deletion succeeds");

  const successful = make("merge-success"), successId = seed(successful, "实现上传");
  const blockedDelete = await post(`/api/delete?id=${successId}`, {});
  assert.equal(blockedDelete.status, 409); assert(blockedDelete.data.error.includes("先合并或放弃工作树")); assert(store.getSessionMeta(successId));
  assert(!store.deleteBridgeSession(successId), "bulk history deletion must preserve the worktree entry too");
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

  let resumed;
  git(repo, "checkout", "--detach", baseCommit);
  try {
    resumed = await start({ sessionId: successId }); await done(resumed.sessionId);
    assert.equal(git(repo, "branch", "--show-current"), "");
    assert.equal(git(repo, "rev-parse", "HEAD"), baseCommit);
  } finally { git(repo, "checkout", "main"); }
  assert.equal(resumed.isolation.branch, successful.branch); assert.equal(resumed.isolation.worktree, successful.worktree);
  assert.equal(resumed.isolation.baseCommit, sourceHead); assert.equal(resumed.workspaceNotice, "已重新创建工作树");
  assert.equal(resumed.isolation.workspaceNotice, "", "missing .worktreeinclude hint is only shown at first creation");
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
  console.log("PASS review 5 worktrees resume: detached source uses recorded baseBranch; missing include hint only at first creation; latest branch and retained-name suffix preserved");


  const parent = await start({ prompt: "FIXTURE_GATE root shared worktree", isolation: "worktree" });
  await until(() => store.getSessionMeta(parent.sessionId)?.dispatchAllowed);
  await until(() => existsSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl")) && readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").includes(parent.sessionId));
  const invocation = readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").map(JSON.parse).find((row) => row.session === parent.sessionId);
  assert.equal(invocation.worktreePath, parent.isolation.worktree); assert.equal(invocation.repoPath, parent.isolation.repoCwd);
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
