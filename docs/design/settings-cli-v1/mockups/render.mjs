// Dependency-free native 2× export. A browser startup failure stops the run; no retries.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(here, '..');
const chrome = process.argv[2] || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const selected = new Set(process.argv.slice(3));
const manifest = JSON.parse(await readFile(resolve(output, 'exports.json'), 'utf8'));
const requested = manifest.filter(page => !selected.size || selected.has(page.file.replace(/\.png$/, '')));
if (!requested.length) throw new Error('No matching mockup names. Pass the basename without .html or .png.');
const profile = await mkdtemp(resolve(tmpdir(), 'clef-settings-cli-design-'));
const report = { command: 'node docs/design/settings-cli-v1/mockups/render.mjs <chrome-headless-shell>', scale:2, pages:[], status:'running' };

// --dump-dom together with --screenshot hangs this headless shell, so each page runs twice:
// once for the PNG and once for the layout review the page writes into its DOM.
async function capture(page) {
  const shot = await chromeRun(page, [`--screenshot=${resolve(output,page.file)}`]);
  if (shot.code !== 0) return shot;
  const dom = await chromeRun(page, ['--dump-dom', '--virtual-time-budget=1000']);
  return { ...dom, code: dom.code, stderr: shot.stderr + dom.stderr };
}

function chromeRun(page, mode) {
  return new Promise((accept, reject) => {
    const args = [
      '--headless', '--disable-gpu', '--single-process', '--in-process-gpu', '--no-sandbox',
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-component-update', '--disable-sync', '--hide-scrollbars',
      '--allow-file-access-from-files', '--force-device-scale-factor=2',
      `--user-data-dir=${profile}`, `--window-size=${page.viewport.join(',')}`,
      ...(page.colorScheme === 'dark' ? ['--force-dark-mode', '--blink-settings=preferredColorScheme=0'] : []),
      ...mode,
      pathToFileURL(resolve(output,page.html)).href,
    ];
    const child = spawn(chrome, args, {stdio:['ignore','pipe','pipe'],timeout:45000});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => stdout += chunk);
    child.stderr.on('data', chunk => stderr += chunk);
    child.once('error', reject);
    child.once('exit', (code, signal) => accept({code,signal,stdout,stderr}));
  });
}

try {
  for (const page of requested) {
    let run;
    try {
      run = await capture(page);
      if (run.code !== 0) throw new Error(`Chrome stopped: code=${run.code}, signal=${run.signal}; ${run.stderr.trim().slice(-2200)}`);
    } catch (error) {
      page.status = 'blocked';
      page.error = error.message;
      report.status = 'browser-blocked';
      report.pages.push({file:page.file,status:'blocked',error:error.message});
      throw error;
    }
    const png = await readFile(resolve(output,page.file));
    const pixels = [png.readUInt32BE(16),png.readUInt32BE(20)];
    const reviewText = run.stdout.match(/<script type="application\/json" id="cli-render-audit">([\s\S]*?)<\/script>/)?.[1];
    if (!reviewText) throw new Error(`${page.file}: missing layout review in Chrome DOM.`);
    const review = JSON.parse(reviewText);
    page.pixels = pixels;
    page.bytes = png.length;
    page.status = 'rendered';
    delete page.error;
    const concerns = [];
    if (pixels[0] !== page.expectedPixels[0] || pixels[1] !== page.expectedPixels[1]) concerns.push('PNG dimensions differ from requested 2× dimensions');
    if (review.colorScheme !== page.colorScheme) concerns.push('prefers-color-scheme differs from requested theme');
    if (review.outside.length || review.textOverflow.length || review.horizontalOverflow || review.mainScrollOverflow || review.drawerScrollOverflow) concerns.push('Layout needs review');
    report.pages.push({file:page.file,status:concerns.length ? 'needs-review' : 'passed',...review,concerns});
    console.log(JSON.stringify({file:page.file,pixels,bytes:png.length,review:concerns.length ? concerns : 'passed'}));
  }
  report.status = report.pages.every(page=>page.status==='passed') ? 'passed' : 'needs-review';
} catch (error) {
  report.error = error.message;
  if (report.status === 'running') report.status = 'failed';
  console.error(error.message);
  process.exitCode = 1;
} finally {
  // Only this run's own disposable browser profile is removed.
  await rm(profile,{recursive:true});
  report.temporaryProfileRemoved = true;
  await writeFile(resolve(output,'exports.json'),JSON.stringify(manifest,null,2)+'\n');
  await writeFile(resolve(output,'render-report.json'),JSON.stringify(report,null,2)+'\n');
}
