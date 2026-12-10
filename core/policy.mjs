/** Shared risk classification and noninteractive exec permission handling. */
import { resolvePermissionMode } from "./permissions.mjs";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve, relative, isAbsolute, join } from "node:path";
import { isClefTool, mcpToolName } from "./session-interactions.mjs";
// Risk signatures: native transports ask the user; exec exposes a retryable denial.
export const CLAUDE_WORKER_DISALLOWED_TOOLS = [
  "Bash(git reset --hard)",
  "Bash(git reset --hard *)",
  "Bash(git push --force)",
  "Bash(git push --force *)",
  "Bash(git push -f)",
  "Bash(git push -f *)",
  "Bash(git clean -f*)",
  "Bash(sudo *)",
  "Bash(mkfs *)",
  "Bash(dd *)",
];

export const CLAUDE_READONLY_ALLOWED_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  "Bash(git status*)",
  "Bash(git diff*)",
  "Bash(git log*)",
  "Bash(git branch*)",
  "Bash(git show*)",
  "Bash(git rev-parse*)",
  "Bash(git ls-files*)",
  "Bash(ls*)",
  "Bash(pwd)",
  "Bash(cat *)",
  "Bash(rg *)",
  "Bash(grep *)",
  "Bash(find *)",
  "Bash(head *)",
  "Bash(tail *)",
  "Bash(wc *)",
  "Bash(diff *)",
  "Bash(tree*)",
  "Bash(stat *)",
  "Bash(file *)",
  "Bash(jq *)",
];

export const bashPatterns = (tools) => tools.filter((tool) => tool.startsWith("Bash(")).map((tool) => tool.slice(5, -1));
export function matchesCommand(pattern, command) {
  const expression = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".");
  return new RegExp(`^${expression}$`).test(command.trim()) || (pattern.endsWith(" *") && command.trim() === pattern.slice(0, -2));
}

/** Inspect control operators and executable substitutions without executing shell text. */
function inspectShell(source, start = 0, end = "", nesting = 0) {
  if (nesting > 64) return { commands: [], redirected: false, invalid: true, next: source.length };
  const commands = [], nested = [];
  let part = "", quote = "", escaped = false, redirected = false, invalid = false, groups = 0;
  const flush = () => { if (part.trim()) commands.push(part.trim()); part = ""; };
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (escaped) { part += char; escaped = false; continue; }
    if (char === "\\" && quote !== "'") { part += char; escaped = true; continue; }
    if (quote === "'") { part += char; if (char === "'") quote = ""; continue; }
    if (char === end && !quote && groups === 0) {
      flush();
      return { commands: [...commands, ...nested], redirected, invalid, next: i + 1 };
    }
    if (char === "`" || (char === "$" && source[i + 1] === "(")) {
      const bodyStart = i + (char === "`" ? 1 : 2);
      const result = inspectShell(source, bodyStart, char === "`" ? "`" : ")", nesting + 1);
      nested.push(...result.commands); redirected ||= result.redirected; invalid ||= result.invalid;
      part += source.slice(i, result.next); i = result.next - 1; continue;
    }
    if (quote) { part += char; if (char === quote) quote = ""; continue; }
    if (char === "'" || char === '"') { quote = char; part += char; continue; }
    if (char === ">" || char === "<") redirected = true;
    if (char === "(") { groups++; flush(); }
    else if (char === ")") { if (groups) groups--; flush(); }
    else if (";&|\n".includes(char)) flush();
    else part += char;
  }
  flush();
  return { commands: [...commands, ...nested], redirected, invalid: invalid || Boolean(end || quote), next: source.length };
}

export function shellCommands(command) { return inspectShell(String(command || "")).commands; }

