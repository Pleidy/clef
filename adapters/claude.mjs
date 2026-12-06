/**
 * Claude Code CLI adapter (`claude -p --output-format stream-json --verbose`).
 *
 * Stage 0 verified:
 *  - `--strict-mcp-config --mcp-config <empty-mcp.json>` yields `mcp_servers: []`
 *  - `-n <title>` natively sets the Claude session title
 *  - `--permission-mode plan` for read-only; `--permission-mode acceptEdits` +
 *    `--disallowed-tools` destructive blocklist for writable (captures denials in `result.permission_denials`)
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { EMPTY_MCP_FILE, ensureDirs, ensureMasterMcpFile, truncateText } from "../core/store.mjs";
import { resolvePermissionMode } from "../core/permissions.mjs";
import { quoteShell } from "../core/shell.mjs";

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

export const CLAUDE_OAUTH_SETTINGS = JSON.stringify({
  apiKeyHelper: "",
  env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com", ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_API_KEY: "" },
});

export function resolveClaudeBin() {
  const candidates = [
    join(homedir(), ".local", "bin", "claude"),
    "/usr/local/bin/claude",
    "/opt/homebrew/bin/claude",
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return "claude";
}

export function buildCommand({
  mode = "new",
  nativeSessionId = "",
  prompt,
  cwd,
  title = "",
  readOnly = undefined,
  permissionMode,
  authMode = "native_env",
  customProvider,
  proxyEnv = {},
  model = "",
  effort = "",
  role = "worker",
}) {
  ensureDirs();
  const bin = resolveClaudeBin();
  const permission = resolvePermissionMode({ permissionMode, readOnly });
  const isMaster = role === "master" && permission !== "read-only";
  const mcpConfigPath = isMaster ? ensureMasterMcpFile() : EMPTY_MCP_FILE;
  const args = [
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--strict-mcp-config",
    "--mcp-config",
    mcpConfigPath,
  ];

  if (mode === "resume" && nativeSessionId) {
    args.push("--resume", nativeSessionId);
  } else if (title) {
    args.push("-n", title);
  }

  const cliMode = { "read-only": "plan", "accept-edits": "acceptEdits", auto: "auto", turbo: "bypassPermissions" }[permission];
  args.push("--permission-mode", cliMode);
  if (permission === "accept-edits") {
    const allowed = [...CLAUDE_WORKER_ALLOWED_TOOLS, ...(isMaster ? ["mcp__clef__*"] : [])];
    args.push("--allowed-tools", allowed.join(","));
  } else if (permission === "auto" && isMaster) args.push("--allowed-tools", "mcp__clef__*");
  if (["accept-edits", "auto"].includes(permission)) args.push("--disallowed-tools", CLAUDE_WORKER_DISALLOWED_TOOLS.join(","));
  if (customProvider) {
    // Keep credentials in childEnv. A fixed helper reads the key from that environment;
    // high-priority empty values override stale user-level API credentials.
    args.push("--settings", JSON.stringify({
      env: { ANTHROPIC_BASE_URL: customProvider.baseUrl, ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_API_KEY: "", ...proxyEnv },
      apiKeyHelper: "/usr/bin/printenv AGENT_BRIDGE_CUSTOM_API_KEY",
    }));
  } else if (authMode === "oauth") {
    const oauthBase = JSON.parse(CLAUDE_OAUTH_SETTINGS);
    args.push("--settings", JSON.stringify({ ...oauthBase, env: { ...oauthBase.env, ...proxyEnv } }));
  }
  else if (Object.keys(proxyEnv).length) args.push("--settings", JSON.stringify({ env: proxyEnv }));

  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);

  return {
    bin,
    args,
    cwd: cwd || process.cwd(),
    stdinText: null, // prompt passed via -p; close stdin immediately
    model: model || null,
    effort: effort || null,
    sandbox: cliMode,
  };
}

/** Parse one NDJSON line from `claude -p --output-format stream-json --verbose`. */
export function parseStreamLine(raw, ctx) {
  const out = [];
  if (!raw || typeof raw !== "object") return out;

  if (raw.session_id && !ctx.nativeSessionId) {
    ctx.nativeSessionId = raw.session_id;
  }

  if (raw.type === "system" && raw.subtype === "init") {
    if (raw.model) ctx.model = raw.model;
    return out;
  }

  if (raw.type === "assistant" && Array.isArray(raw.message?.content)) {
    for (const block of raw.message.content) {
      if (block.type === "thinking" && block.thinking) {
        out.push({ type: "thinking", text: block.thinking, status: "completed" });
      } else if (block.type === "text" && block.text) {
        const txt = block.text.trim();
        if (txt) {
          ctx.lastMessage = txt;
          out.push({ type: "message", text: txt, phase: "commentary" });
        }
      } else if (block.type === "tool_use") {
        const name = block.name || "tool";
        const input = block.input || {};
        let kind = "toolCall";
        let label = `调用工具: ${name}`;
        let detail = "";
        if (name === "Bash") {
          kind = "commandExecution";
          const cmd = String(input.command || "");
          label = `执行命令: ${truncateText(cmd, 110)}`;
          detail = cmd;
        } else if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name)) {
          kind = "fileChange";
          const fp = String(input.file_path || input.path || "");
          label = `修改文件${fp ? `: ${basename(fp)}` : ""}`;
          detail = fp;
        } else if (name === "WebSearch" || name === "WebFetch") {
          kind = "webSearch";
          label = `检索: ${truncateText(input.query || input.url || "", 100)}`;
          detail = String(input.query || input.url || "");
        } else {
          detail = truncateText(JSON.stringify(input), 500);
        }
        ctx.toolMap = ctx.toolMap || new Map();
        ctx.toolMap.set(block.id, { kind, label, detail });
        out.push({ type: "action", id: block.id, kind, label, detail, status: "running" });
      }
    }
    return out;
  }

  if (raw.type === "user" && Array.isArray(raw.message?.content)) {
    for (const block of raw.message.content) {
      if (block.type === "tool_result" && block.tool_use_id) {
        const prev = ctx.toolMap?.get(block.tool_use_id);
        const content =
          typeof block.content === "string"
            ? block.content
            : Array.isArray(block.content)
              ? block.content.map((c) => c.text || "").join("\n")
              : "";
        const isDenied = Boolean(block.is_error && /permission.*denied|has been denied/i.test(content));
        out.push({
          type: "action",
          id: block.tool_use_id,
          kind: isDenied ? "deniedAction" : prev?.kind || "toolCall",
          label: isDenied ? `被拒绝的操作: ${prev?.detail || prev?.label || "tool"}` : prev?.label || "工具完成",
          detail: prev?.detail || "",
          output: truncateText(content, 1500),
          denied: isDenied,
          status: isDenied ? "denied" : block.is_error ? "error" : "completed",
        });
      }
    }
    return out;
  }

  if (raw.type === "result") {
    ctx.turnCompleted = true;
    ctx.isError = Boolean(raw.is_error || raw.subtype !== "success");
    if (typeof raw.result === "string" && raw.result.trim()) {
      ctx.finalMessage = raw.result.trim();
    }
    if (Array.isArray(raw.permission_denials) && raw.permission_denials.length) {
      ctx.deniedActions = raw.permission_denials;
    }
    ctx.usage = raw.usage || null;
    if (ctx.isError && raw.result) {
      ctx.errorMessage = String(raw.result);
    }
    return out;
  }

  return out;
}

export function takeoverCommand(nativeSessionId, cwd) {
  if (!nativeSessionId) return "";
  const cmd = `claude --resume ${quoteShell(nativeSessionId)}`;
  return cwd ? `cd ${quoteShell(cwd)} && ${cmd}` : cmd;
}
