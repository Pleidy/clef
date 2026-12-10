#!/usr/bin/env node
/** Real shadow Git, ignored runtime state, hard bounds and incremental timings. No model CLI. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const root = mkdtempSync(join(os.tmpdir(), 'clef-shadow-test-'));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, '.clef') });
const cp = await import('../core/checkpoints.mjs');
const work = join(root, 'work'); mkdirSync(work);
const git = (...args) => execFileSync('git', ['-C', work, ...args], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, stdio: ['ignore', 'pipe', 'ignore'] });
const put = (path, text) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };
put(join(root, 'global-ignore'), '*.global-ignored\n');
git('config', '--global', 'core.excludesFile', join(root, 'global-ignore'));
git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@invalid');
for (let i = 0; i < 194; i++) put(join(work, `f${i}.txt`), `before ${i}\n`);
put(join(work, '.gitignore'), 'ignored/\n'); put(join(work, '.claude/commands/user.md'), 'user content\n');
git('add', '.'); git('commit', '-qm', 'fixture');
put(join(work, 'f0.txt'), 'staged\n'); git('add', 'f0.txt'); put(join(work, 'f0.txt'), 'before\n');
const digestGit = (path, prefix = '') => Object.fromEntries(readdirSync(path, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? Object.entries(digestGit(join(path, e.name), prefix + e.name + '/')) : [[prefix + e.name, createHash('sha256').update(readFileSync(join(path, e.name))).digest('hex')]]));
const untouched = digestGit(join(work, '.git'));
const first = await cp.beginCheckpoint('git-unit', 'first', work); assert(!first.disabled);
for (const path of ['.omo/run-continuation/runtime.json', 'node_modules/cache/x', 'ignored/x', 'cache.global-ignored']) put(join(work, path), 'runtime\n');
put(join(work, 'f0.txt'), 'after\nextra\n'); put(join(work, 'src/new.txt'), 'new\n'); put(join(work, '.claude/commands/user.md'), 'changed user content\n');
const changes = await cp.finishCheckpoint(first);
assert.deepEqual(new Set(changes.files.map((f) => f.path)), new Set(['f0.txt', 'src/new.txt', '.claude/commands/user.md']));
assert((await cp.checkpointDiff('git-unit', 'first')).files.find((f) => f.path === 'f0.txt').diff.includes('+extra'));
await cp.restoreCheckpoint('git-unit', ['first']);
assert.equal(readFileSync(join(work, 'f0.txt'), 'utf8'), 'before\n'); assert(!existsSync(join(work, 'src/new.txt')));
assert.equal(readFileSync(join(work, '.claude/commands/user.md'), 'utf8'), 'user content\n');
assert(existsSync(join(work, '.omo/run-continuation/runtime.json')));
assert.deepEqual(digestGit(join(work, '.git')), untouched, 'source index, objects, refs, config and reflogs are byte-for-byte unchanged');
const changedIgnore = await cp.beginCheckpoint('git-unit', 'changed-ignore', work);
put(join(work, '.gitignore'), 'ignored/\nf193.txt\n'); put(join(work, 'f193.txt'), 'ignored change\n');
assert.deepEqual((await cp.finishCheckpoint(changedIgnore)).files.map((f) => f.path), ['.gitignore']);
await cp.restoreCheckpoint('git-unit', ['changed-ignore']); put(join(work, 'f193.txt'), 'before 193\n');
console.log('PASS shadow Git: actual commit-based diff/restore, no source repository writes, local/global ignores, runtime noise excluded and user commands retained');

const timings = [];
for (let i = 0; i < 11; i++) {
  const start = performance.now(), checkpoint = await cp.beginCheckpoint('git-unit', `perf-${i}`, work), beginMs = performance.now() - start;
  assert(!checkpoint.disabled); put(join(work, 'f0.txt'), `round ${i}\n`);
  const end = performance.now(); await cp.finishCheckpoint(checkpoint);
  if (i >= 2) timings.push({ beginMs, finishMs: performance.now() - end });
}
const median = (key) => timings.map((t) => t[key]).sort((a, b) => a - b)[Math.floor(timings.length / 2)];
assert(median('beginMs') < 100, `194-file warm snapshot median ${median('beginMs').toFixed(1)}ms must stay under 100ms`);
assert(median('finishMs') < 100, `194-file finish median ${median('finishMs').toFixed(1)}ms must include statistics within 100ms`);
console.log('PASS checkpoint timings: ' + JSON.stringify({ files: 194, warmBeginMedianMs: median('beginMs'), finishMedianMs: median('finishMs'), samples: timings }));

for (const cwd of [root, '/']) {
  const started = performance.now(), disabled = await cp.beginCheckpoint(cwd === root ? 'home' : 'root', 'one', cwd);
  assert(disabled.disabled); assert(performance.now() - started < 100, 'home/root is rejected without scanning');
}
const big = join(root, 'big'); mkdirSync(big);
for (let i = 0; i < cp.CHECKPOINT_FILE_LIMIT; i++) writeFileSync(join(big, `${i}.txt`), 'x');
let heartbeat = false; setTimeout(() => { heartbeat = true; }, 20);
const began = performance.now(), disabled = await cp.beginCheckpoint('large', 'one', big), largeMs = performance.now() - began;
assert(disabled.disabled); assert(heartbeat, 'directory admission never blocks the Node event loop');
assert(largeMs < cp.CHECKPOINT_SCAN_BUDGET_MS + 300, `large directory admission ${largeMs}ms`);
assert.equal((await cp.finishCheckpoint(disabled)).message, '目录过大，未启用改动追踪');
const again = performance.now(); assert((await cp.beginCheckpoint('large', 'two', big)).disabled); assert(performance.now() - again < 100);
assert.deepEqual(cp.checkpointAvailability('large'), {});
console.log('PASS directory bounds: ' + JSON.stringify({ files: cp.CHECKPOINT_FILE_LIMIT, admissionMs: largeMs, homeAndRoot: 'no scan', stickyDisabled: true, eventLoopResponsive: heartbeat }));

const timeoutStart = performance.now(), timeout = await cp.beginCheckpoint('budget', 'one', work, { budgetMs: 10 });
assert(timeout.disabled); assert.equal(timeout.manifest.reason, 'limit'); assert(performance.now() - timeoutStart < 400, 'subprocess is killed on budget expiry');
// Reuse the large fixture as ignored runtime state: no second 20k-file tree is needed.
renameSync(big, join(work, '.omo/many-files'));
const ignoredStart = performance.now(), ignored = await cp.beginCheckpoint('ignored-big', 'one', work);
assert(!ignored.disabled); assert(performance.now() - ignoredStart < cp.CHECKPOINT_SCAN_BUDGET_MS);
assert.equal((await cp.finishCheckpoint(ignored)).fileCount, 0);
console.log('PASS scan deadline: real Git cancellation within budget; 20k ignored runtime files do not consume the tracked-file allowance');
