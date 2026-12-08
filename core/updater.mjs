/**
 * Clef zero-dependency auto-updater engine (GitHub Releases driven).
 *
 * Supports two install modes:
 *   1. `bundle` — standalone `/Applications/Clef.app` (download zip + SHA-256 + Info.plist check + detached atomic swap)
 *   2. `git`    — git checkout on `main` (notify-only by default; manual update fast-forwards validated release tag + rebuilds)
 *
 * Security & operational invariants:
 *   - `repo` is locked to a code constant ("Pleidy/clef"), overridable only via `CLEF_UPDATE_REPO` env var.
 *   - All network requests use `/usr/bin/curl --proto =https` so HTTP(S) proxy settings work reliably.
 *   - Strict tag (`^v\d+\.\d+\.\d+$`), asset URL prefix, redirect host whitelist, and SHA-256 verification.
 *   - Never interrupts active or queued Clef workers (`update.lock` coordinates with runner.mjs).
 *   - Detached apply helper runs from `~/.clef/updates/` outside the replaced `.app` bundle, stops old Clef.app
 *     before swapping (avoiding single-instance reactivation of old binary), and restarts 43917 via LISTEN-only launch.mjs.
 */

import { gitExecutable } from "./git.mjs";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  APP_ROOT,
  BATCHES_DIR,
  DATA_ROOT,
  STATE_DIR,
  UPDATE_LOCK_FILE,
  atomicWriteJson,
  readJsonSafe,
  readLiveState,
  readSessionsIndex,
  readSettings,
} from "./store.mjs";

const execFileAsync = promisify(execFile);

export const DEFAULT_UPDATE_REPO = "Pleidy/clef";
export const UPDATE_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
export const UPDATE_POLL_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const UPDATE_LOCK_STALE_MS = 10 * 60 * 1000; // 10 minutes
export const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
export const TAG_RE = /^v(\d+)\.(\d+)\.(\d+)$/;
export const ALLOWED_DOWNLOAD_HOSTS = new Set([
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
]);

const UPDATES_DIR = join(DATA_ROOT, "updates");
const APPLY_STATUS_FILE = join(UPDATES_DIR, "apply-status.json");
const CACHE_FILE = join(STATE_DIR, "updater-cache.json");
const bundledApp = (appRoot) => appRoot.endsWith(".app/Contents/Resources/clef") ? dirname(dirname(dirname(appRoot))) : "";

export function resolveUpdateRepo(env = process.env) {
  const override = typeof env?.CLEF_UPDATE_REPO === "string" ? env.CLEF_UPDATE_REPO.trim() : "";
  if (override) {
    if (!REPO_RE.test(override)) throw new Error("无效的 CLEF_UPDATE_REPO 格式");
    return override;
  }
  return DEFAULT_UPDATE_REPO;
}

