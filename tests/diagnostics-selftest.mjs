import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { startTurnContentMonitor } from "./fixtures/turn-content-monitor.mjs";

const fixture = await startTurnContentMonitor("diagnostics");
const { store, cwd, base } = fixture;
const root = dirname(cwd), downloads = join(root, "Downloads"), output = join(downloads, "Clef 诊断.zip");
const now = Date.now(), iso = time => new Date(time).toISOString();
const key = randomUUID(), token = randomUUID(), auth = randomUUID(), secretInEnvironment = randomUUID();
let browser;
try {
  mkdirSync(downloads);
  const settings = store.writeSettings({
    onboarding: { promptedTargets: Object.keys(store.readSettings().providers) },
    customProviders: [{ id: "fake-relay", name: "Fixture relay", protocol: "openai-responses", runMode: "direct", baseUrl: "https://example.invalid/v1", apiKey: key }],
  });
  const raw = { ...settings, diagnosticTest: { accessToken: token, Authorization: `Basic ${auth}` } };
  writeFileSync(store.SETTINGS_FILE, JSON.stringify(raw));
  process.env.CLEF_DIAGNOSTIC_TEST_API_KEY = secretInEnvironment;
  store.appendLog("diagnostic-session", `session log :: ${key}\n`);
  writeFileSync(store.logPath("_monitor"), `[${iso(now - 48 * 60 * 60 * 1000)}] too old\n[${iso(now - 5000)}] current monitor Authorization: Bearer ${auth}\n`);
  writeFileSync(`${store.logPath("_monitor")}.old`, `[${iso(now - 60 * 60 * 1000)}] previous restart\n`);
  store.appendEvent("diagnostic-session", { type: "message", turnId: "round", ts: now - 25 * 60 * 60 * 1000, text: "old conversation record" });
  store.appendEvent("diagnostic-session", { type: "message", turnId: "round", ts: now - 1000, text: `current conversation record ${secretInEnvironment}`, headers: { "x-api-key": key, "Authorization": auth }, output: `token=${token}` });

  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await cdp("Page.navigate", { url: base });
  await waitFor('typeof window.__agentBridgeSelect === "function" && typeof window.createStandaloneFileTools === "function"');
  await click("#btn-bridge-info");
  await click('[data-settings-tab="general"]');
  assert(await evaluate('document.querySelector("#diagnostics-redaction").textContent.includes("API Key 会在导出时打码")'));
  await click("#btn-export-diagnostics");
  await waitFor('document.querySelector("#export-location-dialog").open');
  assert(await evaluate('document.querySelector("#export-location-path").value.endsWith(".zip")'));
  await evaluate(`document.querySelector("#export-location-path").value = ${JSON.stringify(output)}`);
  await click('#export-location-dialog [type="submit"]');
  await waitFor('!document.querySelector("#diagnostics-receipt").classList.contains("hidden")');
  assert.equal(await evaluate('document.querySelector("#diagnostics-path").textContent'), output);
  assert.equal(statSync(output).mode & 0o777, 0o600);
  const read = name => execFileSync("/usr/bin/unzip", ["-p", output, name], { encoding: "utf8" });
  const diagnosticText = read("diagnostics.json"), settingsText = read("settings.json");
  const current = read("logs/_monitor.log"), rotated = read("logs/_monitor.log.old"), session = read("logs/diagnostic-session.log"), events = read("events/diagnostic-session.jsonl");
  const data = JSON.parse(diagnosticText), redacted = JSON.parse(settingsText);
  assert.equal(data.nodeVersion, process.versions.node);
  assert.match(data.clefVersion, /^\d+\.\d+\.\d+$/);
  if (process.platform === "darwin") assert.match(data.macOSVersion, /^\d+(?:\.\d+)+$/);
  assert.equal(data.providers.length, 6);
  assert(data.integrations.targets.codex);
  assert.equal(data.customProviders[0].name, "Fixture relay");
  assert(!Object.hasOwn(data.customProviders[0], "apiKey"));
  assert(redacted.customProviders[0].apiKey === "[REDACTED]", "API key is masked in settings copy");
  assert(redacted.diagnosticTest.accessToken === "[REDACTED]", "access token is masked in settings copy");
  assert(redacted.diagnosticTest.Authorization === "[REDACTED]", "authorization is masked in settings copy");
  assert(current.includes("current monitor") && !current.includes("too old"));
  assert(rotated.includes("previous restart") && session.includes("session log"));
  assert(events.includes("current conversation record") && !events.includes("old conversation record"));
  const archiveText = [diagnosticText, settingsText, current, rotated, session, events].join("\n");
  for (const value of [key, token, auth, secretInEnvironment]) assert(!archiveText.includes(value), "no credential leaks in the diagnostic archive");
  console.log("PASS diagnostics ZIP contains versions, detection, integration status, masked settings and the last 24 hours of logs across rotations");

  await evaluate(`(() => { const original = window.fetch; window.fetch = (input, init) => {
    if (input === "/api/export/reveal") { window.revealedDiagnostic = JSON.parse(init.body).path; return Promise.resolve(new Response('{"ok":true}')); }
    return original(input, init);
  }; Object.defineProperty(navigator, "clipboard", { value: { writeText: async value => { window.copiedDiagnostic = value; } } }); })()`);
  await click("#diagnostics-receipt [data-reveal-export]");
  await waitFor(`window.revealedDiagnostic === ${JSON.stringify(output)}`);
  await click("#btn-copy-diagnostics");
  await waitFor('document.querySelector("#btn-copy-diagnostics").textContent === "已复制路径"');
  assert.equal(await evaluate('window.copiedDiagnostic'), output);
  console.log("PASS settings receipt reveals and copies the selected local path");
} finally {
  browser?.close();
  await fixture.close();
}
