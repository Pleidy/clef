#!/usr/bin/env node
/** Registry-backed ps for environments whose sandbox denies the system ps. */
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const root = process.env.CLEF_FIXTURE_DIR, args = process.argv.slice(2);
appendFileSync(join(root, "ps-calls.jsonl"), JSON.stringify(args) + "\n");
const rows = readdirSync(root).filter((name) => name.endsWith(".process.json")).map((name) => JSON.parse(readFileSync(join(root, name), "utf8")))
  .filter((row) => { try { process.kill(row.pid, 0); return true; } catch { return false; } });
if (args.includes("-axo")) for (const row of rows) console.log(`${row.pid} ${row.ppid} ${row.pgid}`);
else {
  const row = rows.find((r) => r.pid === Number(args[args.indexOf("-p") + 1]));
  if (!row) process.exitCode = 1;
  else console.log(row.command);
}
