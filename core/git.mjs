/** Avoid invoking Apple's Git placeholder before Command Line Tools are installed. */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { executableExists, cliSearchDirs } from "./shell.mjs";

export function gitReady(bin, run = execFileSync, platform = process.platform) {
  if (platform === "darwin" && bin === "/usr/bin/git") {
    try { run("/usr/bin/xcode-select", ["-p"], { stdio: "ignore", timeout: 10_000 }); } catch { return false; }
  }
  return Boolean(bin);
}

let checked, available;
export function resetGitCache() { checked = available = undefined; }
export function gitExecutable() {
  const directories = cliSearchDirs(), key = directories.join(":");
  if (key === checked && (!available || executableExists(available))) return available;
  checked = key;
  const examined = new Set();
  for (const directory of directories) {
    const bin = join(directory, "git");
    if (!executableExists(bin)) continue;
    let realBin = bin;
    try { realBin = realpathSync(bin); } catch {}
    if (examined.has(realBin)) continue;
    examined.add(realBin);
    let developer = "";
    if (gitReady(realBin, (command, args, options) => {
      const output = execFileSync(command, args, { ...options, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      developer = typeof output === "string" ? output.trim() : "";
      return output;
    })) {
      // /usr/bin/git is Apple's launcher. Use the installed binary already
      // located by the CLT check instead of repeating launcher startup for
      // every command in a bounded shadow snapshot.
      if (process.platform === "darwin" && realBin === "/usr/bin/git" && developer) {
        const native = join(developer, "usr/bin/git");
        if (executableExists(native)) return available = native;
      }
      return available = bin;
    }
  }
  return available = "";
}

export function execGit(args, options) {
  const bin = gitExecutable();
  if (!bin) throw new Error("未检测到 Git，工作树功能不可用");
  return execFileSync(bin, args, options);
}
