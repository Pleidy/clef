import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { getDescriptor, PROVIDER_IDS } from "../adapters/index.mjs";
import { probeInstallation } from "../core/cli-install.mjs";
import { getIntegrations } from "../core/integrations.mjs";
import { redactCredentialText } from "../core/session-interactions.mjs";
import { cliExecutionEnv, loginShellEnv } from "../core/shell.mjs";
import { EVENTS_DIR, LOGS_DIR, SETTINGS_FILE, normalizeSettings, readJsonSafe, stripTerminalOsc } from "../core/store.mjs";
import { saveExport, zipExport } from "./export-files.mjs";

const runFile = promisify(execFile);
const credentialField = /(?:key|token|authorization|secret|password)$/i;
const timestampPrefix = /^\[(\d{4}-\d\d-\d\dT[^\]]+)\] /;

function secretValues(value) {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) => typeof item === "string" && item && credentialField.test(key) ? [item] : secretValues(item));
}

function diagnosticRedactor(settings, env) {
  const secrets = [...new Set([...secretValues(settings), ...secretValues(env)].flatMap(value => [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)]))].sort((a, b) => b.length - a.length);
  return function redact(value) {
    if (typeof value === "string") return redactCredentialText(stripTerminalOsc(value), secrets);
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, credentialField.test(key) && item ? "[REDACTED]" : redact(item)]));
    return value;
  };
}

async function recentLogs(sourceDir, exportDir, filePattern, redact, since, until) {
  let entries;
  try { entries = await readdir(sourceDir, { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  await mkdir(exportDir);
  for (const entry of entries) {
    if (!entry.isFile() || !filePattern.test(entry.name)) continue;
    const source = join(sourceDir, entry.name);
    let sink, lines;
    try {
      const { birthtimeMs, mtimeMs } = await stat(source);
      if (mtimeMs < since) continue;
      // Legacy output without timestamps can be dated only if the file itself is recent.
      let at = birthtimeMs;
      lines = createInterface({ input: createReadStream(source), crlfDelay: Infinity });
      for await (const line of lines) {
        const prefix = timestampPrefix.exec(line);
        const body = prefix ? line.slice(prefix[0].length) : line;
        let record;
        try { record = JSON.parse(body); } catch {}
        const timestamp = prefix?.[1] || record?.ts || record?.at || record?.timestamp;
        if (timestamp) {
          const time = typeof timestamp === "number" ? (timestamp < 1e12 ? timestamp * 1000 : timestamp) : Date.parse(timestamp);
          if (Number.isFinite(time)) at = time;
        }
        if (at < since || at > until) continue;
        sink ||= await open(join(exportDir, redact(entry.name)), "w", 0o600);
        const safe = record && typeof record === "object" ? JSON.stringify(redact(record)) : redact(body);
        await sink.write(`${prefix?.[0] || ""}${safe}\n`);
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error; // The active log can rotate during export.
    } finally {
      lines?.close();
      await sink?.close();
    }
  }
}

export async function exportDiagnostics(destination, version) {
  const until = Date.now(), since = until - 24 * 60 * 60 * 1000;
  await loginShellEnv().catch(() => {});
  const env = cliExecutionEnv(), home = homedir();
  const diskSettings = readJsonSafe(SETTINGS_FILE, null);
  const settings = normalizeSettings(diskSettings);
  const redact = diagnosticRedactor(diskSettings || settings, env);
  const [providers, macOS] = await Promise.all([
    Promise.all(PROVIDER_IDS.map(async id => ({ id, enabled: settings.providers[id].enabled, ...await probeInstallation(getDescriptor(id), { run: runFile, env, home }) }))),
    process.platform === "darwin" ? runFile("/usr/bin/sw_vers", ["-productVersion"]).then(({ stdout }) => stdout.trim()) : null,
  ]);
  const diagnostics = {
    clefVersion: version, nodeVersion: process.versions.node, macOSVersion: macOS,
    logsFrom: new Date(since).toISOString(), logsUntil: new Date(until).toISOString(),
    providers, integrations: getIntegrations(true), customProviders: settings.customProviders.map(({ apiKey, ...provider }) => provider),
  };
  return saveExport(destination, async (contents, output) => {
    const json = async (name, value) => writeFile(join(contents, name), `${JSON.stringify(redact(value), null, 2)}\n`, { mode: 0o600 });
    await json("diagnostics.json", diagnostics);
    await json("settings.json", diskSettings || settings);
    await recentLogs(LOGS_DIR, join(contents, "logs"), /\.log(?:\.old)?$/, redact, since, until);
    await recentLogs(EVENTS_DIR, join(contents, "events"), /\.jsonl(?:\.old)?$/, redact, since, until);
    await zipExport(contents, output);
  });
}
