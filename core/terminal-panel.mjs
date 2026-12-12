import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cliExecutionEnv, cliSearchDirs, executableExists } from "./shell.mjs";

const helper = fileURLToPath(new URL("./terminal-pty.py", import.meta.url));
const exec = promisify(execFile);
const clients = new Map();
const emit = (client, data) => client.response.write(`data: ${JSON.stringify(data)}\n\n`);

function stop(client, key, tab) {
  client.tabs.delete(key);
  tab.child.stdin.end();
  tab.lines.resume();
  return tab.closed;
}

export function connectTerminalPanel(res, headers) {
  const clientId = randomUUID(), client = { response: res, tabs: new Map() };
  clients.set(clientId, client);
  res.writeHead(200, { ...headers, "Content-Type": "text/event-stream; charset=utf-8" });
  emit(client, { clientId });
  const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
  res.once("close", () => {
    clearInterval(heartbeat);
    clients.delete(clientId);
    for (const [key, tab] of client.tabs) stop(client, key, tab);
  });
}

export async function closeSessionTerminals(sessionId) {
  const closing = [];
  for (const client of clients.values()) {
    for (const [key, tab] of client.tabs) {
      if (tab.sessionId !== sessionId) continue;
      closing.push(stop(client, key, tab));
      emit(client, { sessionId, tabId: tab.tabId, exit: true });
    }
  }
  await Promise.all(closing);
}

function dimensions({ cols, rows }) {
  if (![cols, rows].every((value) => Number.isInteger(value) && value > 0 && value <= 65535)) throw new Error("终端尺寸无效");
  return { cols, rows };
}

function directory(cwd) {
  if (typeof cwd !== "string" || !isAbsolute(cwd) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error("工作目录不存在或不是目录");
  return cwd;
}

export async function terminalPanelCommand(body, getSessionCwd) {
  const { action, clientId, sessionId, tabId } = body;
  if (action === "external") {
    const cwd = directory(getSessionCwd(sessionId));
    if (process.platform === "darwin") await exec("/usr/bin/open", ["-a", "Terminal", cwd]);
    else {
      const child = spawn("x-terminal-emulator", [], { cwd, detached: true, stdio: "ignore" });
      await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
      child.unref();
    }
    return { ok: true };
  }

  const client = clients.get(clientId);
  if (!client) throw new Error("终端连接已断开");
  if (typeof sessionId !== "string" || !Number.isSafeInteger(tabId) || tabId < 1) throw new Error("终端标签页无效");
  const key = `${sessionId}:${tabId}`, tab = client.tabs.get(key);
  if (action === "open") {
    if (tab) return { ok: true, shell: tab.shell };
    const sessionCwd = directory(getSessionCwd(sessionId)), cwd = body.cwd ? directory(body.cwd) : sessionCwd;
    const { cols, rows } = dimensions(body);
    const env = cliExecutionEnv(), shell = env.SHELL || userInfo().shell || "/bin/sh";
    const python = cliSearchDirs({ env }).map((dir) => join(dir, "python3")).find(executableExists);
    if (!python) throw new Error("未找到 python3，请安装 Python 3 后重试");
    const child = spawn(python, [helper, shell, String(rows), String(cols)], { cwd, stdio: ["pipe", "pipe", "ignore"],
      env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor", LANG: env.LANG || (process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8") } });
    const lines = createInterface({ input: child.stdout });
    const entry = { child, lines, sessionId, tabId, shell: basename(shell), closed: new Promise((resolve) => child.once("close", resolve)) };
    client.tabs.set(key, entry);
    child.stdin.on("error", () => {});
    child.once("error", () => {});
    let paused = false;
    lines.on("line", (line) => {
      if (client.tabs.get(key) !== entry) return;
      const data = JSON.parse(line);
      if (!emit(client, { ...data, sessionId, tabId }) && !paused) {
        paused = true;
        lines.pause();
        const resume = () => {
          paused = false;
          client.response.off("drain", resume);
          client.response.off("close", resume);
          lines.resume();
        };
        client.response.once("drain", resume);
        client.response.once("close", resume);
      }
    });
    child.once("close", (code) => {
      if (client.tabs.get(key) !== entry) return;
      client.tabs.delete(key);
      emit(client, { sessionId, tabId, exit: true, ...(code ? { error: "终端进程启动或运行失败" } : {}) });
    });
    return { ok: true, shell: entry.shell };
  }
  if (action === "close") {
    if (tab) await stop(client, key, tab);
    return { ok: true };
  }
  if (!tab) throw new Error("终端进程已退出");
  if (action === "input" && typeof body.input === "string") tab.child.stdin.write(JSON.stringify({ input: body.input }) + "\n");
  else if (action === "resize") tab.child.stdin.write(JSON.stringify(dimensions(body)) + "\n");
  else throw new Error("无效的终端操作");
  return { ok: true };
}
