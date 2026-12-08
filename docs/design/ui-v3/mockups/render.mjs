// Dependency-free 2× PNG export, adapted from settings-cli-v1. No browser retries.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(here,'..');
const chrome = process.argv[2] || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const selected = new Set(process.argv.slice(3));
const manifest = JSON.parse(await readFile(resolve(output,'exports.json'),'utf8'));
const requested = manifest.filter(page=>!selected.size || selected.has(page.file.replace(/\.png$/,'')));
if (!requested.length) throw new Error('No matching mockup names. Pass basenames without .html or .png.');
const profile = await mkdtemp(resolve(tmpdir(),'clef-ui-v3-design-'));
const report = {command:'node docs/design/ui-v3/mockups/render.mjs <chrome-headless-shell>',scale:2,pages:[],status:'running'};

function chromeRun(page, mode) {
  return new Promise((accept,reject)=>{
    const args = [
      '--headless','--disable-gpu','--single-process','--in-process-gpu','--no-sandbox',
      '--no-first-run','--no-default-browser-check','--disable-background-networking',
      '--disable-component-update','--disable-sync','--hide-scrollbars',
      '--allow-file-access-from-files','--force-device-scale-factor=2',
      `--user-data-dir=${profile}`,`--window-size=${page.viewport.join(',')}`,
      ...(page.colorScheme==='dark'?['--force-dark-mode','--blink-settings=preferredColorScheme=0']:[]),
      ...mode,pathToFileURL(resolve(output,page.html)).href,
    ];
    const child=spawn(chrome,args,{stdio:['ignore','pipe','pipe'],timeout:45000});
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
    child.once('error',reject);
    child.once('exit',(code,signal)=>accept({code,signal,stdout,stderr}));
  });
}
async function capture(page) {
  // The local headless shell hangs when these two modes share one invocation.
  const shot=await chromeRun(page,[`--screenshot=${resolve(output,page.file)}`]);
  if(shot.code!==0) return shot;
  const dom=await chromeRun(page,['--dump-dom','--virtual-time-budget=1000']);
  return {...dom,stderr:shot.stderr+dom.stderr};
}
try {
  for(const page of requested) {
    let run;
    try {
      run=await capture(page);
      if(run.code!==0) throw new Error(`Chrome stopped: code=${run.code}, signal=${run.signal}; ${run.stderr.trim().slice(-2200)}`);
    } catch(error) {
      page.status='blocked';page.error=error.message;
      report.status='browser-blocked';
      report.pages.push({file:page.file,status:'blocked',error:error.message});
      throw error;
    }
    const png=await readFile(resolve(output,page.file));
    const pixels=[png.readUInt32BE(16),png.readUInt32BE(20)];
    const auditText=run.stdout.match(/<script type="application\/json" id="v3-render-audit">([\s\S]*?)<\/script>/)?.[1];
    if(!auditText) throw new Error(`${page.file}: no layout audit in browser DOM.`);
    const audit=JSON.parse(auditText);
    const concerns=[];
    if(pixels.some((n,i)=>n!==page.expectedPixels[i])) concerns.push('PNG dimensions differ from requested 2× dimensions');
    if(audit.colorScheme!==page.colorScheme) concerns.push('Theme media query differs from requested theme');
    if(audit.outside.length||audit.textOverflow.length||audit.logoOverlap.length||audit.horizontalOverflow||audit.documentOverflow) concerns.push('Layout needs review');
    if(audit.rowHeights.some(n=>n!==64)) concerns.push('Session row height differs from 64px');
    if(audit.externalResources.length) concerns.push('Unexpected external resource');
    Object.assign(page,{pixels,bytes:png.length,status:'rendered'});delete page.error;
    report.pages.push({file:page.file,status:concerns.length?'needs-review':'passed',...audit,concerns});
    console.log(JSON.stringify({file:page.file,pixels,bytes:png.length,review:concerns.length?concerns:'passed'}));
  }
  report.status=report.pages.every(page=>page.status==='passed')?'passed':'needs-review';
} catch(error) {
  report.error=error.message;
  if(report.status==='running') report.status='failed';
  console.error(error.message);process.exitCode=1;
} finally {
  // Delete only this invocation's disposable browser profile, never design files.
  await rm(profile,{recursive:true});
  report.temporaryProfileRemoved=true;
  await writeFile(resolve(output,'exports.json'),JSON.stringify(manifest,null,2)+'\n');
  await writeFile(resolve(output,'render-report.json'),JSON.stringify(report,null,2)+'\n');
}
