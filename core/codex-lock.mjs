/**
 * Detect whether a Codex thread writer lock is currently held, identify the
 * holder (desktop / terminal / exec / other + PID + TTY), and optionally wait
 * for it to be released.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { BRIDGE_ROOT } from "./store-base.mjs";

export function codexHomes({ home = homedir(), bridgeRoot = BRIDGE_ROOT } = {}) {
  const bridgeHome = process.env.CLEF_CODEX_HOME || process.env.BRIDGE_CODEX_HOME || join(bridgeRoot, "codex-home");
  return [...new Set([bridgeHome, join(bridgeHome, "api-key"),
    process.env.CODEX_HOME || join(home, ".codex"), join(home, ".codex"), join(home, ".clef", "codex-home")])];
}
const LOCK_DIRS = codexHomes().map((dir) => join(dir, "thread-writer-locks"));

export function inspectCodexLock(threadId) {
  if (!threadId) return { locked: false };
  const lockFile = LOCK_DIRS.map((d) => join(d, `${threadId}.lock`)).find((p) => existsSync(p));
  if (!lockFile) return { locked: false };

  let pid = null;
  try {
    const out = execFileSync("/usr/sbin/lsof", ["-t", lockFile], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    const first = out.split(/\s+/).find((x) => /^\d+$/.test(x));
    if (first) pid = Number(first);
  } catch {
    // lsof exits 1 when no process holds the file open
    return { locked: false };
  }

  if (!pid) return { locked: false };

  let tty = "";
  let command = "";
  try {
    const psOut = execFileSync("/bin/ps", ["-p", String(pid), "-o", "tty=,command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    const m = psOut.match(/^(\S+)\s+([\s\S]+)$/);
    if (m) {
      tty = m[1] === "??" ? "" : m[1];
      command = m[2].trim();
    }
  } catch {}

  let lockedBy = "other";
  if (/ChatGPT\.app|Codex\+\+\.app|app-server/i.test(command)) {
    lockedBy = "desktop";
  } else if (/\bcodex\b.*\bexec\b/i.test(command)) {
    lockedBy = "exec";
  } else if (tty && /\bcodex\b/i.test(command)) {
    lockedBy = "terminal";
  }

  return { locked: true, lockedBy, pid, tty, command, lockFile };
}

export async function waitForCodexUnlock(threadId, waitSec = 0) {
  const first = inspectCodexLock(threadId);
  if (!first.locked || !waitSec || waitSec <= 0) return first;

  const deadline = Date.now() + waitSec * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    const cur = inspectCodexLock(threadId);
    if (!cur.locked) return { locked: false, waited: true };
  }
  return inspectCodexLock(threadId);
}

export function formatLockAdvice(threadId, info) {
  const who =
    info.lockedBy === "desktop"
      ? "Codex Desktop / ChatGPT.app（需完全退出 ⌘Q 才会释放，仅切换会话不会释放）"
      : info.lockedBy === "terminal"
        ? `终端交互式 codex（tty=${info.tty || "未知"}，pid=${info.pid}，需在对应终端 /quit 或 Ctrl-C）`
        : info.lockedBy === "exec"
          ? `另一个后台 codex exec 正在运行（pid=${info.pid}，等待其完成即可）`
          : `外部进程（pid=${info.pid}，${info.command?.slice(0, 80) || "未知"}）`;
  return (
    `Codex 会话 ${threadId} 当前被占用：locked_by=${info.lockedBy} pid=${info.pid}${info.tty ? ` tty=${info.tty}` : ""}\n` +
    `占用方：${who}\n` +
    `可选方案：(1) 释放占用后带 wait_lock_sec（如 600）等待并续接原会话；(2) 传 fork: true 分叉出新会话继续执行。`
  );
}
