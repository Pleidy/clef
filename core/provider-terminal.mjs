#!/usr/bin/env node
/** Resume a new provider in a terminal; credentials stay in the child environment. */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { getAdapter } from "../adapters/index.mjs";
import { findSessionByNativeId } from "./store.mjs";
import { prepareWorkerCommand } from "./launch-context.mjs";

const [provider, nativeSessionId, cwd] = process.argv.slice(2), adapter = getAdapter(provider);
const meta = findSessionByNativeId(nativeSessionId) || {};
const env = { ...process.env };
for (const key of ["CLEF_SESSION_ID", "CLEF_ROOT_ID", "CLEF_TURN_ID", "AGENT_BRIDGE_MASTER_SESSION", "AGENT_BRIDGE_ROLE"]) delete env[key];
let prompt = "";
if (adapter.descriptor.capabilities.takeover === "headless") {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  prompt = await input.question("续接内容："); input.close();
}
const job = { ...meta, provider, nativeSessionId, cwd, mode: "resume", role: "master", prompt, effectivePrompt: prompt,
  sessionId: "", rootSessionId: "", turnId: "",
  model: meta.requestedModel ?? meta.model ?? "", effort: meta.requestedEffort ?? meta.effort ?? "" };
const { cmdSpec, childEnv } = await prepareWorkerCommand(adapter, job, { parentEnv: env });
const child = spawn(cmdSpec.bin, adapter.descriptor.terminalArgs?.(cmdSpec) || cmdSpec.args, { cwd, env: childEnv,
  stdio: adapter.descriptor.capabilities.takeover === "headless" ? ["pipe", "inherit", "inherit"] : "inherit" });
if (adapter.descriptor.capabilities.takeover === "headless") child.stdin?.end(prompt);
child.on("error", () => { console.error("无法启动执行端，请检查安装路径"); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code || 0; });
