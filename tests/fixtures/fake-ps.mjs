#!/usr/bin/env node
/** Registry-backed ps for environments whose sandbox denies the system ps. */
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
const root = process.env.CLEF_FIXTURE_DIR, args = process.argv.slice(2);
appendFileSync(join(root, "ps-calls.jsonl"), JSON.stringify(args) + "\n");
const rows = readdirSync(root).filter((name) => name.endsWith(".process.json")).map((name) => JSON.parse(readFileSync(join(root, name), "utf8")))
  .filter((row) => { try { process.kill(row.pid, 0); return true; } catch { return false; } });
if (args.includes("-axo")) for (const row of rows) console.log(`${row.pid} ${row.ppid} ${row.pgid}`);
else {
  const pid = Number(args[args.indexOf("-p") + 1]);
  let row = rows.find((r) => r.pid === pid);
  // A freshly spawned Worker registers when its fake CLI starts; system ps may
  // be unavailable here. Wait briefly for that process-table fixture to arrive.
  for (let i = 0; !row && i < 100; i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    try { row = JSON.parse(readFileSync(join(root, `${pid}.process.json`), "utf8")); } catch {}
  }
  if (!row) {
    try { process.stdout.write(execFileSync("ps", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })); }
    catch { process.exitCode = 1; }
  }
  else console.log(row.command);
}
