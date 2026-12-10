#!/usr/bin/env node
/** Real fake-shell pipes plus isolated filesystem/process mocks for the agy review. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { installFakeClis } from "./fixtures/environment.mjs";

const root = mkdtempSync(join(tmpdir(), "clef-shell-review-")); installFakeClis(root);
const fake = join(root, "fake-shell.mjs"), quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
writeFileSync(fake, String.raw`import fs from 'node:fs'; import {spawn} from 'node:child_process'; import {join} from 'node:path';
const home=process.env.HOME, counter=join(home,'calls'), mode=process.env.FAKE_MODE;
let count=0;try{count=Number(fs.readFileSync(counter,'utf8'))}catch{}fs.writeFileSync(counter,String(++count));fs.writeFileSync(join(home,'command'),process.argv.at(-1));
if(mode==='fail'||(mode==='fail-once'&&count===1)||(mode==='concurrent'&&count>1))process.exit(7);
if(mode==='background') {const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:['ignore',1,'ignore']});fs.writeFileSync(join(home,'background.pid'),String(child.pid));child.unref();}
const payload='\0MARK\0PATH='+process.env.FAKE_PATH+(process.env.FAKE_BIN?'\0CLEF_CODEX_BIN='+process.env.FAKE_BIN+'\0CLEF_SESSION_ID=shell-job':'')+'\0__MISE_DIFF=first\nsecond=x\0FNM_MULTISHELL_PATH=/fixture/fnm\0\0MARK\0';
process.stdout.write('MOTD\n'+payload.slice(0,4));setTimeout(()=>process.stdout.write(payload.slice(4),()=>process.exit(0)),mode==='concurrent'?120:20);
`);
for (const name of ["bash", "fish"]) writeFileSync(join(root, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fake)} "$@"\n`, { mode: 0o700 });
const run = promisify(execFile);
const shellURL = new URL("../core/shell.mjs", import.meta.url).href, gitURL = new URL("../core/git.mjs", import.meta.url).href;
const base = `import assert from 'node:assert/strict'; import fs from 'node:fs'; import cp from 'node:child_process'; import os from 'node:os'; import {syncBuiltinESMExports} from 'node:module'; import {join} from 'node:path'; const home=process.env.HOME;\n`;
async function check(name, program) {
  const home = join(root, name); mkdirSync(home);
  const result = await run(process.execPath, ["--input-type=module", "-e", base + program], { env: { ...process.env, HOME: home, ZDOTDIR: home, SHELL: join(root, "bash"),
    CLEF_HOME: join(home, ".clef"), CODEX_HOME: join(home, ".codex"), CLEF_CODEX_HOME: join(home, "codex-home"), BRIDGE_CODEX_HOME: join(home, "codex-home"),
    PATH: "/usr/bin:/bin", FAKE_MODE: "background", FAKE_PATH: "/fixture/bin:/usr/bin:/bin" }, timeout: 30_000 });
  assert.match(result.stdout, /PASS/); console.log(result.stdout.trim());
}

await check("probe", `const {loginShellEnv}=await import(${JSON.stringify(shellURL)});` + String.raw`
let background;
try {
 const started=Date.now();const values=await loginShellEnv();background=Number(fs.readFileSync(join(home,'background.pid'),'utf8'));
 assert(Date.now()-started<2000,'paired MARK completes before inherited stdout closes');assert.equal(values.__MISE_DIFF,'first\nsecond=x');
 assert.equal(process.env.PATH,'/fixture/bin:/usr/bin:/bin');assert.doesNotThrow(()=>process.kill(background,0));
} finally {if(background)try{process.kill(background,'SIGKILL')}catch{}}
process.env.FAKE_MODE='fail-once';fs.writeFileSync(join(home,'calls'),'0');
await assert.rejects(loginShellEnv({refresh:true}),/检测失败/);await loginShellEnv();assert.equal(fs.readFileSync(join(home,'calls'),'utf8'),'2');
process.env.FAKE_MODE='concurrent';fs.writeFileSync(join(home,'calls'),'0');process.env.FAKE_PATH='/fresh/bin:/usr/bin:/bin';
const a=loginShellEnv({refresh:true}),b=loginShellEnv({refresh:true});assert.equal(a,b);await Promise.all([a,b]);assert.equal(fs.readFileSync(join(home,'calls'),'utf8'),'1');assert.equal(process.env.PATH,process.env.FAKE_PATH);
process.env.SHELL=${JSON.stringify(join(root, "fish"))};process.env.FAKE_MODE='fish';await loginShellEnv({refresh:true});assert(!fs.readFileSync(join(home,'command'),'utf8').includes('trap'));
console.log('PASS shell MARK: detached background stdout does not delay success; failures retry; concurrent refresh coalesces; fish has no POSIX trap');
`);

await check("timeout", `const {EventEmitter}=await import('node:events');const {PassThrough}=await import('node:stream');const {loginShellEnv}=await import(${JSON.stringify(shellURL)});` + String.raw`
const originalSpawn=cp.spawn,originalInfo=os.userInfo,originalTimeout=global.setTimeout;let pipe,executable;
try {
 cp.spawn=(shell)=>{executable=shell;const child=new EventEmitter();child.stdout=pipe=new PassThrough();child.unref=()=>{};return child;};syncBuiltinESMExports();
 global.setTimeout=(fn,ms,...args)=>originalTimeout(fn,ms===10000?40:ms,...args);
 const started=Date.now();await assert.rejects(loginShellEnv(),{code:'ETIMEDOUT'});assert(Date.now()-started<1000&&pipe.destroyed);
 cp.spawn=(shell)=>{executable=shell;const child=new EventEmitter();child.stdout=new PassThrough();child.unref=()=>{};setImmediate(()=>child.stdout.write(Buffer.from('\0MARK\0PATH=\0\0MARK\0')));return child;};
 os.userInfo=()=>{throw Error('lookup unavailable')};delete process.env.SHELL;process.env.PATH='/keep/this/path';syncBuiltinESMExports();
 await loginShellEnv();assert.equal(executable,'/bin/sh');assert.equal(process.env.PATH,'/keep/this/path');
} finally {cp.spawn=originalSpawn;os.userInfo=originalInfo;global.setTimeout=originalTimeout;syncBuiltinESMExports();}
console.log('PASS shell timeout: missing close cannot hang; stdout destroyed; next call retries; failed userInfo falls back; empty PATH never deletes current PATH');
`);

await check("git", `process.env.PATH='/usr/bin:/bin:/opt/homebrew/bin';` + String.raw`
const original={accessSync:fs.accessSync,statSync:fs.statSync,realpathSync:fs.realpathSync,execFileSync:cp.execFileSync};let cellar='old',checks=0;const calls=[];
const known=new Set(['/usr/bin/git','/opt/homebrew/bin/git']);
fs.accessSync=(file,...args)=>{if(String(file).endsWith('/git')){if(!known.has(file))throw Error('missing');return;}return original.accessSync(file,...args)};
fs.statSync=(file,...args)=>known.has(file)?{isFile:()=>true}:original.statSync(file,...args);
fs.realpathSync=(file,...args)=>file==='/opt/homebrew/bin/git'?'/opt/homebrew/Cellar/git/'+cellar+'/bin/git':original.realpathSync(file,...args);
cp.execFileSync=(bin,args,options)=>{if(bin==='/usr/bin/xcode-select'){checks++;throw Error('CLT unavailable')}calls.push(bin);return cellar;};syncBuiltinESMExports();
` + `const {gitExecutable,execGit}=await import(${JSON.stringify(gitURL)});` + String.raw`
try {assert.equal(gitExecutable(),'/opt/homebrew/bin/git');assert.equal(checks,1);cellar='new';assert.equal(gitExecutable(),'/opt/homebrew/bin/git');assert.equal(execGit(['--version']),'new');assert.deepEqual(calls,['/opt/homebrew/bin/git']);}
finally{Object.assign(fs,{accessSync:original.accessSync,statSync:original.statSync,realpathSync:original.realpathSync});cp.execFileSync=original.execFileSync;syncBuiltinESMExports();}
console.log('PASS Git candidates: Apple placeholder skipped for Homebrew; stable symlink survives Cellar upgrade');
`);

await check("git-native", `process.env.PATH='/usr/bin:/bin';` + String.raw`
Object.defineProperty(process,'platform',{value:'darwin'});
const original={accessSync:fs.accessSync,statSync:fs.statSync,realpathSync:fs.realpathSync,execFileSync:cp.execFileSync};
const developer='/fixture/Xcode With Spaces.app/Contents/Developer',native=developer+'/usr/bin/git',known=new Set(['/usr/bin/git',native]);const calls=[];
fs.accessSync=(file,...args)=>{if(String(file).endsWith('/git')){if(!known.has(file))throw Error('missing');return;}return original.accessSync(file,...args)};
fs.statSync=(file,...args)=>known.has(file)?{isFile:()=>true}:original.statSync(file,...args);
fs.realpathSync=(file,...args)=>known.has(file)?file:original.realpathSync(file,...args);
cp.execFileSync=(bin,args)=>{calls.push(bin);if(bin==='/usr/bin/xcode-select'){assert.deepEqual(args,['-p']);return developer+'\n';}assert.equal(bin,native);return 'native-git';};syncBuiltinESMExports();
` + `const {gitExecutable,execGit}=await import(${JSON.stringify(gitURL)});` + String.raw`
try{assert.equal(gitExecutable(),native);assert.equal(execGit(['--version']),'native-git');assert.equal(gitExecutable(),native);assert.deepEqual(calls,['/usr/bin/xcode-select',native]);}
finally{Object.assign(fs,{accessSync:original.accessSync,statSync:original.statSync,realpathSync:original.realpathSync});cp.execFileSync=original.execFileSync;syncBuiltinESMExports();}
console.log('PASS native Git: one CLT lookup selects the real executable, preserves spaces, caches it and bypasses the Apple launcher');
`);

await check("mcp-paths", `const {mcpPathsExist,withEnvProxy}=await import(${JSON.stringify(shellURL)});` + String.raw`
process.chdir(home);const script=join(home,'server.mjs');fs.writeFileSync(script,'// fixture');fs.mkdirSync('node');
const access=fs.accessSync;fs.accessSync=(file,...args)=>{if(String(file).endsWith('/node'))throw Error('missing node');return access(file,...args)};syncBuiltinESMExports();
try {assert.equal(mcpPathsExist('node',[script]),false);fs.rmdirSync('node');fs.writeFileSync('node','fixture',{mode:0o700});assert.equal(mcpPathsExist('node',[script]),false);}
finally{fs.accessSync=access;syncBuiltinESMExports();}
assert.equal(mcpPathsExist(home,[script]),false);const binary=join(home,'cli');fs.writeFileSync(binary,'#!/bin/sh\nexit 0\n',{mode:0o600});assert.equal(mcpPathsExist(binary,[script]),false);fs.chmodSync(binary,0o700);assert(mcpPathsExist(binary,[script]));
const env=withEnvProxy({NO_PROXY:'.corp, 10.0.0.1',no_proxy:'.internal'});assert(env.NO_PROXY.startsWith('.corp, 10.0.0.1'));assert(env.no_proxy.startsWith('.internal'));for(const key of ['NO_PROXY','no_proxy'])for(const host of ['127.0.0.1','localhost','.corp','.internal'])assert(env[key].split(',').map(s=>s.trim()).includes(host));assert.deepEqual(withEnvProxy(env),env);
console.log('PASS MCP paths/proxy: bare CWD names, directories and non-executable files rejected; existing bypasses retained in both cases with loopback and idempotence');
`);

await check("force", `process.env.FAKE_MODE='fail';const {createServer}=await import('node:net');const {loginShellEnv}=await import(${JSON.stringify(shellURL)});` + String.raw`
const reservation=createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));process.env.AGENT_BRIDGE_PORT=String(reservation.address().port);await new Promise(r=>reservation.close(r));
` + `const {server}=await import(${JSON.stringify(new URL("../monitor/server.mjs", import.meta.url).href)});` + String.raw`
await loginShellEnv().catch(()=>{});await new Promise(r=>server.listen(Number(process.env.AGENT_BRIDGE_PORT),'127.0.0.1',r));
try {const before=Number(fs.readFileSync(join(home,'calls'),'utf8'));assert.equal((await fetch('http://127.0.0.1:'+server.address().port+'/api/cli-auth?provider=codex&force=1')).status,200);assert.equal(Number(fs.readFileSync(join(home,'calls'),'utf8')),before+1);}
finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
console.log('PASS forced detection: a failed refresh is reused by auth inspection instead of running a second shell');
`);

await check("cli-discovery", `const {loginShellEnv,cliExecutionEnv,resolveCliBin}=await import(${JSON.stringify(shellURL)});` + String.raw`
delete process.env.CLEF_CODEX_BIN; process.env.CLEF_SESSION_ID='real-job'; process.env.FAKE_MODE='ok';
process.env.FAKE_BIN=join(home,'custom CLI'); await loginShellEnv();
assert.equal(cliExecutionEnv().CLEF_CODEX_BIN,process.env.FAKE_BIN);
assert.equal(cliExecutionEnv().CLEF_SESSION_ID,'real-job');
process.env.CLEF_CODEX_BIN='explicit-parent'; assert.equal(cliExecutionEnv().CLEF_CODEX_BIN,'explicit-parent');
const moved=join(home,'renamed apps','My Tools.app'), userApps=join(home,'Applications'), resources='Contents/Resources/codex';
const create=file=>{fs.mkdirSync(join(file,'..'),{recursive:true});fs.writeFileSync(file,'#!/bin/sh\nexit 0\n',{mode:0o700});return file};
const fromBundle=create(join(moved,resources)), fromUserApp=create(join(userApps,'Codex.app',resources));
const env={ HOME:home, PATH:'' }, context={env,platform:'darwin',apps:{'com.openai.codex':moved},applicationDirs:[userApps]};
const access=fs.accessSync; fs.accessSync=(file,...args)=>{if(!String(file).startsWith(home+'/'))throw Error('outside fixture');return access(file,...args)};syncBuiltinESMExports();
try {
 const resolve=()=>resolveCliBin('codex','CLEF_CODEX_BIN',context);
 assert.equal(resolve(),fromBundle);fs.chmodSync(fromBundle,0o600);assert.equal(resolve(),fromUserApp);
 context.platform='linux';assert.equal(resolve(),'codex');
 env.VOLTA_HOME=join(home,'Custom Volta');const manager=create(join(env.VOLTA_HOME,'bin','codex'));assert.equal(resolve(),manager);
 assert(cliExecutionEnv(env).PATH.split(':').includes(join(env.VOLTA_HOME,'bin')));
 env.PATH=join(home,'Shell Bin');const shell=create(join(env.PATH,'codex'));assert.equal(resolve(),shell);
 env.CLEF_CODEX_BIN='/explicit/codex';assert.equal(resolve(),env.CLEF_CODEX_BIN);
} finally {fs.accessSync=access;syncBuiltinESMExports()}
console.log('PASS CLI discovery: shell overrides and job context, PATH and manager priority, renamed and user-installed macOS apps, non-executable and non-macOS fallback');
`);
