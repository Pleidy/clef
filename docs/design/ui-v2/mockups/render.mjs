// No dependencies. Chrome's CLI provides the requested native 2× screenshots.
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const mockups = dirname(fileURLToPath(import.meta.url));
const output = resolve(mockups, '..');
const profile = resolve(output, '.chrome-tmp');
const chrome = process.argv[2] || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const pages = [
  ['01-hub-attention', 1440, 1100],
  ['02-hub-running', 1440, 1000],
  ['03b-hub-history-expanded', 1440, 900],
  ['03c-hub-narrow', 1180, 1100],
];
const selected = new Set(process.argv.slice(3));

await mkdir(profile, { recursive: false });
const results = new Map(JSON.parse(await readFile(resolve(output, 'exports.json'), 'utf8')).map(item => [item.file, item]));
try {
  for (const [name, viewportWidth, height] of pages) {
    if (selected.size && !selected.has(name)) continue;
    const png = resolve(output, `${name}.png`);
    const args = [
      '--headless', '--disable-gpu', '--single-process', '--in-process-gpu',
      '--no-sandbox', '--no-first-run',
      '--no-default-browser-check', '--disable-background-networking',
      '--force-device-scale-factor=2',
      `--user-data-dir=${profile}`, `--window-size=${viewportWidth},${height}`,
      `--screenshot=${png}`, pathToFileURL(resolve(mockups, `${name}.html`)).href,
    ];
    const result = await new Promise((accept, reject) => {
      const child = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', data => { stderr += data; });
      child.once('error', reject);
      child.once('exit', (code, signal) => accept({ code, signal, stderr }));
    });
    if (result.code !== 0) throw new Error(`${name}: Chrome ${JSON.stringify(result)}`);
    const bytes = await readFile(png);
    const width = bytes.readUInt32BE(16);
    const pngHeight = bytes.readUInt32BE(20);
    if (width !== viewportWidth * 2 || pngHeight !== height * 2) {
      throw new Error(`${name}: unexpected PNG dimensions ${width}×${pngHeight}`);
    }
    const item = { file: `${name}.png`, viewport: [viewportWidth, height], scale: 2, pixels: [width, pngHeight], bytes: bytes.length };
    results.set(item.file, item);
    console.log(JSON.stringify(item));
  }
  await writeFile(resolve(output, 'exports.json'), `${JSON.stringify([...results.values()].sort((a,b) => a.file.localeCompare(b.file)), null, 2)}\n`);
} finally {
  // This directory is created exclusively above for these screenshots.
  await rm(profile, { recursive: true });
}
