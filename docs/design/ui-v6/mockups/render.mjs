// One browser process per operation. Stop immediately if browser launch fails.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '..');
const chrome = process.argv[2] || '/private/tmp/clef-installation-chrome-umvs1jyz/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const selected = new Set(process.argv.slice(3));
const manifest = JSON.parse(await readFile(resolve(out, 'exports.json'), 'utf8'));
const pages = manifest.filter(page => !selected.size || selected.has(page.file.replace(/\.png$/, '')));
if (!pages.length) throw new Error('No matching mockups');
const profile = await mkdtemp(resolve(tmpdir(), 'clef-ui-v6-render-'));
const previous = selected.size ? JSON.parse(await readFile(resolve(out, 'render-report.json'), 'utf8')) : null;
const retained = previous ? previous.pages.filter(page => manifest.some(active => active.file === page.file) && !pages.some(next => next.file === page.file)) : [];
for (const page of manifest.filter(page => !pages.includes(page))) {
  const prior = retained.find(item => item.file === page.file);
  if (prior?.status === 'passed') Object.assign(page, { status: 'rendered', pixels: page.expectedPixels, bytes: (await readFile(resolve(out, page.file))).length });
}
const report = { chrome, scale: 1, viewport: [1440, 1000], browserRetries: 0, status: 'running', pages: retained };
const run = (page, mode) => new Promise((accept, reject) => {
  const args = ['--headless', '--disable-gpu', '--single-process', '--in-process-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--hide-scrollbars', '--allow-file-access-from-files', '--force-device-scale-factor=1', `--user-data-dir=${profile}`, `--window-size=${page.viewport.join(',')}`, ...(page.colorScheme === 'dark' ? ['--force-dark-mode', '--blink-settings=preferredColorScheme=0'] : []), ...mode, pathToFileURL(resolve(out, page.html)).href];
  const child = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 45000 });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => stdout += chunk);
  child.stderr.on('data', chunk => stderr += chunk);
  child.once('error', reject);
  child.once('close', (code, signal) => accept({ code, signal, stdout, stderr }));
});
try {
  for (const page of pages) {
    const dom = await run(page, ['--dump-dom', '--virtual-time-budget=1000']);
    if (dom.code !== 0) throw new Error(`Browser unavailable for ${page.html}: code=${dom.code}, signal=${dom.signal}; ${dom.stderr.slice(-1400)}`);
    const raw = dom.stdout.match(/<script id="v6-render-audit" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
    if (!raw) throw new Error(`${page.html}: browser layout audit missing`);
    const audit = JSON.parse(raw);
    // Intentionally separate from --dump-dom.
    const shot = await run(page, [`--screenshot=${resolve(out, page.file)}`]);
    if (shot.code !== 0) throw new Error(`Screenshot unavailable for ${page.html}: code=${shot.code}, signal=${shot.signal}; ${shot.stderr.slice(-1400)}`);
    const png = await readFile(resolve(out, page.file));
    const pixels = [png.readUInt32BE(16), png.readUInt32BE(20)];
    const concerns = [...audit.concerns];
    if (pixels.some((n, i) => n !== page.expectedPixels[i])) concerns.push('PNG dimensions');
    if (audit.colorScheme !== page.colorScheme) concerns.push('Theme mismatch');
    Object.assign(page, { status: concerns.length ? 'needs-review' : 'rendered', pixels, bytes: png.length });
    report.pages.push({ file: page.file, status: concerns.length ? 'needs-review' : 'passed', ...audit, concerns });
    console.log(JSON.stringify({ file: page.file, pixels, concerns }));
  }
  report.status = report.pages.every(page => page.status === 'passed') ? 'passed' : 'needs-review';
  if (report.status !== 'passed') process.exitCode = 1;
} catch (error) {
  report.status = 'blocked'; report.error = error.message; process.exitCode = 1;
  for (const page of pages.filter(page => page.status === 'pending')) Object.assign(page, { status: 'blocked', error: 'Browser unavailable. No retry attempted; export PNGs in the main session.' });
  console.error(error.message);
} finally {
  // This is the disposable profile created by this process, outside the repository.
  await rm(profile, { recursive: true });
  report.temporaryProfileRemoved = true;
  report.pages.sort((a,b)=>manifest.findIndex(page=>page.file===a.file)-manifest.findIndex(page=>page.file===b.file));
  await writeFile(resolve(out, 'exports.json'), JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(resolve(out, 'render-report.json'), JSON.stringify(report, null, 2) + '\n');
}
