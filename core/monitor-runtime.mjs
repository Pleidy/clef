/** Disk identity and listener-only restart shared by desktop and MCP startup. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { APP_ROOT, STATE_DIR } from "./store-base.mjs";

export function monitorIdentity(root = APP_ROOT) {
  const hash = createHash("sha256");
  const visit = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) visit(path);
      else if (/\.(mjs|js|html|css)$/.test(entry.name)) {
        const stat = statSync(join(root, path));
        hash.update(`${path}\0${stat.mtimeMs}\0${stat.size}\n`);
      }
    }
  };
  for (const dir of ["monitor", "core", "adapters", "mcp"]) visit(dir);
  return { version: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, fingerprint: hash.digest("hex") };
}

function isMonitorProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    return execFileSync("/bin/ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000,
    }).includes("monitor/server.mjs");
  } catch { return false; }
}

function listenerPids(port) {
  const pids = new Set();
  const file = join(STATE_DIR, port === 43917 ? "monitor.pid" : `monitor-${port}.pid`);
  if (existsSync(file)) {
    try {
      const pid = Number(readFileSync(file, "utf8").trim());
      if (isMonitorProcess(pid)) pids.add(pid);
    } catch {} // pid file removed by an exiting monitor between check and read
  }
  try {
    const output = execFileSync("/usr/sbin/lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000,
    });
    for (const line of output.trim().split(/\s+/)) {
      const pid = Number(line);
      if (isMonitorProcess(pid)) pids.add(pid);
    }
  } catch {}
  return [...pids];
}

export async function stopMonitorListener(port) {
  for (const pid of listenerPids(port)) {
    try { process.kill(pid, "SIGTERM"); } catch {}
  }
  for (let i = 0; i < 20; i++) {
    if (!listenerPids(port).length) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
