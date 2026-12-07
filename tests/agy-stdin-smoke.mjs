#!/usr/bin/env node
/** Explicit, paid smoke test. Never imported by the offline regression suites. */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAgyBin } from "../adapters/antigravity.mjs";
import { snapshotDescendants, signalSnapshot, reapSnapshot } from "../core/process-tree.mjs";

const root = mkdtempSync(join(tmpdir(), "clef-agy-stdin-smoke-"));
console.log(JSON.stringify({ smokeDirectory: root, model: "gemini-4-carbon-low", effort: "low" }));
async function run(conversation = "") {
  const args = ["--print=", "--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands",
    "--model", "gemini-4-carbon-low", "--effort", "low", "--log-file", join(root, conversation ? "resume-cli.log" : "new-cli.log")];
  if (conversation) args.push("--conversation", conversation);
  const child = spawn(resolveAgyBin(), args, { cwd: root, detached: true, env: { ...process.env, ...(process.env.CLEF_SMOKE_ISOLATED_HOME === "1" ? { HOME: root } : {}), AGY_CLI_DISABLE_AUTO_UPDATE: "true" }, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "", cleanup;
  const timer = setTimeout(() => {
    const snapshot = snapshotDescendants(child.pid);
    signalSnapshot(snapshot, child.pid, "SIGINT"); cleanup = reapSnapshot(snapshot);
  }, 50_000);
  child.stdout.on("data", (b) => { stdout += b; }); child.stderr.on("data", (b) => { stderr += b; });
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify({ event: "user", message: { role: "user", content: [{ type: "text", text: "reply OK" }] } }) + "\n");
  const code = await new Promise((resolve, reject) => { child.on("close", resolve); child.on("error", reject); });
  clearTimeout(timer); if (cleanup) await cleanup;
  writeFileSync(join(root, conversation ? "resume.ndjson" : "new.ndjson"), stdout);
  writeFileSync(join(root, conversation ? "resume.stderr" : "new.stderr"), stderr);
  const records = stdout.split("\n").flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  const result = records.find((r) => r.event === "result")?.result;
  const id = result?.conversation_id || records.find((r) => r.conversation_id)?.conversation_id;
  console.log(JSON.stringify({ phase: conversation ? "resume" : "new", code, result, conversationId: id, stderrTail: stderr.slice(-1200) }));
  return { id, ok: code === 0 && result?.status === "SUCCESS" && /OK/.test(result.response || "") };
}
const first = await run();
const second = first.id ? await run(first.id) : { ok: false };
process.exitCode = first.ok && second.ok ? 0 : 1;
