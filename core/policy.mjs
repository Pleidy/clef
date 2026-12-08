/** Irreversible command policy shared by CLI adapters. */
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

