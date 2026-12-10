/** Match system ps visibility: a Worker/host exists before its fake CLI boots. */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = process.env.CLEF_FIXTURE_DIR;
if (root && /\/(?:worker-exec|session-host)\.mjs$/.test(process.argv[1] || "")) {
  mkdirSync(root, { recursive: true });
  const file = join(root, `${process.pid}.process.json`), temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ pid: process.pid, ppid: process.ppid, pgid: process.pid, command: [process.execPath, ...process.argv.slice(1)].join(" ") }));
  renameSync(temporary, file);
}
