/** A single POSIX shell word. Never interpolate paths inside double quotes. */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function resolveCliBin(name, binEnv, { env = process.env, home = homedir() } = {}) {
  if (env[binEnv]) return env[binEnv];
  for (const directory of [...(env.PATH || "").split(":"), join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean)) {
    const file = join(directory, name);
    if (existsSync(file)) return file;
  }
  return name;
}

export function quoteShell(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}
