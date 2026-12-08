// Dependency-free, one attempt per mode; no retries when Chrome cannot start.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
const here=dirname(fileURLToPath(import.meta.url)), out=resolve(here,'..');
const chrome=process.argv[2] || '/private/tmp/clef-installation-chrome-umvs1jyz/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const selected=new Set(process.argv.slice(3));
const manifest=JSON.parse(await readFile(resolve(out,'exports.json'),'utf8'));
const pages=manifest.filter(page=>!selected.size || selected.has(page.file.replace(/\.png$/,'')));
if(!pages.length) throw new Error('No matching mockup names');
const profile=await mkdtemp(resolve(tmpdir(),'clef-ui-v4-render-'));
const report={chrome,scale:1,pages:[],status:'running',browserRetries:0};
const run=(page,mode)=>new Promise((accept,reject)=>{
  const child=spawn(chrome,['--headless','--disable-gpu','--single-process','--in-process-gpu','--no-sandbox','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--hide-scrollbars','--allow-file-access-from-files','--force-device-scale-factor=1',`--user-data-dir=${profile}`,`--window-size=${page.viewport.join(',')}`,...(page.colorScheme==='dark'?['--force-dark-mode','--blink-settings=preferredColorScheme=0']:[]),...mode,pathToFileURL(resolve(out,page.html)).href],{stdio:['ignore','pipe','pipe'],timeout:45000});
  let stdout='',stderr=''; child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>stdout+=chunk); child.stderr.on('data',chunk=>stderr+=chunk);
  child.once('error',reject); child.once('exit',(code,signal)=>accept({code,signal,stdout,stderr}));
});
try {
  for(const page of pages) {
    // dump-dom and screenshot must run in separate browser processes.
    const dom=await run(page,['--dump-dom','--virtual-time-budget=1000']);
    if(dom.code!==0) throw new Error(`Chrome could not render ${page.html}: code=${dom.code}, signal=${dom.signal}; ${dom.stderr.slice(-1800)}`);
    const value=dom.stdout.match(/<script id="v4-render-audit" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
    if(!value) throw new Error(`${page.html}: layout audit missing`);
    const audit=JSON.parse(value);
    const shot=await run(page,[`--screenshot=${resolve(out,page.file)}`]);
    if(shot.code!==0) throw new Error(`Chrome screenshot failed: code=${shot.code}, signal=${shot.signal}; ${shot.stderr.slice(-1800)}`);
    const png=await readFile(resolve(out,page.file)), pixels=[png.readUInt32BE(16),png.readUInt32BE(20)];
    const concerns=[];
    if(pixels.some((n,i)=>n!==page.expectedPixels[i])) concerns.push('PNG dimensions');
    if(audit.colorScheme!==page.colorScheme) concerns.push('Theme mismatch');
    if(audit.rowHeights.some(height=>height!==36)) concerns.push('Rows must be 36px');
    if(audit.outside.length||audit.horizontalOverflow) concerns.push('Viewport overflow');
    if(audit.externalResources.length) concerns.push('External resources');
    Object.assign(page,{status:concerns.length?'needs-review':'rendered',pixels,bytes:png.length});
    report.pages.push({file:page.file,status:concerns.length?'needs-review':'passed',...audit,concerns});
    console.log(JSON.stringify({file:page.file,pixels,concerns}));
  }
  report.status=report.pages.every(page=>page.status==='passed')?'passed':'needs-review';
} catch(error) {
  report.status='blocked'; report.error=error.message; process.exitCode=1;
  for(const page of pages.filter(page=>page.status==='pending')) Object.assign(page,{status:'blocked',error:'Browser unavailable; main session must export. No retry attempted.'});
  console.error(error.message);
} finally {
  await rm(profile,{recursive:true}); report.temporaryProfileRemoved=true;
  await writeFile(resolve(out,'exports.json'),JSON.stringify(manifest,null,2)+'\n');
  await writeFile(resolve(out,'render-report.json'),JSON.stringify(report,null,2)+'\n');
}
