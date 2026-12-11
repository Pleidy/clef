/** Install model CLI stand-ins only inside the caller's temporary fixture root. */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
export function installFakeClis(root) {
  const registration = new URL("./register-bridge-process.mjs", import.meta.url).href;
  if (!process.env.NODE_OPTIONS?.includes(registration)) process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, `--import=${registration}`].filter(Boolean).join(" ");
  const state = join(root, ".clef", "state");
  mkdirSync(state, { recursive: true });
  if (!existsSync(join(state, "settings.json"))) writeFileSync(join(state, "settings.json"), JSON.stringify({ onboarding: { completedAt: 1, integrationSkippedAt: null, promptedTargets: [] }, providers: Object.fromEntries(["codex", "claude", "antigravity", "opencode", "pi", "dsh"].map((id, i) => [id, { enabled: i < 3 }])) }));
  process.env.DEEPSEEK_API_KEY = "clef-fixture-dsh-key";
  mkdirSync(join(root, "bin"), { recursive: true });
  process.env.CLEF_FIXTURE_DIR = join(root, "processes");
  for (const [key, source] of [["CLEF_AGY_BIN", "fake-cli.mjs"], ["CLEF_CODEX_BIN", "fake-cli.mjs"], ["CLEF_CLAUDE_BIN", "fake-cli.mjs"], ["CLEF_OPENCODE_BIN", "fake-cli.mjs"], ["CLEF_PI_BIN", "fake-cli.mjs"], ["CLEF_DSH_BIN", "fake-cli.mjs"], ["CLEF_PS_BIN", "fake-ps.mjs"]]) {
    const file = join(root, "bin", key);
    const provider = ({ CLEF_OPENCODE_BIN: "opencode", CLEF_PI_BIN: "pi", CLEF_DSH_BIN: "dsh" })[key];
    writeFileSync(file, `#!/bin/sh\n${provider ? `export CLEF_FIXTURE_PROVIDER=${provider}\n` : ""}exec ${quote(process.execPath)} ${quote(fileURLToPath(new URL(source, import.meta.url)))} "$@"\n`);
    chmodSync(file, 0o700); process.env[key] = file;
  }
}
