/** Existing Claude command policy, shared unchanged with future adapters. */
// Physically block irreversible destructive commands in worker mode.
export const CLAUDE_WORKER_DISALLOWED_TOOLS = [
  "Bash(rm *)",
  "Bash(rmdir *)",
  "Bash(git reset --hard *)",
  "Bash(git push --force *)",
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

/** Split shell control operators outside quotes; the policy tables stay unchanged. */
export function shellCommands(command) {
  const commands = []; let part = "", quote = "", escaped = false;
  for (const char of String(command || "")) {
    if (escaped) { part += char; escaped = false; continue; }
    if (char === "\\" && quote !== "'") { part += char; escaped = true; continue; }
    if (quote) { part += char; if (char === quote) quote = ""; continue; }
    if (char === "'" || char === '"') { quote = char; part += char; continue; }
    if (";&|\n".includes(char)) { if (part.trim()) commands.push(part.trim()); part = ""; }
    else part += char;
  }
  if (part.trim()) commands.push(part.trim());
  return commands;
}

export function evaluateToolCall(permissionMode, toolName, input = {}) {
  if (permissionMode === "turbo") return { allowed: true };
  const name = ({ read: "Read", glob: "Glob", find: "Glob", grep: "Grep", ls: "Read", edit: "Edit", write: "Write", bash: "Bash", shell: "Bash" })[toolName] || toolName;
  const table = permissionMode === "read-only" ? CLAUDE_READONLY_ALLOWED_TOOLS : CLAUDE_WORKER_ALLOWED_TOOLS;
  if (name === "Bash") {
    const commands = shellCommands(input.command);
    const denied = bashPatterns(CLAUDE_WORKER_DISALLOWED_TOOLS);
    const allowed = bashPatterns(table);
    if (commands.some((command) => denied.some((pattern) => matchesCommand(pattern, command)))) return { allowed: false, reason: "[CLEF_DENIED] 命中现有破坏性命令黑名单" };
    if (permissionMode !== "auto" && commands.some((command) => !allowed.some((pattern) => matchesCommand(pattern, command)))) return { allowed: false, reason: "[CLEF_DENIED] 当前权限档位不允许此命令" };
  } else if (permissionMode !== "auto" && !table.includes(name) && !(permissionMode !== "read-only" && /^mcp__clef__/.test(toolName))) {
    return { allowed: false, reason: "[CLEF_DENIED] 当前权限档位不允许此工具" };
  }
  return { allowed: true };
}