const injectedEnvironment = new Set(["CI", "DEBIAN_FRONTEND", "GIT_TERMINAL_PROMPT", "GCM_INTERACTIVE", "HOMEBREW_NO_AUTO_UPDATE", "GIT_EDITOR", "EDITOR", "VISUAL", "GIT_SEQUENCE_EDITOR", "GIT_MERGE_AUTOEDIT", "GIT_PAGER", "PAGER", "npm_config_yes", "PIP_NO_INPUT", "YARN_ENABLE_IMMUTABLE_INSTALLS", "TERM", "NO_COLOR", "FORCE_COLOR"]);
const shellWords = (text) => (String(text).match(/(?:[^\s"'\\]+|'[^']*'|"(?:\\.|[^"\\])*"|\\.)+/g) || []).map((word) => word.replace(/(['"])(.*?)\1/g, "$2").replace(/\\([\s"'\\])/g, "$1"));

/** Hide only the known noninteractive prefix; preserve the original for review. */
export function approvalCommandText(command = "") {
  let text = String(command).trim();
  for (;;) {
    const prefix = text.match(/^export\s+([^;\n]+)[;\n]\s*/);
    if (!prefix || !shellWords(prefix[1]).every((word) => injectedEnvironment.has(word.split("=")[0]) && word.includes("="))) break;
    text = text.slice(prefix[0].length);
  }
  const inline = text.match(/^(?:env\s+)?((?:(?:[A-Za-z_][\w]*=(?:'[^']*'|"[^"]*"|[^\s]+))\s+)+)/);
  if (inline && shellWords(inline[1]).every((word) => injectedEnvironment.has(word.split("=")[0]))) text = text.slice(inline[0].length);
  return text;
}

function physicalPath(path) {
  try { return realpathSync(path); }
  catch { const parent = dirname(path); return parent === path ? path : join(physicalPath(parent), relative(parent, path)); }
}
const outsideWorkspace = (path, cwd) => {
  const expanded = String(path).replace(/^~(?=\/|$)/, homedir()).replace(/\$\{?(HOME|PWD)\}?/g, (_, name) => name === "HOME" ? homedir() : cwd);
  const rel = relative(physicalPath(resolve(cwd)), physicalPath(resolve(cwd, expanded)));
  return rel === ".." || rel.startsWith("../") || isAbsolute(rel);
};

/** One classifier for native approvals and exec guards across all providers. */
export function classifyToolOperation(toolName, input = {}, { cwd = process.cwd(), params = {}, method = "" } = {}) {
  const call = params.toolCall || {}, paths = [input.filePath, input.filepath, input.file_path, input.path, input.target_file, input.notebook_path,
    params.grantRoot, ...(call.locations || []).map((item) => item.path), ...(params.permissions?.fileSystem?.write || [])].filter((p) => typeof p === "string");
  for (const entry of params.permissions?.fileSystem?.entries || []) if (entry.access === "write" && entry.path?.path) paths.push(entry.path.path);
  if (typeof input.patch === "string") for (const m of input.patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) paths.push(m[1]);
  const riskLevel = String(params.riskLevel || params.risk || call.riskLevel || call._meta?.riskLevel || input.riskLevel || "").toLowerCase();
  let risk = ["high", "critical", "dangerous"].includes(riskLevel) ? "执行端标记为高风险" : "";
  let network = /webfetch|websearch|fetch|browse|network/i.test(toolName) || call.kind === "fetch" || params.permissions?.network?.enabled === true || Boolean(params.networkApprovalContext);
  const editing = /edit|write|patch|notebook|delete|move/i.test(toolName) || /fileChange|permissions\/requestApproval/.test(method);
  let external = editing && paths.some((p) => outsideWorkspace(p, cwd));
  const sensitive = (path) => {
    const absolute = physicalPath(resolve(cwd, String(path).replace(/^~(?=\/|$)/, homedir()).replace(/\$\{?HOME\}?/g, homedir())));
    return /^(?:\/(?:private\/)?etc|\/System|\/usr)(?:\/|$)/.test(absolute) || /(?:^|\/)(?:\.ssh|\.aws|\.config\/gh|Library\/Keychains)(?:\/|$)/.test(absolute) || /(?:^|\/)(?:\.bashrc|\.bash_profile|\.zshrc|\.zprofile|\.profile)$/.test(absolute);
  };
  if (editing && paths.some(sensitive)) risk ||= "写入凭据或系统位置";
  let commandCwd = resolve(cwd, input.workdir || input.cwd || params.cwd || ".");
  const commandSources = [input.command, ...(input.commandActions || params.commandActions || []).map((a) => a.command)].filter(Boolean).map(approvalCommandText);
  const commands = commandSources.flatMap(shellCommands);
  if (commandSources.some((s) => /\b(?:curl|wget)\b[\s\S]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python[0-9.]*)\b/.test(s))) risk ||= "下载后立即执行";
  for (const part of commands) {
    const words = shellWords(part), program = words.find((w) => !/^[A-Za-z_]\w*=/.test(w)) || "", name = program.split("/").at(-1), args = words.slice(words.indexOf(program) + 1);
    const target = (p) => resolve(commandCwd, String(p).replace(/^~(?=\/|$)/, homedir()).replace(/\$\{?(HOME|PWD)\}?/g, (_, k) => k === "HOME" ? homedir() : commandCwd));
    if (name === "cd") commandCwd = target(args[0] || homedir());
    if (name === "git" && args.includes("-C")) commandCwd = target(args[args.indexOf("-C") + 1] || ".");
    if (bashPatterns(CLAUDE_WORKER_DISALLOWED_TOOLS).some((pattern) => matchesCommand(pattern, [name,...args].join(" ")))) risk ||= "破坏性命令";
    if (name === "git" && args.includes("reset") && args.includes("--hard")) risk ||= "重置并丢弃工作区改动";
    if (name === "git" && args.includes("push") && args.some((a) => a === "-f" || a.startsWith("--force"))) risk ||= "强制推送";
    if (name === "git" && args.includes("clean") && args.some((a) => /^-[^-]*f/.test(a))) risk ||= "强制清理文件";
    if (["sudo", "dd", "mkfs", "killall"].includes(name) || name.startsWith("mkfs.") || name === "diskutil" && args.some((a) => /^erase/i.test(a))) risk ||= "系统或进程风险操作";
    if (name === "chmod" && args.some((a) => /^-[^-]*R/.test(a)) && args.includes("777") || name === "chown" && args.some((a) => /^-[^-]*R/.test(a))) risk ||= "递归修改权限或所有者";
    if (/^(?:curl|wget|ssh|scp|sftp|rsync|nc|ncat|telnet|ftp)$/.test(name) || name === "git" && args.some((a) => /^(?:fetch|pull|push|clone)$/.test(a)) || /\b(?:npm|pnpm|yarn|bun|pip3?|uv|cargo|go)\s+(?:install|add|update|fetch|get|ci|sync)\b/.test(part)) network = true;
    const operands = args.filter((a) => a && !a.startsWith("-"));
    const writes = /^(?:cp|mv|mkdir|touch|rm|rmdir|chmod|chown|tee|truncate|ln)$/.test(name) || name === "sed" && args.some((a) => a.startsWith("-i"));
    const targets = writes ? /^(?:cp|ln)$/.test(name) ? operands.slice(-1) : operands : [];
    for (const redirect of part.matchAll(/(?:^|[^>])>{1,2}\s*("[^"]*"|'[^']*'|[^\s;&|]+)/g)) if (!redirect[1].startsWith("&")) targets.push(shellWords(redirect[1])[0]);
    for (const path of targets) {
      if (["/dev/null", "/dev/stdout", "/dev/stderr"].includes(path)) continue;
      const absolute = target(path);
      if (outsideWorkspace(absolute, cwd)) external = true;
      if (sensitive(absolute)) risk ||= "写入凭据或系统位置";
      if (name === "rm" && args.some((a) => /^-[^-]*[rR]/.test(a) || a === "--recursive") && (outsideWorkspace(absolute, cwd) || physicalPath(absolute) === physicalPath(homedir()))) risk ||= "递归删除工作目录外或主目录";
    }
  }
  // An opaque escalation cannot be classified as a harmless workspace action.
  if (/commandExecution|permissions\/requestApproval/.test(method) && !commandSources.length && !paths.length && !network) risk ||= "执行端请求提升权限";
  const readonlySources = (params.commandActions || input.commandActions || []).length ? (params.commandActions || input.commandActions).map(a => a.command) : commandSources;
  const readonlyShell = readonlySources.length > 0 && readonlySources.every(source => { const inspected = inspectShell(String(source || ""));
    return !inspected.invalid && !inspected.redirected && inspected.commands.every(command => !/\bfind\b[\s\S]*\s-delete(?:\s|$)/.test(command) && bashPatterns(CLAUDE_READONLY_ALLOWED_TOOLS).some(pattern => matchesCommand(pattern, command))); });
  return { risk, network, external, editing, reading: /^(?:read|glob|grep|find|ls|list|search)$/i.test(toolName) || Boolean(readonlyShell) };
}
export function evaluateApproval(permissionMode, toolName, input = {}, context = {}) {
  const mode = context.readOnly ? "ask" : resolvePermissionMode({ permissionMode });
  if (mode === "full-access" || isClefTool(mcpToolName(toolName) || toolName)) return { allowed: true, reason: "会话权限" };
  const op = classifyToolOperation(toolName, input, context);
  if (op.risk) return { allowed: false, risk: true, reason: `风险操作：${op.risk}` };
  if (context.readOnly && !op.reading) return { allowed: false, reason: "只读任务：此操作需要批准" };
  if (mode === "auto-review") return { allowed: true, reason: "帮我批准：未检测到风险" };
  if (op.network) return { allowed: false, reason: "联网" };
  if (op.external) return { allowed: false, reason: "外部文件" };
  if (/^mcp__/.test(toolName)) return { allowed: false, reason: "外部工具：请求批准" };
  return { allowed: true, reason: "工作目录内操作" };
}
export function evaluateToolCall(mode, tool, input = {}, context = {}) {
  const result = evaluateApproval(mode, tool, input, context);
  return result.allowed ? result : { ...result, reason: `[CLEF_DENIED] ${result.reason}；exec 无法交互批准，可在 Clef 中以完全访问重试本轮` };
}
