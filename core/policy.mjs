/** Irreversible command policy shared by CLI adapters. */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve, relative, isAbsolute, join } from "node:path";
// Guard against common irreversible commands; this is not a security boundary.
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

export const CLAUDE_WORKER_ALLOWED_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  "Edit",
  "Write",
  "NotebookEdit",
  "Bash(git status *)",
  "Bash(git diff *)",
  "Bash(git log *)",
  "Bash(git branch *)",
  "Bash(git show *)",
  "Bash(git add *)",
  "Bash(git commit *)",
  "Bash(npm *)",
  "Bash(npx *)",
  "Bash(pnpm *)",
  "Bash(yarn *)",
  "Bash(bun *)",
  "Bash(node *)",
  "Bash(go *)",
  "Bash(python3 *)",
  "Bash(pytest *)",
  "Bash(make *)",
  "Bash(cargo *)",
  "Bash(ls *)",
  "Bash(cat *)",
  "Bash(rg *)",
  "Bash(grep *)",
  "Bash(find *)",
  "Bash(mkdir *)",
  "Bash(cp *)",
  "Bash(mv *)",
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

/** ACP/pi ask about ordinary tools too; auto means workspace access, not ask-all. */
export function evaluateWorkspaceApproval(permissionMode, toolName, input = {}, { cwd, transport, params = {} } = {}) {
  if (permissionMode !== "auto" || !["acp", "rpc"].includes(transport)) return { allowed: false };
  const call = params.toolCall || {}, risk = String(params.riskLevel || params.risk || call.riskLevel || call._meta?.riskLevel || input.riskLevel || "").toLowerCase();
  if (["high", "dangerous", "critical"].includes(risk) || params.requiresElevation || params.sandboxPermissions === "require_escalated" || params.permissions?.network || call.kind === "fetch") return { allowed: false };
  if (/read|glob|grep|search|list/i.test(toolName)) return { allowed: true, reason: "自动：读取操作" };
  const paths = [input.filePath, input.file_path, input.path, input.target_file, input.notebook_path, ...(call.locations || []).map((item) => item.path)].filter((path) => typeof path === "string");
  if (typeof input.patch === "string") for (const match of input.patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) paths.push(match[1]);
  if (paths.some((path) => outsideWorkspace(path, cwd))) return { allowed: false };
  if (/edit|write|patch|notebook/i.test(toolName)) return { allowed: true, reason: "自动：工作目录内编辑" };
  if (!/^(?:bash|shell|execute)$/i.test(toolName)) return { allowed: false };
  let commandCwd = resolve(cwd, input.workdir || input.cwd || params.cwd || ".");
  if (outsideWorkspace(commandCwd, cwd)) return { allowed: false };
  const outsideCommand = (path) => outsideWorkspace(resolve(commandCwd, path.replace(/^~(?=\/|$)/, homedir()).replace(/\$\{?(HOME|PWD)\}?/g, (_, name) => name === "HOME" ? homedir() : commandCwd)), cwd);
  const command = approvalCommandText(input.command || ""), commands = shellCommands(command);
  for (const part of commands) {
    const words = shellWords(part), program = words.find((word) => !/^[A-Za-z_]\w*=/.test(word)) || "";
    const name = program.split("/").at(-1), args = words.slice(words.indexOf(program) + 1);
    if (/^(?:curl|wget|ssh|scp|sftp|rsync|nc|ncat|telnet|ftp)$/.test(name) || /\bgit\s+(?:(?:-[^\s]+)\s+)*(?:fetch|pull|push|clone)\b/.test(part) || /\b(?:npm|pnpm|yarn|bun|pip3?|uv|cargo|go)\s+(?:install|add|update|fetch|get|ci|sync)\b/.test(part)) return { allowed: false };
    if (name === "cd") { commandCwd = resolve(commandCwd, args[0] || homedir()); if (outsideWorkspace(commandCwd, cwd)) return { allowed: false }; }
    for (const redirect of part.matchAll(/(?:^|[^>])>{1,2}\s*("[^"]*"|'[^']*'|[^\s;&|]+)/g)) if (!redirect[1].startsWith("&") && !["/dev/null", "/dev/stdout", "/dev/stderr"].includes(shellWords(redirect[1])[0]) && outsideCommand(shellWords(redirect[1])[0])) return { allowed: false };
    const writes = /^(?:cp|mv|mkdir|touch|rm|rmdir|chmod|chown|tee|truncate|ln)$/.test(name) || name === "sed" && args.some((arg) => arg === "-i" || arg.startsWith("-i"));
    const operands = args.filter((arg) => arg && !arg.startsWith("-"));
    if (writes && (/^(?:cp|ln)$/.test(name) ? operands.slice(-1) : operands).some(outsideCommand)) return { allowed: false };
    const gitAt = name === "git" ? args.indexOf("-C") : -1;
    if (gitAt >= 0 && args[gitAt + 1] && outsideWorkspace(args[gitAt + 1], cwd)) return { allowed: false };
  }
  return { allowed: true, reason: "自动：工作目录内命令" };
}

/** Interactive transports ask the user outside the shared irreversible denylist. */
export function evaluateHardDeny(toolName, input = {}) {
  if (!/^(?:Bash|bash|shell)$/.test(toolName)) return { allowed: true };
  const denied = bashPatterns(CLAUDE_WORKER_DISALLOWED_TOOLS);
  const commands = [input.command, ...(input.commandActions || []).map((action) => action.command)].flatMap((command) => shellCommands(approvalCommandText(command)));
  if (commands.some((command) => denied.some((pattern) => matchesCommand(pattern, command)))) {
    return { allowed: false, reason: "[CLEF_DENIED] 命中现有破坏性命令黑名单" };
  }
  return { allowed: true };
}

export function evaluateToolCall(permissionMode, toolName, input = {}) {
  if (permissionMode === "turbo") return { allowed: true };
  const name = ({ read: "Read", glob: "Glob", find: "Glob", grep: "Grep", ls: "Read", edit: "Edit", write: "Write", bash: "Bash", shell: "Bash" })[toolName] || toolName;
  const table = permissionMode === "read-only" ? CLAUDE_READONLY_ALLOWED_TOOLS : CLAUDE_WORKER_ALLOWED_TOOLS;
  if (name === "Bash") {
    const inspection = inspectShell(String(input.command || "")), commands = inspection.commands;
    if (inspection.invalid) return { allowed: false, reason: "[CLEF_DENIED] 无法完整解析 shell 命令" };
    if (permissionMode === "read-only" && (inspection.redirected || commands.some((command) => /^(?:\S*\/)?find\s[\s\S]*?(?:^|\s)-delete(?:\s|$)/.test(command)))) {
      return { allowed: false, reason: "[CLEF_DENIED] 只读模式不允许重定向或 find -delete" };
    }
    const denied = bashPatterns(CLAUDE_WORKER_DISALLOWED_TOOLS);
    const allowed = bashPatterns(table);
    if (commands.some((command) => denied.some((pattern) => matchesCommand(pattern, command)))) return { allowed: false, reason: "[CLEF_DENIED] 命中现有破坏性命令黑名单" };
    if (permissionMode !== "auto" && commands.some((command) => !allowed.some((pattern) => matchesCommand(pattern, command)))) return { allowed: false, reason: "[CLEF_DENIED] 当前权限档位不允许此命令" };
  } else if (permissionMode !== "auto" && !table.includes(name) && !(permissionMode !== "read-only" && /^mcp__clef__/.test(toolName))) {
    return { allowed: false, reason: "[CLEF_DENIED] 当前权限档位不允许此工具" };
  }
  return { allowed: true };
}

