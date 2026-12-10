#!/usr/bin/env node
/** Executed only in a fixture HOME. Replays NDJSON; never contacts a model. */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const root = process.env.CLEF_FIXTURE_DIR;
if (!root) throw new Error("CLEF_FIXTURE_DIR is required");
mkdirSync(root, { recursive: true });
const args = process.argv.slice(2), self = fileURLToPath(import.meta.url);
if (args.includes("--version")) { console.log(({ opencode: "1.2.9", pi: "1.8.0", dsh: "0.2.2-rc.5" })[process.env.CLEF_FIXTURE_PROVIDER] || "1.5.25"); process.exit(0); }
if (args.includes("--help")) { console.error("--disable-slash-commands\n--input-format Input format (text, stream-json)"); process.exit(0); }
if (args[0] === "usage") { process.stdout.write(readFileSync(new URL("./agy-usage.tsv", import.meta.url))); process.exit(0); }
if (args.includes("login") && args.includes("status")) { console.log("Logged in using ChatGPT"); process.exit(0); }
if (args.includes("auth") && args.includes("status")) { console.log('{"loggedIn":true,"authMethod":"claude.ai"}'); process.exit(0); }
if (args[0] === "models") { console.log("fixture/model"); process.exit(0); }
if (args.includes("--list-models")) { console.log("provider model context output\nfixture model 128K 8K"); process.exit(0); }
if (args[0] === "auth" && args[1] === "list") { console.log("1 credential"); process.exit(0); }
const register = (pid, ppid, pgid, command) => {
  const file = join(root, `${pid}.process.json`), tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ pid, ppid, pgid, command })); renameSync(tmp, file);
};
if (args[0] === "app-server" || args[0] === "acp" || args.includes("--permission-prompt-tool") && args.includes("--input-format") || args.includes("--profile") && args[args.indexOf("--profile") + 1] === "acp" || args.includes("--mode") && args[args.indexOf("--mode") + 1] === "rpc") {
  // This legacy fixture implements exec only; explicitly reject resident handshakes.
  createInterface({ input: process.stdin }).on("line", (line) => {
    const frame = JSON.parse(line);
    console.log(JSON.stringify(frame.type === "control_request" ? { type: "control_response", response: { subtype: "error", request_id: frame.request_id, error: "stream-json fixture supports exec only" } }
      : frame.type ? { type: "response", id: frame.id, command: frame.type, success: false, error: "RPC fixture supports exec only" }
      : { jsonrpc: "2.0", id: frame.id, error: { code: -32601, message: "ACP fixture supports exec only" } }));
  });
  process.stdin.on("end", () => process.exit(0));
} else if (args[0] === "--fixture-grandchild") {
  register(process.pid, process.ppid, process.pid, `${process.execPath} ${self} --fixture-grandchild`);
  process.on("SIGTERM", () => {}); process.on("SIGINT", () => {});
  setInterval(() => {}, 1000);
} else {
  if (process.env.CLEF_FIXTURE_REGISTRATION_DELAY_MS) await new Promise((resolve) => setTimeout(resolve, Number(process.env.CLEF_FIXTURE_REGISTRATION_DELAY_MS)));
  const provider = process.env.CLEF_FIXTURE_PROVIDER || (args.includes("--output-format") ? args.includes("--verbose") ? "claude" : "antigravity" : "codex");
  const session = process.env.AGENT_BRIDGE_SESSION;
  const emit = (value) => console.log(JSON.stringify(value));
  const run = (prompt) => {
    register(process.ppid, 0, process.ppid, `${process.execPath} ${join(dirname(self), "..", "..", "core", "worker-exec.mjs")} agent-bridge-job-${session}-fixture.json`);
    register(process.pid, process.ppid, provider === "opencode" ? process.pid : process.ppid, `${process.execPath} ${self}`);
    appendFileSync(join(root, "invocations.jsonl"), JSON.stringify({ session, provider, pid: process.pid, workerPid: process.ppid, prompt, args, disableAutoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
      worktreePath: process.env.CLEF_WORKTREE_PATH, repoPath: process.env.CLEF_REPO_PATH, readOnly: process.env.CLEF_READ_ONLY }) + "\n");
    const fail = prompt.includes("FIXTURE_QUOTA") || prompt.includes("FIXTURE_SIGNED_OUT");
    // Echo the task, rather than turning the injected protocol example into a real question.
    let taskPrompt = prompt;
    while (/^\[(Clef 主会话规则|Clef 子会话规则|执行规范|行为约束|分析约束|只读约束)\]/.test(taskPrompt)) {
      const end = taskPrompt.indexOf("\n\n");
      if (end < 0) break;
      taskPrompt = taskPrompt.slice(end + 2);
    }
    const finish = () => {
      const message = prompt.includes("FIXTURE_SIGNED_OUT") ? "OAuth token has expired. Please run /login" : fail ? "You've hit your usage limit. Try again at 2026-12-08T00:00:00Z" : prompt.includes("FIXTURE_QUESTION") ? '<agent_bridge_question risk="normal">{"question":"Continue?","options":["yes","no"]}</agent_bridge_question>' : `OK: ${taskPrompt.slice(-200)}`;
      if (provider === "codex") {
        emit(fail ? { type: "turn.failed", error: { message } } : { type: "item.completed", item: { type: "agent_message", text: message } });
        if (!fail) emit({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 1 } });
      } else if (provider === "claude") emit({ type: "result", subtype: fail ? "error" : "success", is_error: fail, result: message });
      else if (provider === "opencode") {
        emit({ type: "text", sessionID: `fixture-${session}`, part: { text: message } });
        emit({ type: "step_finish", part: { reason: "stop", tokens: { input: 10, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0 } });
      } else if (provider === "pi") {
        emit({ type: "session", id: `fixture-${session}` });
        emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: message }], usage: { input: 10, output: 1, totalTokens: 11 }, stopReason: fail ? "error" : "stop", errorMessage: fail ? message : undefined } });
        emit({ type: "agent_settled" });
      } else if (provider === "dsh") {
        emit({ type: "session", sessionId: `fixture-${session}` });
        emit({ type: "status", phase: "step_end", usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 } });
        if (fail) emit({ type: "error", message });
        emit({ type: "final", text: message, reason: fail ? "error" : "stop" });
      } else emit({ event: "result", result: { status: fail ? "ERROR" : "SUCCESS", response: message, conversation_id: `fixture-${session}` } });
      process.exit(fail ? 1 : 0);
    };
    if (prompt.includes("FIXTURE_SLOW_65")) { setTimeout(finish, 65000); return; }
    if (taskPrompt.startsWith("MASTER_DISPATCH_FIXTURE")) {
      void import("./master-cli.mjs").then(({ runMasterFixture }) => runMasterFixture({ provider, args, finish })).catch((error) => { console.error(error.stack); process.exit(1); });
      return;
    }
    if (prompt.includes("NESTED_FIXTURE ")) {
      void import("./nested-cli.mjs").then(({ runNestedFixture }) => runNestedFixture({ prompt, provider, finish })).catch((error) => { console.error(error.stack); process.exit(1); });
      return;
    }
    if (prompt.includes("FIXTURE_GATE")) {
      const gate = setInterval(() => { if (existsSync(join(root, `${session}.release`))) { clearInterval(gate); finish(); } }, 20);
      return;
    }
    if (!prompt.includes("FIXTURE_TREE") && !prompt.includes("FIXTURE_HOLD") && !prompt.includes("FIXTURE_SIGNAL")) { setTimeout(finish, 80); return; }
    for (const event of JSON.parse(readFileSync(new URL("./cli-events.json", import.meta.url), "utf8"))[provider] || []) emit(event);
    if (prompt.includes("FIXTURE_TREE")) {
      const grandchild = spawn(process.execPath, [self, "--fixture-grandchild"], { detached: true, stdio: "ignore", env: process.env });
      register(grandchild.pid, process.pid, grandchild.pid, `${process.execPath} ${self} --fixture-grandchild`);
      writeFileSync(join(root, `${session}.grandchild`), String(grandchild.pid)); grandchild.unref();
    }
    for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => {
      appendFileSync(join(root, "signals.jsonl"), JSON.stringify({ session, provider, signal, ts: Date.now() }) + "\n");
      if (provider === "antigravity") emit({ event: "result", result: { status: "ERROR", finished_reason: "interrupted", conversation_id: `fixture-${session}`, response: "" } });
      if (!prompt.includes("FIXTURE_SIGNAL_IGNORE")) setTimeout(() => process.exit(0), 30);
    });
    if (prompt.includes("FIXTURE_SIGNAL")) writeFileSync(join(root, `${session}.signal-ready`), "ready");
    if (prompt.includes("FIXTURE_HOLD")) setTimeout(finish, 700);
    else setInterval(() => {}, 1000);
  };
  const p = args.indexOf("-p");
  if (p >= 0 && args[p + 1] && !args[p + 1].startsWith("--")) run(args[p + 1]);
  else {
    let text = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", (chunk) => { text += chunk; });
    process.stdin.on("end", () => {
      if (args.includes("--input-format")) {
        const message = JSON.parse(text); text = message.message.content.map((part) => part.text).join("\n");
      }
      run(text);
    });
  }
}
