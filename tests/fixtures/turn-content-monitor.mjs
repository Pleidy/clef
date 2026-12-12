import os from "node:os";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { installFakeClis } from "./environment.mjs";

export async function startTurnContentMonitor(name) {
  const root = mkdtempSync(join(os.tmpdir(), `clef-${name}-`));
  os.homedir = () => root;
  syncBuiltinESMExports();
  Object.assign(process.env, {
    HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CLAUDE_CONFIG_DIR: join(root, ".claude"),
    CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"),
    CLEF_SESSION_ID: "", CLEF_SESSION_HOST: "", CLEF_HOST_GENERATION: "", CLEF_UPDATER_DISABLED: "1",
  });
  installFakeClis(root);
  const cwd = join(root, "project");
  mkdirSync(cwd);
  const reserved = createServer();
  await new Promise((resolve) => reserved.listen(0, "127.0.0.1", resolve));
  const port = reserved.address().port;
  process.env.AGENT_BRIDGE_PORT = String(port);
  await new Promise((resolve) => reserved.close(resolve));
  const store = await import("../../core/store.mjs");
  const { server } = await import("../../monitor/server.mjs");
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    store, cwd, base: `http://127.0.0.1:${port}`,
    async close() {
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await closed;
    },
  };
}
