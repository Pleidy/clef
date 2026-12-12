import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { startTurnContentMonitor } from "./fixtures/turn-content-monitor.mjs";

const fixture = await startTurnContentMonitor("editors");
const { store, cwd, base } = fixture;
const root = dirname(cwd), bin = join(root, ".local", "bin"), apps = join(root, "editor-apps");
let browser;
try {
  const { detectEditors, defaultEditor, openInEditor } = await import("../core/editors.mjs");
  const { loginShellEnv } = await import("../core/shell.mjs");
  const { beginCheckpoint, finishCheckpoint } = await import("../core/checkpoints.mjs");
  await loginShellEnv().catch(() => {});
  mkdirSync(bin, { recursive: true });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  for (const command of ["code", "cursor", "zed"]) {
    writeFileSync(join(bin, command), `#!/bin/sh\nprintf '%s\\n' "$@" > "$HOME/editor-${command}"\n`, { mode: 0o700 });
  }
  const zedBundleCli = join(apps, "Zed.app", "Contents", "MacOS", "cli");
  mkdirSync(dirname(zedBundleCli), { recursive: true });
  writeFileSync(zedBundleCli, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const bundleEditors = detectEditors({ env: { PATH: "/usr/bin:/bin" }, home: join(root, "no-cli"), applicationDirs: [apps] });
  assert(bundleEditors.some(editor => editor.id === "zed"), "detect Zed CLI bundled in a macOS app");
  const installed = detectEditors();
  assert.deepEqual(installed.map(editor => editor.id), ["vscode", "cursor", "zed"]);
  assert.equal(defaultEditor(installed)?.id, "vscode");
  assert.equal(installed.find(editor => editor.id === "vscode").bin, join(bin, "code"));
  assert.equal(installed.find(editor => editor.id === "cursor").bin, join(bin, "cursor"));
  await openInEditor(installed.find(editor => editor.id === "zed"), cwd, { file: "with spaces.txt", line: 8 }, async (executable, args) => {
    assert.equal(executable, join(bin, "zed"));
    assert.deepEqual(args, [`${cwd}/with spaces.txt:8`]);
  });

  const id = randomUUID(), file = "with spaces.txt", absolute = join(cwd, file);
  const lines = ["one", "two", "three", "four", "before", "six", "seven", "eight"];
  writeFileSync(absolute, `${lines.join("\n")}\n`);
  store.upsertSessionMeta(id, { sessionId: id, title: "编辑器入口", provider: "codex", cwd, projectName: "编辑器测试项目", status: "completed" });
  store.appendEvent(id, { type: "turn_start", turnId: "edit", prompt: "修改第五行" });
  const checkpoint = await beginCheckpoint(id, "edit", cwd);
  lines[4] = "+++after";
  writeFileSync(absolute, `${lines.join("\n")}\n`);
  const changes = await finishCheckpoint(checkpoint);
  store.appendEvent(id, { type: "turn.changes", turnId: "edit", changes });
  store.appendEvent(id, { type: "turn_complete", turnId: "edit", status: "completed", finalMessage: "已修改第五行" });

  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const original = window.fetch;
    window.fetch = (url, init) => {
      if (window.noTestEditors && typeof url === 'string') {
        if (url.startsWith('/api/editors')) return Promise.resolve(new Response(JSON.stringify({ok: true, editors: [], selected: ''})));
        if (url === '/api/editor/open') return Promise.resolve(new Response(JSON.stringify({ok: false, code: 'no_editor'}), {status: 404}));
      }
      return original(url, init);
    };
  })()` });
  await cdp("Page.navigate", { url: `${base}/?sessionId=${id}` });
  await waitFor('document.querySelector("#btn-open-project").title === "在 VS Code 中打开项目" && document.querySelector(".turn-diff")');
  await click("#btn-open-project");
  const calls = command => readFileSync(join(root, `editor-${command}`), "utf8").trim().split("\n");
  for (let n = 0; n < 60; n++) {
    try { calls("code"); break; } catch (error) { if (error.code !== "ENOENT") throw error; }
    await browser.pause(30);
  }
  assert.deepEqual(calls("code"), [cwd]);
  await click('[data-action="load-turn-diff"]');
  await waitFor('document.querySelector(".diff-editor-link")?.dataset.editorLine === "5"');
  await click(".diff-editor-link");
  assert(await evaluate('!document.querySelector(".file-diff").open'), "editor action leaves the diff collapsed");
  for (let n = 0; n < 60 && calls("code").length < 2; n++) await browser.pause(30);
  assert.deepEqual(calls("code"), ["--goto", `${absolute}:5`]);
  console.log("PASS editor discovery, default order, direct project open and first changed line in a diff");

  await click("#btn-bridge-info");
  await click('[data-settings-tab="general"]');
  await waitFor('document.querySelector("#settings-editor").value === "vscode" && Number(document.querySelector("#settings-dispatch-budget").value) > 0');
  await evaluate(`(() => { const select = document.querySelector("#settings-editor"); select.value = "cursor";
    select.dispatchEvent(new Event("input", {bubbles: true})); select.dispatchEvent(new Event("change", {bubbles: true})); })()`);
  await click("#btn-save-general");
  await waitFor('document.querySelector("#desktop-feedback").textContent.includes("已保存")');
  assert.equal(store.readSettings().defaultEditor, "cursor");
  await click("#btn-close-settings");
  await waitFor('document.querySelector("#btn-open-project").title === "在 Cursor 中打开项目"');
  await click("#btn-open-project");
  for (let n = 0; n < 60; n++) {
    try { calls("cursor"); break; } catch (error) { if (error.code !== "ENOENT") throw error; }
    await browser.pause(30);
  }
  assert.deepEqual(calls("cursor"), [cwd]);

  await evaluate("window.noTestEditors = true");
  await click("#btn-open-project");
  await waitFor('!document.querySelector("#settings-pane-general").classList.contains("hidden") && !document.querySelector("#btn-detect-editors").classList.contains("hidden")');
  assert.equal(await evaluate('document.querySelector("#settings-editor-description").textContent'), "未检测到已安装的编辑器。安装 VS Code、Cursor 或 Zed 后可重新检测。");
  await evaluate("window.noTestEditors = false");
  await click("#btn-detect-editors");
  await waitFor('document.querySelector("#settings-editor").value === "cursor"');
  console.log("PASS general settings persist the chosen editor and the missing-editor entry leads to re-detection");
} finally {
  browser?.close();
  await fixture.close();
}