export function parseSemver(raw) {
  const clean = String(raw || "").trim().replace(/^v/i, "");
  const m = clean.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function isValidReleaseTag(tag) {
  return typeof tag === "string" && TAG_RE.test(tag.trim());
}

export function validateAssetUrl(urlStr, repo, tag) {
  if (typeof urlStr !== "string" || !urlStr) return false;
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const expectedPrefix = `https://github.com/${repo}/releases/download/${tag}/`;
  return urlStr.startsWith(expectedPrefix);
}

export function isAllowedDownloadHost(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === "https:" && ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function parseSha256Sums(content, expectedFilename) {
  const lines = String(content || "").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!m) continue;
    const hash = m[1].toLowerCase();
    const file = m[2].trim().replace(/^\.\//, "");
    if (file === expectedFilename || file.endsWith(`/${expectedFilename}`)) {
      return hash;
    }
  }
  return "";
}

export function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

export function readCurrentVersion(appRoot = APP_ROOT) {
  try {
    const pkg = JSON.parse(readFileSync(join(appRoot, "package.json"), "utf8"));
    return typeof pkg?.version === "string" && pkg.version.trim() ? pkg.version.trim() : "1.1.0";
  } catch {
    return "1.1.0";
  }
}

export function isUpdateLocked(lockFile = UPDATE_LOCK_FILE, nowMs = Date.now()) {
  try {
    if (!existsSync(lockFile)) return false;
    const st = statSync(lockFile);
    if (nowMs - st.mtimeMs > UPDATE_LOCK_STALE_MS) {
      rmSync(lockFile, { force: true });
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function acquireUpdateLock(meta = {}, lockFile = UPDATE_LOCK_FILE) {
  mkdirSync(join(lockFile, ".."), { recursive: true });
  if (isUpdateLocked(lockFile)) {
    throw new Error("已有更新任务正在执行，请稍候");
  }
  writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAtMs: Date.now(), ...meta }, null, 2), {
    encoding: "utf8",
    flag: "wx",
  });
}

export function releaseUpdateLock(lockFile = UPDATE_LOCK_FILE) {
  try {
    rmSync(lockFile, { force: true });
  } catch {}
}

export function detectInstallContext({ appRoot = APP_ROOT, installApp = process.env.CLEF_APP_PATH || bundledApp(appRoot), arch = process.arch } = {}) {
  const version = readCurrentVersion(appRoot);
  if (appRoot.includes("/AppTranslocation/")) {
    return {
      mode: "translocated",
      version,
      arch,
      canSelfUpdate: false,
      reason: "当前正在只读隔离路径（App Translocation）运行，请将 Clef.app 拖入「应用程序」文件夹后重新打开。",
    };
  }
  if (existsSync(join(appRoot, ".git"))) {
    let writable = true;
    if (installApp) { try { accessSync(dirname(installApp), fsConstants.W_OK); } catch { writable = false; } }
    const git = Boolean(gitExecutable());
    return {
      mode: "git",
      version,
      arch,
      canSelfUpdate: git && writable,
      reason: !writable ? `${dirname(installApp)} 目录当前不可写，请手动更新。` : git ? "" : "未检测到 Git，源码更新不可用",
    };
  }
  const expectedBundledRoot = join(installApp, "Contents", "Resources", "clef");
  if (appRoot === expectedBundledRoot) {
    let writable = false;
    try {
      accessSync(dirname(installApp), fsConstants.W_OK);
      writable = true;
    } catch {}
    return {
      mode: "bundle",
      version,
      arch,
      canSelfUpdate: writable,
      reason: writable ? "" : `${dirname(installApp)} 目录当前不可写，请在 GitHub Releases 手动下载替换。`,
    };
  }
  return {
    mode: "custom",
    version,
    arch,
    canSelfUpdate: false,
    reason: "当前运行路径不在 Clef.app 且非 Git 仓库，请从 GitHub Releases 手动更新。",
  };
}

export function countBusyWork({ batchesDir = BATCHES_DIR } = {}) {
  let activeSessions = 0;
  try {
    const idx = readSessionsIndex();
    for (const meta of Object.values(idx.sessions || {})) {
      const live = readLiveState(meta.sessionId);
      const status = live?.status || meta.status || "";
      if (status === "running" || status === "starting") activeSessions += 1;
    }
  } catch {}

  let queuedTasks = 0;
  try {
    if (existsSync(batchesDir)) {
      for (const name of readdirSync(batchesDir)) {
        if (!name.endsWith(".json")) continue;
        const b = readJsonSafe(join(batchesDir, name), null);
        if (!b || !Array.isArray(b.tasks)) continue;
        for (const t of b.tasks) {
          if (t.state === "queued" || t.state === "starting" || t.state === "running") {
            queuedTasks += 1;
          }
        }
      }
    }
  } catch {}

  return { activeSessions, queuedTasks, busy: activeSessions > 0 || queuedTasks > 0 };
}

function buildProxyEnv(baseEnv = process.env, settingsReader = readSettings) {
  const out = { ...baseEnv };
  try {
    const guard = settingsReader()?.providers?.claude?.proxyGuard;
    if (guard?.enabled && guard.proxyUrl && !out.HTTPS_PROXY && !out.https_proxy) {
      out.HTTPS_PROXY = guard.proxyUrl;
      out.https_proxy = guard.proxyUrl;
    }
  } catch {}
  return out;
}

async function defaultCurlJson(url, { etag = "", userAgent = `Clef/${readCurrentVersion()}`, env = process.env } = {}) {
  const headerFile = join(UPDATES_DIR, `hdr-${process.pid}-${randomBytes(4).toString("hex")}.txt`);
  mkdirSync(UPDATES_DIR, { recursive: true });
  const args = [
    "-sSL",
    "--proto", "=https",
    "--connect-timeout", "8",
    "--max-time", "15",
    "-H", "Accept: application/vnd.github+json",
    "-H", `User-Agent: ${userAgent}`,
    "-D", headerFile,
    "-w", "\n%{http_code}",
  ];
  if (etag) args.push("-H", `If-None-Match: ${etag}`);
  args.push(url);
  try {
    const { stdout } = await execFileAsync("/usr/bin/curl", args, {
      env,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
      timeout: 20_000,
    });
    const lastNl = stdout.lastIndexOf("\n");
    const status = Number(stdout.slice(lastNl + 1).trim()) || 0;
    const body = lastNl >= 0 ? stdout.slice(0, lastNl) : "";
    let nextEtag = etag;
    try {
      const hdrs = readFileSync(headerFile, "utf8");
      const m = hdrs.match(/^etag:\s*(.+)$/im);
      if (m) nextEtag = m[1].trim();
    } catch {}
    if (status === 304) return { status: 304, etag: nextEtag, data: null };
    if (status === 404) return { status: 404, etag: "", data: null };
    if (status < 200 || status >= 300) throw new Error(`GitHub API 返回 HTTP ${status}`);
    return { status, etag: nextEtag, data: JSON.parse(body) };
  } finally {
    try { rmSync(headerFile, { force: true }); } catch {}
  }
}

async function defaultCurlDownload(url, destPath, { userAgent = `Clef/${readCurrentVersion()}`, env = process.env, maxTimeSec = 180 } = {}) {
  mkdirSync(join(destPath, ".."), { recursive: true });
  const args = [
    "-fsSL",
    "--proto", "=https",
    "--max-redirs", "5",
    "--connect-timeout", "10",
    "--max-time", String(maxTimeSec),
    "-H", `User-Agent: ${userAgent}`,
    "-w", "%{url_effective}",
    "-o", destPath,
    url,
  ];
  const { stdout } = await execFileAsync("/usr/bin/curl", args, {
    env,
    encoding: "utf8",
    maxBuffer: 256 * 1024,
    timeout: (maxTimeSec + 10) * 1000,
  });
  const finalUrl = stdout.trim();
  if (finalUrl && !isAllowedDownloadHost(finalUrl)) {
    try { rmSync(destPath, { force: true }); } catch {}
    throw new Error(`下载重定向域名不在白名单内：${finalUrl}`);
  }
  return { finalUrl };
}

function buildDetachedHelperSource() {
  return `#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const cfg = JSON.parse(readFileSync(process.argv[2], "utf8"));
const statusFile = cfg.statusFile;
const lockFile = cfg.lockFile;

function writeStatus(patch) {
  try {
    writeFileSync(statusFile, JSON.stringify({ ...patch, updatedAtMs: Date.now() }, null, 2));
  } catch {}
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function findAppPids() {
  if (!cfg.installApp) return [];
  try {
    const out = execFileSync("/usr/bin/pgrep", ["-f", join(cfg.installApp, "Contents/MacOS/Clef").split("").map((c) => ".*+?^$".includes(c) || "{}()|[]".includes(c) || c.charCodeAt(0) === 92 ? String.fromCharCode(92) + c : c).join("")], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out.split(/\\s+/).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 1 && n !== process.pid);
  } catch {
    return [];
  }
}

function stopRunningApp() {
  const pids = findAppPids();
  for (const pid of pids) {
    try { process.kill(pid, "SIGTERM"); } catch {}
  }
  for (let i = 0; i < 40; i += 1) {
    if (findAppPids().length === 0) return;
    sleep(200);
  }
  for (const pid of findAppPids()) {
    try { process.kill(pid, "SIGKILL"); } catch {}
  }
  sleep(300);
}

function swapApp(stagedApp) {
    const installApp = cfg.installApp;
    const bakApp = join(dirname(installApp), ".Clef.app.bak");
    writeStatus({ state: "applying", step: "swapping_bundle", message: "正在原子替换 " + installApp + "…" });
    if (existsSync(bakApp)) {
      rmSync(bakApp, { recursive: true, force: true });
    }
    let movedOld = false;
    try {
      if (existsSync(installApp)) {
        renameSync(installApp, bakApp);
        movedOld = true;
      }
      renameSync(stagedApp, installApp);
    } catch (err) {
      if (movedOld && existsSync(bakApp) && !existsSync(installApp)) {
        try { renameSync(bakApp, installApp); } catch {}
      }
      throw err;
    }
}


try {
  writeStatus({ state: "applying", step: "stopping_app", message: "正在关闭旧版 Clef 应用…" });
  stopRunningApp();

  if (cfg.mode === "bundle") {
    const installApp = cfg.installApp;
    swapApp(cfg.stagedApp);
    if (cfg.stagingRoot) {
      try { rmSync(cfg.stagingRoot, { recursive: true, force: true }); } catch {}
    }
    writeStatus({ state: "applying", step: "restarting_monitor", message: "正在重启 Clef 监听服务…" });
    const newLaunch = join(installApp, "Contents", "Resources", "clef", "monitor", "launch.mjs");
    execFileSync(cfg.nodePath, [newLaunch, "--restart"], { stdio: "ignore", timeout: 25000 });
  } else if (cfg.mode === "git") {
    writeStatus({ state: "applying", step: "git_pull", message: \`正在快进更新至 \${cfg.tag}…\` });
    execFileSync(cfg.gitPath, ["-C", cfg.appRoot, "fetch", "origin", "tag", cfg.tag, "--no-tags"], { stdio: "pipe", timeout: 60000 });
    execFileSync(cfg.gitPath, ["-C", cfg.appRoot, "merge", "--ff-only", "FETCH_HEAD"], { stdio: "pipe", timeout: 30000 });
    writeStatus({ state: "applying", step: "building_app", message: "正在重新编译并安装 Clef.app…" });
    execFileSync("/bin/bash", [join(cfg.appRoot, "desktop", "build.sh")], { stdio: "pipe", timeout: 180000 });
    if (cfg.installApp) {
      const stagedApp = join(dirname(cfg.installApp), ".Clef.app.new-" + process.pid);
      try {
        execFileSync("/usr/bin/ditto", [join(cfg.appRoot, "desktop/build/Clef.app"), stagedApp], { stdio: "pipe", timeout: 60000 });
        swapApp(stagedApp);
      } finally { if (existsSync(stagedApp)) { try { rmSync(stagedApp, { recursive: true, force: true }); } catch {} } }
    }
    writeStatus({ state: "applying", step: "restarting_monitor", message: "正在重启 Clef 监听服务…" });
    execFileSync(cfg.nodePath, [join(cfg.appRoot, "monitor", "launch.mjs"), "--restart"], { stdio: "ignore", timeout: 25000 });
  }

  try { rmSync(lockFile, { force: true }); } catch {}
  writeStatus({ state: "relaunching", step: "relaunching_app", targetVersion: cfg.targetVersion, message: "正在重新打开新版 Clef…" });
  if (cfg.relaunchApp && cfg.installApp) {
    for (let i = 0; i < 15; i += 1) {
      if (findAppPids().length === 0) break;
      sleep(200);
    }
    spawnSync("/usr/bin/open", ["-a", cfg.installApp], { stdio: "ignore" });
  }
  writeStatus({ state: "done", step: "done", targetVersion: cfg.targetVersion, message: \`已更新至 v\${cfg.targetVersion}\` });
} catch (err) {
  try { rmSync(lockFile, { force: true }); } catch {}
  writeStatus({ state: "failed", step: "failed", error: String(err?.stderr?.toString?.() || err?.message || err).slice(0, 600) });
  process.exit(1);
}
`;
}

export function createUpdater({
  appRoot = APP_ROOT,
  installApp = process.env.CLEF_APP_PATH || bundledApp(appRoot),
  arch = process.arch,
  env = process.env,
  settingsReader = readSettings,
  lockFile = UPDATE_LOCK_FILE,
  cacheFile = CACHE_FILE,
  statusFile = APPLY_STATUS_FILE,
  updatesDir = UPDATES_DIR,
  batchesDir = BATCHES_DIR,
  curlJson = defaultCurlJson,
  curlDownload = defaultCurlDownload,
  run = execFileAsync,
  now = Date.now,
} = {}) {
  let inFlightCheck = null;
  let lastState = null;

  function loadCache() {
    return readJsonSafe(cacheFile, null);
  }

  function saveCache(obj) {
    try {
      atomicWriteJson(cacheFile, obj, { mode: 0o600 });
    } catch {}
  }

  function readApplyStatus() {
    const raw = readJsonSafe(statusFile, null);
    if (!raw) return null;
    if (raw.updatedAtMs && now() - raw.updatedAtMs > 15 * 60 * 1000 && ["done", "failed"].includes(raw.state)) {
      return null;
    }
    return raw;
  }

  function buildStatusPayload(cached = null, extra = {}) {
    const ctx = detectInstallContext({ appRoot, installApp, arch });
    const repo = resolveUpdateRepo(env);
    const updaterSettings = settingsReader()?.updater || { autoCheck: true, autoInstall: false };
    const latestTag = cached?.tag || "";
    const latestVersion = latestTag ? latestTag.replace(/^v/, "") : "";
    const hasUpdate = Boolean(latestVersion && compareSemver(latestVersion, ctx.version) > 0);
    const apply = readApplyStatus();
    const busyInfo = countBusyWork({ batchesDir });
    const unsupportedArch = Boolean(hasUpdate && ctx.mode === "bundle" && !cached?.assetUrl);

    return {
      repo,
      currentVersion: ctx.version,
      installMode: ctx.mode,
      arch: ctx.arch,
      canSelfUpdate: ctx.canSelfUpdate && !unsupportedArch,
      disabledReason: unsupportedArch
        ? `暂未提供 ${ctx.arch} 架构的独立安装包，请前往 GitHub Releases 手动获取。`
        : ctx.reason,
      autoCheck: updaterSettings.autoCheck !== false,
      autoInstall: ctx.mode === "git" ? false : updaterSettings.autoInstall === true,
      hasUpdate,
      latestTag,
      latestVersion,
      releaseName: cached?.name || latestTag,
      releaseUrl: cached?.htmlUrl || (latestTag ? `https://github.com/${repo}/releases/tag/${latestTag}` : `https://github.com/${repo}/releases`),
      releaseNotes: cached?.body || "",
      publishedAt: cached?.publishedAt || "",
      assetName: cached?.assetName || "",
      assetUrl: cached?.assetUrl || "",
      checksumUrl: cached?.checksumUrl || "",
      checkedAtMs: cached?.checkedAtMs || null,
      updating: isUpdateLocked(lockFile, now()) || Boolean(apply && ["applying", "relaunching"].includes(apply.state)),
      busy: busyInfo.busy,
      activeSessions: busyInfo.activeSessions,
      queuedTasks: busyInfo.queuedTasks,
      applyStatus: apply,
      ...extra,
    };
  }

  async function checkForUpdates({ force = false } = {}) {
    if (inFlightCheck) return inFlightCheck;
    const cached = loadCache();
    if (!force && cached?.checkedAtMs && now() - cached.checkedAtMs < UPDATE_CACHE_TTL_MS) {
      lastState = buildStatusPayload(cached);
      return lastState;
    }

    inFlightCheck = (async () => {
      const repo = resolveUpdateRepo(env);
      const ctx = detectInstallContext({ appRoot, installApp, arch });
      const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
      const proxyEnv = buildProxyEnv(env, settingsReader);
      try {
        const res = await curlJson(apiUrl, {
          etag: force ? "" : cached?.etag || "",
          userAgent: `Clef/${ctx.version}`,
          env: proxyEnv,
        });
        if (res.status === 304 && cached) {
          const refreshed = { ...cached, etag: res.etag || cached.etag, checkedAtMs: now() };
          saveCache(refreshed);
          lastState = buildStatusPayload(refreshed);
          return lastState;
        }
        if (res.status === 404 || !res.data) {
          const empty = {
            tag: "",
            name: "",
            htmlUrl: `https://github.com/${repo}/releases`,
            body: "",
            publishedAt: "",
            assetName: "",
            assetUrl: "",
            checksumUrl: "",
            etag: "",
            checkedAtMs: now(),
          };
          saveCache(empty);
          lastState = buildStatusPayload(empty);
          return lastState;
        }
        const rel = res.data;
        const tag = String(rel.tag_name || "").trim();
        if (!isValidReleaseTag(tag)) {
          throw new Error(`远端 Release Tag 格式不合法：${tag || "(空)"}`);
        }
        const assets = Array.isArray(rel.assets) ? rel.assets : [];
        const wantedAssetName = `Clef-${tag}-macos-${ctx.arch}.zip`;
        const zipAsset = assets.find((a) => a?.name === wantedAssetName) || null;
        const sumAsset = assets.find((a) => a?.name === "SHA256SUMS.txt") || null;

        const assetUrl = zipAsset && validateAssetUrl(zipAsset.browser_download_url, repo, tag)
          ? zipAsset.browser_download_url
          : "";
        const checksumUrl = sumAsset && validateAssetUrl(sumAsset.browser_download_url, repo, tag)
          ? sumAsset.browser_download_url
          : "";

        const nextCache = {
          tag,
          name: String(rel.name || tag),
          htmlUrl: typeof rel.html_url === "string" && rel.html_url.startsWith(`https://github.com/${repo}/`)
            ? rel.html_url
            : `https://github.com/${repo}/releases/tag/${tag}`,
          body: String(rel.body || "").slice(0, 8000),
          publishedAt: String(rel.published_at || ""),
          assetName: zipAsset?.name || "",
          assetUrl,
          checksumUrl,
          etag: res.etag || "",
          checkedAtMs: now(),
        };
        saveCache(nextCache);
        lastState = buildStatusPayload(nextCache);
        return lastState;
      } catch (err) {
        lastState = buildStatusPayload(cached, { error: String(err?.message || err) });
        return lastState;
      } finally {
        inFlightCheck = null;
      }
    })();

    return inFlightCheck;
  }

  function getStatus() {
    const cached = loadCache();
    return buildStatusPayload(cached, lastState?.error ? { error: lastState.error } : {});
  }

  async function verifyGitReady(tag) {
    const { stdout: branch } = await run(gitExecutable(), ["-C", appRoot, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8", timeout: 5000 });
    if (branch.trim() !== "main") {
      throw new Error(`当前位于分支 ${branch.trim()}，仅允许在 main 分支执行自动更新`);
    }
    const { stdout: dirty } = await run(gitExecutable(), ["-C", appRoot, "status", "--porcelain"], { encoding: "utf8", timeout: 5000 });
    if (dirty.trim()) {
      throw new Error("当前 Git 工作区存在未提交改动，已阻止覆盖，请先提交或暂存后再更新");
    }
    try {
      await run(gitExecutable(), ["-C", appRoot, "merge-base", "--is-ancestor", `refs/tags/${tag}`, "HEAD"], { encoding: "utf8", timeout: 5000 });
      return { alreadyContained: true };
    } catch {
      return { alreadyContained: false };
    }
  }

  async function prepareBundleStaging(status) {
    if (!status.assetUrl || !status.checksumUrl) {
      throw new Error("Release 缺少对应架构的压缩包或 SHA256SUMS.txt 校验文件");
    }
    const proxyEnv = buildProxyEnv(env, settingsReader);
    const stagingRoot = join(updatesDir, `stage-${Date.now()}-${randomBytes(4).toString("hex")}`);
    let stagedApp;
    try {
      const extractDir = join(stagingRoot, "extract");
      mkdirSync(extractDir, { recursive: true });
      const zipPath = join(stagingRoot, status.assetName);
      const sumPath = join(stagingRoot, "SHA256SUMS.txt");

      atomicWriteJson(statusFile, { state: "applying", step: "downloading", message: `正在下载 ${status.assetName}…`, updatedAtMs: now() });
      await curlDownload(status.checksumUrl, sumPath, { userAgent: `Clef/${status.currentVersion}`, env: proxyEnv, maxTimeSec: 30 });
      await curlDownload(status.assetUrl, zipPath, { userAgent: `Clef/${status.currentVersion}`, env: proxyEnv, maxTimeSec: 240 });

      atomicWriteJson(statusFile, { state: "applying", step: "verifying", message: "正在校验 SHA-256 与应用包完整性…", updatedAtMs: now() });
      const expectedHash = parseSha256Sums(readFileSync(sumPath, "utf8"), status.assetName);
      if (!expectedHash) {
        throw new Error(`SHA256SUMS.txt 中未找到 ${status.assetName} 的校验条目`);
      }
      const actualHash = sha256File(zipPath);
      if (actualHash !== expectedHash) {
        throw new Error("下载包 SHA-256 校验失败，已拒绝安装");
      }

      await run("/usr/bin/ditto", ["-x", "-k", zipPath, extractDir], { encoding: "utf8", timeout: 60000 });
      const topEntries = readdirSync(extractDir).filter((n) => n !== "__MACOSX" && !n.startsWith("."));
      if (topEntries.length !== 1 || topEntries[0] !== "Clef.app") {
        throw new Error(`解压包结构异常（顶层应仅含 Clef.app，实际：${topEntries.join(", ")}）`);
      }
      const unpackedApp = join(extractDir, "Clef.app");
      const plistPath = join(unpackedApp, "Contents", "Info.plist");
      const { stdout: plistJson } = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", plistPath], { encoding: "utf8", timeout: 5000 });
      const plist = JSON.parse(plistJson);
      if (plist?.CFBundleIdentifier !== "com.clef.desktop") {
        throw new Error(`应用 Bundle ID 不匹配：${plist?.CFBundleIdentifier || "(空)"}`);
      }
      if (plist?.CFBundleShortVersionString !== status.latestVersion) {
        throw new Error(`包内版本号（${plist?.CFBundleShortVersionString}）与目标版本（${status.latestVersion}）不一致`);
      }
      await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", unpackedApp], { encoding: "utf8", timeout: 20000 });

      stagedApp = join(dirname(installApp), `.Clef.app.new-${randomBytes(4).toString("hex")}`);
      await run("/usr/bin/ditto", [unpackedApp, stagedApp], { encoding: "utf8", timeout: 60000 });
      await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", stagedApp], { encoding: "utf8", timeout: 20000 });
      return { stagingRoot, stagedApp };
    } catch (error) {
      if (stagedApp) { try { rmSync(stagedApp, { recursive: true, force: true }); } catch {} }
      try { rmSync(stagingRoot, { recursive: true, force: true }); } catch {}
      throw error;
    }
  }

  async function applyUpdate({ relaunchApp = true } = {}) {
    const status = await checkForUpdates({ force: true });
    if (!status.hasUpdate) {
      return { ok: false, error: "当前已是最新版本" };
    }
    if (!status.canSelfUpdate) {
      return { ok: false, error: status.disabledReason || "当前安装形态不支持自动更新" };
    }
    const busyInfo = countBusyWork({ batchesDir });
    if (busyInfo.busy) {
      return {
        ok: false,
        error: `当前有 ${busyInfo.activeSessions} 个运行中会话、${busyInfo.queuedTasks} 个排队任务，请等待完成后再更新`,
      };
    }

    acquireUpdateLock({ targetVersion: status.latestVersion, mode: status.installMode }, lockFile);
    let staged;
    try {
      mkdirSync(updatesDir, { recursive: true });
      let helperCfg = {
        mode: status.installMode,
        tag: status.latestTag,
        targetVersion: status.latestVersion,
        appRoot,
        installApp,
        nodePath: process.execPath,
        gitPath: gitExecutable(),
        lockFile,
        statusFile,
        relaunchApp,
      };

      if (status.installMode === "git") {
        const gitCheck = await verifyGitReady(status.latestTag);
        if (gitCheck.alreadyContained) {
          releaseUpdateLock(lockFile);
          return { ok: false, error: `当前 HEAD 已包含 ${status.latestTag}，无需更新` };
        }
      } else if (status.installMode === "bundle") {
        staged = await prepareBundleStaging(status);
        helperCfg = { ...helperCfg, ...staged };
      } else {
        throw new Error("不支持的更新安装形态");
      }

      const helperPath = join(updatesDir, "apply-helper.mjs");
      const cfgPath = join(updatesDir, "apply-config.json");
      writeFileSync(helperPath, buildDetachedHelperSource(), { encoding: "utf8", mode: 0o700 });
      atomicWriteJson(cfgPath, helperCfg, { mode: 0o600 });
      atomicWriteJson(statusFile, {
        state: "applying",
        step: "launching_helper",
        targetVersion: status.latestVersion,
        message: "正在启动独立更新进程…",
        updatedAtMs: now(),
      });

      const child = spawn(process.execPath, [helperPath, cfgPath], {
        detached: true,
        stdio: "ignore",
        env: buildProxyEnv(env, settingsReader),
      });
      child.unref();

      return { ok: true, targetVersion: status.latestVersion, mode: status.installMode, message: "更新已启动，完成后将自动重启服务" };
    } catch (err) {
      if (staged) for (const path of [staged.stagedApp, staged.stagingRoot]) { try { rmSync(path, { recursive: true, force: true }); } catch {} }
      releaseUpdateLock(lockFile);
      atomicWriteJson(statusFile, { state: "failed", step: "failed", error: String(err?.message || err), updatedAtMs: now() });
      return { ok: false, error: String(err?.message || err) };
    }
  }

  function startBackgroundChecks() {
    if (env.CLEF_UPDATER_DISABLED === "1") return () => {};
    const runCycle = async () => {
      try {
        const s = settingsReader()?.updater || { autoCheck: true, autoInstall: false };
        if (s.autoCheck === false) return;
        const st = await checkForUpdates({ force: false });
        if (st.hasUpdate && st.installMode === "bundle" && s.autoInstall === true && st.canSelfUpdate && !st.busy && !st.updating) {
          await applyUpdate({ relaunchApp: true });
        }
      } catch {}
    };
    const initial = setTimeout(() => { void runCycle(); }, 15_000);
    initial.unref?.();
    const interval = setInterval(() => { void runCycle(); }, UPDATE_POLL_INTERVAL_MS);
    interval.unref?.();
    return () => {
      clearTimeout(initial);
      clearInterval(interval);
    };
  }

  return {
    getStatus,
    checkForUpdates,
    applyUpdate,
    startBackgroundChecks,
  };
}

export const updater = createUpdater();
