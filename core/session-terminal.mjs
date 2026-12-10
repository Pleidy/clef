#!/usr/bin/env node
/** Executed inside the user's terminal, never inside the monitor. */
import { spawn } from "node:child_process";
import { getAdapter } from "../adapters/index.mjs";
import { atomicWriteJson, getSessionMeta, readJsonSafe } from "./store.mjs";
import { prepareWorkerCommand } from "./launch-context.mjs";
import { acquireLease, hostPaths, prepareTerminalTakeover, spawnSessionHost, updateHost, withLease } from "./session-runtime.mjs";

const [id, suppliedTicket] = process.argv.slice(2), paths = hostPaths(id);
const ticket = suppliedTicket || await prepareTerminalTakeover(id);
const lease = acquireLease(id, { owner: "terminal", ticket });
if (!lease) { process.stderr.write("会话租约已变化，请重新点击终端接管。\n"); process.exit(1); }
const meta = getSessionMeta(id), job = { ...readJsonSafe(paths.job, {}), ...meta, mode: "resume", role: meta.sessionRole, nativeSessionId: meta.nativeSessionId };
let code = 1;
try {
  const { cmdSpec, childEnv } = await prepareWorkerCommand(getAdapter(meta.provider), job);
  let args;
  if (meta.provider === "codex") {
    const config = [];
    for (let i = 0; i < cmdSpec.args.length - 1; i++) if (cmdSpec.args[i] === "-c") config.push("-c", cmdSpec.args[++i]);
    args = ["resume", meta.nativeSessionId, ...config, ...(job.permissionMode === "full-access" && !job.readOnly ? ["--dangerously-bypass-approvals-and-sandbox"] : [])];
  } else if (meta.provider === "opencode" || meta.provider === "pi") {
    args = getAdapter(meta.provider).descriptor.terminalArgs(cmdSpec);
  } else {
    args = [];
    for (let i = 0; i < cmdSpec.args.length; i++) {
      const word = cmdSpec.args[i];
      if (["-p", "--verbose", "--include-partial-messages"].includes(word)) continue;
      if (word === "--output-format") { i++; continue; }
      args.push(word);
    }
  }
  updateHost(id, { status: "terminal", pid: process.pid, generation: lease.generation, requestedClose: true });
  const child = spawn(cmdSpec.bin, args, { cwd: meta.cwd, env: childEnv, stdio: "inherit" });
  updateHost(id, { cliPid: child.pid });
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", (status) => resolve(status || 0)); });
} finally {
  withLease(id, lease.generation, (current) => atomicWriteJson(paths.lease, { ...current, pid: 0, owner: "chat", generation: current.generation + 1, acquiredAtMs: Date.now() }), "terminal");
  spawnSessionHost({ ...job, nativeSessionId: getSessionMeta(id)?.nativeSessionId }, { recover: true });
}
process.exit(code);
