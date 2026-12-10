import { chmodSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { installFakeClis } from "./environment.mjs";
const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
export function installResidentClis(root, { all = false } = {}) {
  installFakeClis(root);
  for (const [provider, key] of [["codex", "CLEF_CODEX_BIN"], ["claude", "CLEF_CLAUDE_BIN"], ...(all ? [["opencode", "CLEF_OPENCODE_BIN"], ["antigravity", "CLEF_AGY_BIN"], ["pi", "CLEF_PI_BIN"], ["dsh", "CLEF_DSH_BIN"]] : [])]) {
    writeFileSync(process.env[key], `#!/bin/sh\nexport CLEF_NATIVE_PROVIDER=${provider}\nexec ${quote(process.execPath)} ${quote(fileURLToPath(new URL("fake-resident-cli.mjs", import.meta.url)))} "$@"\n`);
    chmodSync(process.env[key], 0o700);
  }
}
