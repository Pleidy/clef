#!/usr/bin/env node
/**
 * Command-line fallback entry point for Clef (used when MCP is unavailable
 * or directly from terminal / skill scripts).
 *
 * Commands:
 *   node cli.mjs start --provider codex --cwd /dir [--prompt "..." | --prompt-file f] [--read-only] [--model m] [--effort e] [--master-id id] [--master-title t] [--sync]
 *   node cli.mjs reply <sessionId> [--prompt "..." | --prompt-file f] [--fork] [--wait-lock SEC] [--sync]
 *   node cli.mjs batch --tasks-file <tasks.json> [--provider codex] [--cwd /dir] [--max-parallel 3] [--master-id id] [--master-title t]
 *   node cli.mjs interrupt <sessionId>
 *   node cli.mjs list [--provider codex] [--master-id id] [--status running]
 *   node cli.mjs view <sessionId> [cursor] [--wait SEC] [--full]
 *   node cli.mjs track <masterSessionId> [--session <id>] [--batch <id>] [--cwd <dir>]
 */

import { readFileSync } from "node:fs";
import { interruptSession, listSessions, startBatch, startWorkerSession } from "./core/runner.mjs";
import { trackMasterAssociation } from "./core/store.mjs";
import { viewSession } from "./core/view.mjs";

const argv = process.argv.slice(2);
const cmd = argv[0] || "";

function flag(name, ...defaults) {
  const dflt = defaults.length ? defaults[0] : "";
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
}
function has(name) {
  return argv.includes(name);
}

function readPrompt() {
  const pf = flag("--prompt-file");
  if (pf) return readFileSync(pf, "utf8");
  return flag("--prompt");
}

if (process.env.AGENT_BRIDGE_ROLE === "worker" && ["start", "reply", "batch"].includes(cmd)) {
  console.error("AGENT_BRIDGE_ROLE=worker 禁止通过 cli.mjs 再次调度子会话。");
  process.exit(3);
}

switch (cmd) {
  case "start": {
    const r = await startWorkerSession({
      supersedeWaiting: true,
      provider: flag("--provider", ""),
      prompt: readPrompt(),
      cwd: flag("--cwd", process.cwd()),
      title: flag("--title"),
      project: flag("--project"),
      readOnly: has("--read-only") ? true : undefined,
      permissionMode: flag("--permission-mode", undefined),
      modelTier: flag("--model-tier", flag("--task-mode", undefined)),
      modelProfile: flag("--model-profile", undefined), fast: has("--no-fast") ? false : has("--fast") ? true : undefined,
      isolation: flag("--isolation", undefined), conflictPolicy: flag("--conflict-policy", undefined), taskIntent: flag("--task-intent", undefined),
      roleLabel: flag("--label", undefined), runId: flag("--run-id", undefined), runTitle: flag("--run-title", undefined), workflowStage: flag("--workflow-stage", undefined),
      customProviderId: flag("--custom-provider-id", undefined),
      sandbox: flag("--sandbox"),
      model: flag("--model", undefined),
      effort: flag("--effort", undefined),
      masterCaller: flag("--caller", process.env.AGENT_BRIDGE_CALLER || "cli"),
      masterSessionId: flag("--master-id"),
      masterTitle: flag("--master-title"),
      masterCwd: flag("--master-cwd"),
      waitForCompletion: has("--sync"),
    });
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  }

  case "reply": {
    const sid = argv[1];
    const r = await startWorkerSession({
      sessionId: sid,
      prompt: readPrompt(),
      cwd: flag("--cwd"),
      readOnly: has("--read-only") ? true : undefined,
      permissionMode: flag("--permission-mode", undefined),
      modelTier: flag("--model-tier", flag("--task-mode", undefined)),
      modelProfile: flag("--model-profile", undefined), fast: has("--no-fast") ? false : has("--fast") ? true : undefined,
      isolation: flag("--isolation", undefined), conflictPolicy: flag("--conflict-policy", undefined), taskIntent: flag("--task-intent", undefined),
      roleLabel: flag("--label", undefined), runId: flag("--run-id", undefined), runTitle: flag("--run-title", undefined), workflowStage: flag("--workflow-stage", undefined),
      customProviderId: flag("--custom-provider-id", undefined),
      sandbox: flag("--sandbox"),
      model: flag("--model", undefined),
      effort: flag("--effort", undefined),
      fork: has("--fork"),
      waitLockSec: Number(flag("--wait-lock", "0")) || 0,
      masterCaller: flag("--caller", process.env.AGENT_BRIDGE_CALLER || "cli"),
      waitForCompletion: has("--sync"),
    });
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  }

  case "batch": {
    const tf = flag("--tasks-file");
    if (!tf) {
      console.error("batch 需要 --tasks-file <path-to-json>");
      process.exit(2);
    }
    const tasks = JSON.parse(readFileSync(tf, "utf8"));
    const r = await startBatch({
      tasks,
      provider: flag("--provider", ""),
      cwd: flag("--cwd", process.cwd()),
      sandbox: flag("--sandbox"),
      readOnly: has("--read-only") ? true : undefined,
      permissionMode: flag("--permission-mode", undefined),
      modelTier: flag("--model-tier", flag("--task-mode", undefined)),
      modelProfile: flag("--model-profile", undefined), fast: has("--no-fast") ? false : has("--fast") ? true : undefined,
      isolation: flag("--isolation", undefined), conflictPolicy: flag("--conflict-policy", undefined), taskIntent: flag("--task-intent", undefined),
      roleLabel: flag("--label", undefined), runId: flag("--run-id", undefined), runTitle: flag("--run-title", undefined), workflowStage: flag("--workflow-stage", undefined),
      customProviderId: flag("--custom-provider-id", undefined),
      model: flag("--model", undefined),
      effort: flag("--effort", undefined),
      maxParallel: Number(flag("--max-parallel", "3")) || 3,
      masterCaller: flag("--caller", process.env.AGENT_BRIDGE_CALLER || "cli"),
      masterSessionId: flag("--master-id"),
      masterTitle: flag("--master-title"),
      masterCwd: flag("--master-cwd"),
    });
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  }

  case "interrupt": {
    const r = interruptSession(argv[1]);
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  }

  case "list": {
    const sessions = listSessions({
      provider: flag("--provider"),
      masterCaller: flag("--caller"),
      masterSessionId: flag("--master-id"),
      status: flag("--status"),
      limit: Number(flag("--limit", "25")) || 25,
    });
    console.log(JSON.stringify({ count: sessions.length, sessions }, null, 2));
    break;
  }

  case "view": {
    const sid = argv[1];
    const cursor = /^\d+$/.test(argv[2] || "") ? Number(argv[2]) : 0;
    const r = await viewSession(sid, cursor, {
      waitSec: Number(flag("--wait", "0")) || 0,
      full: has("--full"),
    });
    console.log(r.text || "(无新步骤)");
    console.log(`\n=== cursor=${r.cursor} status=${r.status}`);
    break;
  }

  case "track": {
    const masterId = argv[1];
    trackMasterAssociation(masterId, {
      sessionId: flag("--session"),
      batchId: flag("--batch"),
      cwd: flag("--cwd"),
      masterTitle: flag("--master-title"),
    });
    console.log("OK");
    break;
  }

  default:
    console.error("Usage: cli.mjs <start|reply|batch|interrupt|list|view|track> [options]");
    process.exit(2);
}
