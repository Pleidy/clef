import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { basename, join } from "node:path";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { installFakeClis } from "./fixtures/environment.mjs";

const home = mkdtempSync(join(os.tmpdir(), "clef-turn-git-test-"));
const bin = join(home, "bin"), gh = join(bin, "gh");
let hideGh = false;
const realAccess = fs.accessSync;
fs.accessSync = (file, ...args) => {
  if (basename(String(file)) === "gh" && (hideGh || file !== gh)) throw Error("only the fixture gh is available");
  return realAccess(file, ...args);
};
os.homedir = () => home;
syncBuiltinESMExports();
Object.assign(process.env, { HOME: home, ZDOTDIR: home, CODEX_HOME: join(home, "codex"), CLEF_CODEX_HOME: join(home, "codex-home"),
  BRIDGE_CODEX_HOME: join(home, "codex-home"), CLAUDE_CONFIG_DIR: join(home, "claude"), CLEF_HOME: join(home, ".clef"),
  SHELL: "/bin/bash", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", CLEF_UPDATER_DISABLED: "1", LC_ALL: "C" });
for (const key of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"]) delete process.env[key];
installFakeClis(home);
process.env.PATH = `${bin}:${process.env.PATH}`;

const prBlock = join(home, "block-pr"), receiptFile = join(home, "gh-pr.json"), pushLog = join(home, "pushed");
writeFileSync(gh, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'repo' && args[1] === 'view') { console.log('main'); process.exit(0); }
if (args[0] !== 'pr' || args[1] !== 'create') process.exit(2);
if (fs.existsSync(${JSON.stringify(prBlock)})) { console.error('fixture PR rejected'); process.exit(1); }
fs.writeFileSync(${JSON.stringify(receiptFile)}, JSON.stringify(args));
console.log('https://github.example.test/owner/repo/pull/42');
`, { mode: 0o700 });
writeFileSync(process.env.CLEF_CODEX_BIN, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('codex-cli 0.173.0'); process.exit(0); }
if (!process.argv.includes('sandbox_mode="read-only"')) process.exit(2);
const prompt = require('node:fs').readFileSync(0, 'utf8');
if (!prompt.includes('tracked.txt') || prompt.includes('unrelated.txt')) process.exit(3);
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'提交本轮指定文件'}}));
`, { mode: 0o700 });

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const repo = join(home, "repo"), remote = join(home, "remote.git");
mkdirSync(repo); mkdirSync(remote);
git(repo, "init", "-b", "main"); git(remote, "init", "--bare", "-b", "main");
const setIdentity = () => { git(repo, "config", "user.name", "Clef Fixture"); git(repo, "config", "user.email", "fixture@local.test"); };
setIdentity();
git(repo, "config", "user.useConfigOnly", "true");
const project = join(repo, "project"); mkdirSync(project);
for (const name of ["tracked.txt", "removed.txt", "unrelated.txt"]) writeFileSync(join(project, name), "before\n");
git(repo, "add", "."); git(repo, "commit", "-m", "Fixture baseline");
git(repo, "remote", "add", "origin", remote); git(repo, "push", "origin", "main");

const { beginCheckpoint, finishCheckpoint } = await import("../core/checkpoints.mjs");
const { makeWorktree } = await import("../core/worktrees.mjs");
const { mergeSessionWorktree } = await import("../core/runner.mjs");
const store = await import("../core/store.mjs");
const sessionId = "3ef08a9f-86bc-408a-8888-6faf1881ea1b", turnId = "turn-commit";
const isolation = { mode: "worktree", ...makeWorktree(project, "codex", "fixture", "test-git", { title: "S12 fixture" }) };
const cwd = isolation.cwd;
store.upsertSessionMeta(sessionId, { sessionId, title: "提交这一轮", provider: "codex", cwd, isolation, status: "completed" });
store.appendEvent(sessionId, { type: "turn_start", turnId, prompt: "修改指定文件" });
const checkpoint = await beginCheckpoint(sessionId, turnId, cwd);
writeFileSync(join(cwd, "tracked.txt"), "after\n");
const literalName = "[added] file.txt";
writeFileSync(join(cwd, literalName), "new\n");
unlinkSync(join(cwd, "removed.txt"));
const changes = await finishCheckpoint(checkpoint);
assert.equal(changes.fileCount, 3);
store.appendEvent(sessionId, { type: "turn.changes", turnId, changes });
store.appendEvent(sessionId, { type: "turn_complete", turnId, status: "completed", finalMessage: "改动已完成" });
writeFileSync(join(cwd, "unrelated.txt"), "unrelated staged work\n");
git(cwd, "add", "unrelated.txt");
git(repo, "config", "--unset", "user.name"); git(repo, "config", "--unset", "user.email");

const branch = "feature/from-turn";
git(repo, "switch", "-c", branch);
setIdentity();
writeFileSync(join(repo, "remote-note.txt"), "independent remote update\n");
git(repo, "add", "remote-note.txt"); git(repo, "commit", "-m", "Remote updated independently");
git(repo, "push", "origin", branch); git(repo, "switch", "main");
git(repo, "branch", "-m", branch, "fixture-remote-update");
git(repo, "config", "--unset", "user.name"); git(repo, "config", "--unset", "user.email");
writeFileSync(join(remote, "hooks", "pre-receive"), `#!/bin/sh\nprintf 'push\\n' >> '${pushLog}'\n`, { mode: 0o700 });
writeFileSync(prBlock, "1");

const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/?sessionId=${sessionId}`;
let browser;
try {
  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const receiptHas = (message) => waitFor(`document.querySelector('.turn-git-receipt')?.textContent.includes(${JSON.stringify(message)})`);
  const retry = async () => {
    await waitFor("document.querySelector('[data-turn-git=retry]:enabled')");
    await click('[data-turn-git="retry"]');
  };
  const gitButton = '.turn-diff-card [data-turn-git="open"]';
  await cdp("Page.navigate", { url });
  await waitFor(`document.querySelector(${JSON.stringify(gitButton)})`);
  hideGh = true;
  await click(gitButton);
  await waitFor("!document.querySelector('[data-git-no-gh]').classList.contains('hidden')");
  assert(await evaluate("document.querySelector('[data-git-pr]').classList.contains('hidden') && document.querySelector('[data-git-no-gh]').textContent.includes('brew install gh')"));
  await click(".turn-git-foot [data-turn-git-cancel]");
  await waitFor("!document.querySelector('.turn-git-dialog').open");

  hideGh = false;
  await click(gitButton);
  await waitFor("!document.querySelector('[data-git-submit]').disabled");
  assert(await evaluate("!document.querySelector('.turn-diff').open && !document.querySelector('[data-git-identity]').classList.contains('hidden') && !document.querySelector('[data-git-external]').classList.contains('hidden')"));
  assert.equal(await evaluate("document.querySelector('.turn-git-form [name=branch]').value"), isolation.branch);
  await click("[data-git-generate]");
  await waitFor("document.querySelector('#turn-git-message').value === '提交本轮指定文件'");
  await evaluate(`document.querySelector('.turn-git-form [name=branch]').value=${JSON.stringify(branch)}`);
  await click(".turn-git-form [name=pr]");
  assert(await evaluate("document.querySelector('.turn-git-form [name=push]').checked"));
  await click(".turn-git-form [name=push]");
  assert(await evaluate("!document.querySelector('.turn-git-form [name=pr]').checked"));
  await click(".turn-git-form [name=pr]");
  await click("[data-git-submit]");
  await waitFor("!document.querySelector('[data-git-submit]').disabled");
  assert(await evaluate("document.querySelector('.turn-git-dialog').open && document.querySelector('#turn-git-message').value === '提交本轮指定文件'"));
  assert.equal(git(cwd, "branch", "--show-current"), isolation.branch);
  setIdentity();
  await click("[data-git-submit]");
  await receiptHas("推送被拒绝");
  const hash = git(cwd, "rev-parse", "HEAD");
  assert.equal(git(repo, "branch", "--show-current"), "main");
  assert.equal(git(cwd, "branch", "--show-current"), branch);
  assert.equal(store.getSessionMeta(sessionId).isolation.branch, branch);
  assert.equal(mergeSessionWorktree({ sessionId }).summary.branch, branch);
  assert.deepEqual(git(cwd, "diff-tree", "--no-commit-id", "--name-only", "-z", "-r", hash).split("\0").filter(Boolean).sort(),
    [literalName, "removed.txt", "tracked.txt"].map((name) => `project/${name}`).sort());
  assert.equal(git(cwd, "diff", "--cached", "--name-only"), "project/unrelated.txt");
  console.log("PASS round files, literal paths, linked worktree, identity retry, generated draft and independent staging");

  writeFileSync(join(cwd, "unrelated.txt"), "before\n");
  git(cwd, "add", "unrelated.txt");
  git(cwd, "fetch", "origin", branch);
  git(cwd, "merge", "--no-edit", "FETCH_HEAD");
  const merged = git(cwd, "rev-parse", "HEAD");
  await retry();
  await receiptHas("创建 PR 失败");
  assert.equal(git(remote, "rev-parse", `refs/heads/${branch}`), merged);
  assert.equal(await evaluate("document.querySelector('[aria-label=复制提交哈希]').dataset.text"), hash);
  hideGh = true;
  await retry();
  await receiptHas("未安装 GitHub CLI（gh）");
  hideGh = false;
  unlinkSync(prBlock);
  await retry();
  await receiptHas("已提交、推送并创建 PR");
  const prArgs = JSON.parse(readFileSync(receiptFile, "utf8"));
  assert.equal(prArgs[prArgs.indexOf("--base") + 1], "main");
  assert.equal(prArgs[prArgs.indexOf("--head") + 1], branch);
  assert.equal(git(cwd, "rev-parse", "HEAD"), merged);
  assert.equal(readFileSync(pushLog, "utf8"), "push\n");
  await cdp("Page.reload", {});
  await waitFor("document.querySelector('.turn-git-receipt a')?.textContent.includes('查看 PR #42')");
  assert.equal(await evaluate("document.querySelector('.turn-git-receipt a').href"), "https://github.example.test/owner/repo/pull/42");
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS non-fast-forward recovery, PR-only retries, missing gh, default base and durable receipt");
} finally {
  browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
