#!/usr/bin/env node
/** Exercise the installer transaction with fake downloads/tools and temporary Applications directories. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const root = mkdtempSync(join(tmpdir(), "clef-install-review-")), bin = join(root, "bin"); mkdirSync(bin);
const source = readFileSync(new URL("../scripts/install.sh", import.meta.url), "utf8");
const script = join(root, "install-fixture.sh");
// Substitute only OS tool locations and the system destination; production has no test-only options.
writeFileSync(script, source.replace("destination=/Applications", 'destination="$FIXTURE_APPLICATIONS"').replaceAll("/usr/bin/ditto", "ditto").replaceAll("/usr/bin/codesign", "codesign"));
const mock = join(root, "tools.mjs");
writeFileSync(mock, `import assert from 'node:assert/strict';import fs from 'node:fs';import {join} from 'node:path';import {spawnSync} from 'node:child_process';import{createHash}from'node:crypto';
const [name,...args]=process.argv.slice(2), home=process.env.HOME;
fs.appendFileSync(join(home,'calls.jsonl'),JSON.stringify([name,...args])+'\\n');
if(name==='uname') console.log('arm64');
if(name==='curl') {
 const url=args.find(a=>a.startsWith('https://')), dest=args[args.indexOf('-o')+1];
 if(url.endsWith('/latest')) process.stdout.write('https://github.com/Pleidy/clef/releases/tag/'+(process.env.FIXTURE_RELEASE_TAG||'v1.1.0'));
 else if(url.endsWith('/SHA256SUMS.txt')) fs.writeFileSync(dest,createHash('sha256').update('fixture archive').digest('hex')+'  Clef-v1.1.0-macos-arm64.zip\\n');
 else fs.writeFileSync(dest,'fixture archive');
}
if(name==='ditto') {
 assert.deepEqual(args.slice(0,2),['-x','-k']);assert(args.at(-1).includes('/.clef-install.')&&args.at(-1).endsWith('/extracted'));
 const app=join(args.at(-1),'Clef.app');fs.mkdirSync(app,{recursive:true});fs.writeFileSync(join(app,'new-file'),'new');
}
if(name==='codesign') {assert.deepEqual(args.slice(0,3),['--verify','--deep','--strict']);assert(fs.existsSync(join(args.at(-1),'new-file')));if(process.env.FIXTURE_BAD_SIGNATURE==='1') process.exit(3);}
if(name==='pgrep') process.exit(process.env.FIXTURE_RUNNING==='1'?0:1);
if(name==='mv') {
 if(process.env.FIXTURE_FAIL_MOVE==='1'&&args[0].endsWith('/extracted/Clef.app'))process.exit(42);
 const p=spawnSync('/bin/mv',args,{stdio:'inherit'});
 if(process.env.FIXTURE_INTERRUPT==='1'&&args[0].endsWith('/extracted/Clef.app')) {process.kill(process.ppid,'SIGTERM');setTimeout(()=>process.exit(p.status??1),100);}
 else process.exit(p.status??1);
}
`);
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
for (const tool of ["uname", "curl", "ditto", "codesign", "pgrep", "mv"]) writeFileSync(join(bin, tool), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(mock)} ${quote(tool)} "$@"\n`, { mode: 0o700 });
const run = promisify(execFile);
for (const mode of ["fresh", "replace", "signature", "rollback", "running", "fallback", "badtag", "readonly", "readonly-rollback", "interrupted"]) {
  const home = join(root, mode); mkdirSync(home);
  const destination = join(home, mode === "fallback" ? "Applications" : "SystemApplications");
  const system = mode === "fallback" ? join(home, "unavailable/Applications") : destination;
  mkdirSync(destination);
  const app = join(destination, "Clef.app"), existing = mode !== "fresh";
  if (existing) { mkdirSync(app); writeFileSync(join(app, "old-only"), "old"); }
  if (mode === "readonly" || mode === "readonly-rollback") { const { chmodSync } = await import("node:fs"); chmodSync(join(app, "old-only"), 0o400); chmodSync(app, 0o500); }
  const failed = ["signature", "rollback", "readonly-rollback", "running", "badtag", "interrupted"].includes(mode);
  const env = { ...process.env, HOME: home, PATH: bin + ":/usr/bin:/bin", FIXTURE_APPLICATIONS: system,
    FIXTURE_BAD_SIGNATURE: mode === "signature" ? "1" : "0", FIXTURE_FAIL_MOVE: ["rollback", "readonly-rollback"].includes(mode) ? "1" : "0", FIXTURE_RUNNING: mode === "running" ? "1" : "0",
    FIXTURE_RELEASE_TAG: mode === "badtag" ? "releases" : "v1.1.0", FIXTURE_INTERRUPT: mode === "interrupted" ? "1" : "0" };
  let failure;
  try { await run("/bin/sh", [script], { env, timeout: 15_000 }); } catch (error) { failure = error; }
  assert.equal(Boolean(failure), failed, `${mode}: ${failure?.stderr || ""}`);
  assert.equal(existsSync(join(app, "old-only")), failed && mode !== "interrupted", mode);
  assert.equal(existsSync(join(app, "new-file")), !failed || mode === "interrupted", mode);
  if (mode === "readonly-rollback") assert.equal(statSync(app).mode & 0o777, 0o500, "restore read-only bundle mode after failed replacement");
  if (mode === "interrupted") {
    const old = readdirSync(destination).find((name) => name.startsWith(".Clef.app.old-"));
    assert(old && existsSync(join(destination, old, "old-only")), "interrupt preserves the old package beside the new one, never inside it");
    assert.equal(readdirSync(destination).length, 2);
  } else assert.deepEqual(readdirSync(destination), ["Clef.app"], "no old package or staging directory remains");
  const calls = readFileSync(join(home, "calls.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const moves = calls.filter(([name]) => name === "mv");
  const signature = calls.findIndex(([name]) => name === "codesign");
  assert((mode === "badtag" ? signature === -1 : signature >= 0) && calls.slice(0, Math.max(0, signature)).every(([name]) => name !== "mv"));
  if (["signature", "running"].includes(mode)) assert.equal(moves.length, 0);
  if (mode === "rollback") assert(moves.at(-1)[1].includes(".Clef.app.old-") && moves.at(-1)[2] === app);
  if (mode === "running") assert.match(failure.stderr, /请先退出 Clef/);
  if (mode === "badtag") { assert.match(failure.stderr, /正式发布版本/); assert.equal(moves.length, 0); }
}
console.log("PASS installer transaction: clean replacement; strict signature; rollback; running refusal; user Applications; invalid tags; read-only old files; interrupted swap never nests the old bundle; no network or real App paths");
