/** Official install information and lightweight, cached by cli-auth, executable checks. */
import { closeSync, existsSync, openSync, readSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { PROBE_TIMEOUT_MS, probeTimedOut } from "./shell.mjs";

export const CLI_INSTALL = {
  codex: {
    docsUrl: "https://github.com/openai/codex#quickstart", testedVersion: "0.173.0",
    requirements: ["原生安装无需 Node；npm 安装要求 Node ≥16。官方最低 CLI 版本未确认。"],
    commands: [{ label: "npm（Node ≥16）", command: "npm install -g @openai/codex" }, { label: "Homebrew", command: "brew install --cask codex" }, { label: "官方脚本", command: "curl -fsSL https://chatgpt.com/codex/install.sh | sh" }],
    authCommand: "codex login", authText: "在终端运行 codex login，完成 ChatGPT 登录；也可在 Clef 选择已配置 API Key 的服务商。",
    search: "可执行文件路径 → CLEF_*_BIN → 登录 shell / 当前 PATH → ~/.local/bin、~/.opencode/bin、~/.antigravity/bin、Homebrew。",
  },
  claude: {
    docsUrl: "https://code.claude.com/docs/en/setup", testedVersion: "未确认",
    requirements: ["macOS ≥13、4 GB RAM、x64/ARM64、网络连接。", "推荐原生安装，无需 Node；当前 npm 包安装要求 Node ≥22，安装后的原生二进制不依赖 Node。官方最低 CLI 版本未确认。"],
    commands: [{ label: "官方原生安装", command: "curl -fsSL https://claude.ai/install.sh | bash" }, { label: "Homebrew", command: "brew install --cask claude-code" }, { label: "npm（Node ≥22）", command: "npm install -g @anthropic-ai/claude-code@latest" }],
    authCommand: "claude auth login", authText: "使用 Claude 账号授权，或使用本机 API Key/中转配置、Clef API Key 服务商。",
    search: "可执行文件路径 → CLEF_*_BIN → 登录 shell / 当前 PATH → ~/.local/bin、~/.opencode/bin、~/.antigravity/bin、Homebrew。",
  },
  antigravity: {
    docsUrl: "https://antigravity.google/docs/cli/getting-started", testedVersion: "1.5.25", minVersion: "1.1.1",
    requirements: ["Clef 已有兼容要求：agy ≥1.1.1；该值不是官方系统最低版本。官方最低系统/CLI 版本未确认。"],
    commands: [{ label: "官方脚本", command: "curl -fsSL https://antigravity.google/cli/install.sh | bash" }],
    authCommand: "agy", authText: "运行 agy，按终端提示使用 Google 账号在浏览器登录。",
    search: "可执行文件路径 → CLEF_*_BIN → 登录 shell / 当前 PATH → ~/.local/bin、~/.opencode/bin、~/.antigravity/bin、Homebrew。",
  },
  opencode: {
    docsUrl: "https://opencode.ai/v1/docs/", testedVersion: "1.2.9",
    requirements: ["下列命令安装 V1 系列，Clef 已实测 1.2.9；官方最低 CLI/Node 版本未确认。V2 仅做配置格式验证，未做真实模型实测。"],
    commands: [{ label: "官方 V1 脚本", command: "curl -fsSL https://opencode.ai/install | bash" }, { label: "npm（V1）", command: "npm install -g opencode-ai" }, { label: "Homebrew（V1 tap）", command: "brew install anomalyco/tap/opencode" }],
    authCommand: "opencode auth login", authText: "运行 opencode auth login 配置服务商，或选择 Clef API Key 服务商。",
    search: "可执行文件路径 → CLEF_*_BIN → 登录 shell / 当前 PATH → ~/.local/bin、~/.opencode/bin、~/.antigravity/bin、Homebrew。",
  },
  pi: {
    docsUrl: "https://github.com/earendil-works/pi/tree/main/packages/coding-agent", testedVersion: "1.8.0", nodeMinVersion: "22.19.0",
    requirements: ["Node ≥22.19；官方脚本可按需安装 Node。官方最低 CLI 版本未确认。"],
    commands: [{ label: "官方脚本", command: "curl -fsSL https://pi.dev/install.sh | sh" }, { label: "npm（Node ≥22.19）", command: "npm install -g --ignore-scripts @earendil-works/pi-coding-agent" }],
    authCommand: "pi", authText: "进入 pi 后使用 /login 选择服务商，或配置相应 API Key 环境变量、Clef API Key 服务商。",
    search: "可执行文件路径 → CLEF_*_BIN → 登录 shell / 当前 PATH → ~/.local/bin、~/.opencode/bin、~/.antigravity/bin、Homebrew。",
  },
  dsh: {
    docsUrl: "https://github.com/deepseek-ai/deepseek-harness", testedVersion: "0.2.2-rc.5", nodeMinVersion: "24.9.0",
    requirements: ["Node ≥24.9（官方 npm 包 engines）；开发者预览，已测试 0.2.2-rc.5，官方最低 CLI 版本未确认。"],
    commands: [{ label: "npm（Node ≥24.9）", command: "npm install -g @deepseek-ai/dsh" }],
    authCommand: "export DEEPSEEK_API_KEY='<你的 API Key>'", authText: "headless 需要 DEEPSEEK_API_KEY 或 Clef API Key 服务商；TUI 账号登录不能代替 headless 凭据。新设环境变量后需从该环境重启 Clef。",
    search: "可执行文件路径 → CLEF_*_BIN → 登录 shell / 当前 PATH → ~/.local/bin、~/.opencode/bin、~/.antigravity/bin、Homebrew。",
  },
};


// Stable IDs are the only command inputs accepted by the installation API.
const npmPackages = { codex: "@openai/codex", claude: "@anthropic-ai/claude-code", opencode: "opencode-ai", pi: "@earendil-works/pi-coding-agent", dsh: "@deepseek-ai/dsh" };
const npmMinimums = { codex: "16.0.0", claude: "22.0.0" };
const brewUpdates = { codex: "brew upgrade --cask codex", claude: "brew upgrade --cask claude-code", opencode: "brew upgrade anomalyco/tap/opencode" };
for (const [id, install] of Object.entries(CLI_INSTALL)) {
  for (const entry of install.commands) {
    entry.id = entry.command.startsWith("npm ") ? "npm" : entry.command.startsWith("brew ") ? "homebrew" : "script";
    entry.source = entry.id;
    entry.network = true;
    entry.scriptRisk = entry.id === "script";
    entry.nodeMinVersion = install.nodeMinVersion || (entry.id === "npm" ? npmMinimums[id] || "" : "");
    if (entry.id === "npm") {
      entry.npmPackage = npmPackages[id];
      entry.updateCommand = `npm install -g ${id === "pi" ? "--ignore-scripts " : ""}${entry.npmPackage}@latest`;
    } else {
      entry.updateCommand = entry.id === "homebrew" ? brewUpdates[id] : entry.command;
      entry.manualUpdateCommand = entry.updateCommand;
      if (entry.id === "homebrew") {
        entry.brewPackage = entry.command.split(/\s+/).at(-1);
        entry.brewCask = entry.command.includes("--cask");
      }
    }
  }
}

function installationSource(bin, env) {
  const path = bin.includes("/") ? bin : (env.PATH || "").split(":").map((dir) => join(dir, bin)).find(existsSync);
  if (!path) return "";
  let resolved = path;
  try { resolved = realpathSync(path); } catch {}
  if (/\/(?:Cellar|Caskroom)\//.test(resolved)) return "homebrew";
  if (/\/node_modules\//.test(resolved)) return "npm";
  if (/\/(?:\.local|\.opencode|\.antigravity)\//.test(resolved)) return "script";
  return "";
}

export const INSTALL_ACTIVATION = "安装完成或点击「重新检测」时会刷新登录 shell 环境，无需重启。可在执行端详情填写「可执行文件路径」，优先于 CLEF_*_BIN 和 PATH（Antigravity 使用 CLEF_AGY_BIN）。";

const versionOf = (text) => String(text || "").match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0] || null;
export const older = (version, minimum) => {
  const actual = version.split(/[.-]/).slice(0, 3).map(Number), expected = minimum.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (actual[i] !== expected[i]) return actual[i] < expected[i];
  return false;
};

function nodeForExecutable(bin, env) {
  const path = bin.includes("/") ? bin : (env.PATH || "").split(":").map((directory) => join(directory, bin)).find(existsSync);
  if (!path) return null;
  let fd;
  try {
    fd = openSync(path, "r"); const buffer = Buffer.alloc(256);
    const head = buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0)).toString().split("\n")[0];
    if (/^#!\s*\/usr\/bin\/env\s+(?:-S\s+)?node(?:\s|$)/.test(head)) return "node";
    return head.match(/^#!\s*(\/\S*\/node)(?:\s|$)/)?.[1] || null;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

export async function probeInstallation(descriptor, { run, env, home }) {
  const install = descriptor.install;
  if (!install || !descriptor.resolveBin) return {};
  const bin = descriptor.resolveBin({ env, home });
  const base = { provider: descriptor.id, bin, installed: true, loggedIn: false, version: null, installSource: installationSource(bin, env), requirements: [], canAuthorize: false };
  let nodeVersion = null;
  if (install.nodeMinVersion) {
    const node = nodeForExecutable(bin, env);
    if (node) {
      try { nodeVersion = versionOf((await run(node, ["-p", "process.versions.node"], { env, encoding: "utf8", timeout: PROBE_TIMEOUT_MS })).stdout); }
      catch (error) { if (probeTimedOut(error)) return { ...base, status: "warn", summary: "检测超时，可重试", detail: "请点击「重新检测」。" }; }
    }
    if (nodeVersion && older(nodeVersion, install.nodeMinVersion)) return { ...base, status: "version-unmet", nodeVersion,
      requirements: [{ label: `Node ≥${install.nodeMinVersion}（检测到 ${nodeVersion}）`, ok: false }],
      summary: `Node ${nodeVersion} 不满足 ${descriptor.label} 要求 ≥${install.nodeMinVersion}`, detail: "升级此 CLI 使用的 Node 后点击「重新检测」。" };
  }
  try {
    const result = await run(bin, ["--version"], { env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" }, encoding: "utf8", timeout: PROBE_TIMEOUT_MS, maxBuffer: 16 * 1024 });
    const version = versionOf(`${result.stdout || ""}\n${result.stderr || ""}`);
    const unmet = version && install.minVersion && older(version, install.minVersion);
    return { ...base, version, nodeVersion,
      requirements: [{ label: `${descriptor.binName} 可执行文件`, ok: true },
        { label: install.minVersion ? `CLI ≥${install.minVersion}（检测到 ${version || "未确认"}）` : `CLI ${version || "版本未确认"}；已测试 ${install.testedVersion}`, ok: unmet ? false : version ? true : null },
        ...(install.nodeMinVersion ? [{ label: `Node ≥${install.nodeMinVersion}（${nodeVersion ? `检测到 ${nodeVersion}` : "包装器/独立安装的运行时未确认"}）`, ok: nodeVersion ? true : null }] : [])],
      ...(unmet ? { status: "version-unmet", summary: `${descriptor.label} ${version} 低于要求 ${install.minVersion}`, detail: "请升级后点击「重新检测」。" } : {}) };
  } catch (error) {
    const missingNode = error.code === 127 || /env:\s*node:\s*No such file or directory/i.test(String(error.stderr || error.message || ""));
    const missing = missingNode || ["ENOENT", "EACCES", "ENOEXEC"].includes(error.code);
    return { ...base, nodeVersion, installed: !missing, status: missing ? "missing" : "warn",
      requirements: [{ label: `${descriptor.binName} 可执行文件`, ok: missing ? false : null }],
      summary: probeTimedOut(error) ? "检测超时，可重试" : missingNode ? `${descriptor.label} 运行时缺少 node` : missing ? `未找到可运行的 ${descriptor.label} CLI` : `${descriptor.label} 版本暂未确认`,
      detail: missingNode ? "请安装 Node 并点击「重新检测」。" : missing ? `请安装 ${descriptor.binName}，或在详情填写「可执行文件路径」后重新检测。` : "版本探测失败，请重新检测；未将未知状态判为未登录。" };
  }
}

/** Only a CLI that cannot run blocks a start; an unconfirmed login is left to the CLI itself. */
export function unavailableReason(auth) {
  return ["missing", "version-unmet"].includes(auth?.status) ? auth.summary : "";
}

export function installationHelp(descriptor, auth) {
  const install = descriptor.install;
  if (!install) return auth.summary || "执行端不可用";
  return [auth.summary, auth.detail, ...install.requirements, ...install.commands.map((entry) => `${entry.label}: ${entry.command}`),
    `认证: ${install.authCommand}；${install.authText}`, `文档: ${install.docsUrl}`, `生效: ${install.search} ${INSTALL_ACTIVATION}`].filter(Boolean).join("\n");
}
