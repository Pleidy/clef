/**
 * Antigravity CLI (`agy`) adapter.
 *
 * Stage 0 verified (agy v1.5.25):
 *  - Must close stdin immediately (`stdinText: null`, `stdio: ['ignore', 'pipe', 'pipe']`)
 *  - Success is determined by `result` event (`status === 'SUCCESS'`), NOT exit code 0
 *  - `--mode auto` is unavailable on this account; writable mode uses
 *    `--mode accept-edits --sandbox --settings <permissions.allow>` which physically
 *    auto-denies destructive commands (e.g. rm -rf) and reports `result.denied_actions`
 *  - Working directory set via spawn cwd + `--add-dir <cwd>`
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { truncateText } from "../core/store.mjs";
import { resolvePermissionMode } from "../core/permissions.mjs";
import { quoteShell } from "../core/shell.mjs";

export const AGY_MIN_VERSION = "1.1.1";

const AGY_READONLY_ALLOW = [
  "command(git status*)",
  "command(git diff*)",
  "command(git log*)",
  "command(git branch*)",
  "command(git show*)",
  "command(git rev-parse*)",
  "command(git ls-files*)",
  "command(ls*)",
  "command(pwd)",
  "command(cat *)",
  "command(rg *)",
  "command(grep *)",
  "command(find *)",
  "command(head *)",
  "command(tail *)",
  "command(wc *)",
  "command(diff *)",
  "command(tree*)",
  "command(stat *)",
  "command(file *)",
  "command(which *)",
  "command(du *)",
  "command(jq *)",
  "command(gh repo view*)",
  "command(gh pr view*)",
  "command(gh issue view*)",
];

const AGY_WRITABLE_ALLOW = [
  "write_file(*)",
  ...AGY_READONLY_ALLOW,
  "command(git add *)",
  "command(git commit *)",
  "command(git checkout *)",
  "command(git switch *)",
  "command(npm *)",
  "command(npx *)",
  "command(pnpm *)",
  "command(yarn *)",
  "command(bun *)",
  "command(node *)",
  "command(go *)",
  "command(python3 *)",
  "command(pytest *)",
  "command(make *)",
  "command(cargo *)",
  "command(mkdir *)",
  "command(cp *)",
  "command(mv *)",
  "command(curl *)",
];

export function resolveAgyBin() {
  const candidates = [
    join(homedir(), ".local", "bin", "agy"),
    "/usr/local/bin/agy",
    "/opt/homebrew/bin/agy",
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return "agy";
}

function compareSemver(a, b) {
  const pa = String(a || "").replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "").replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export function checkAgyVersion() {
  const bin = resolveAgyBin();
  try {
    const out = execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 5000 }).trim();
    const m = out.match(/(\d+\.\d+\.\d+)/);
    const version = m ? m[1] : out;
    if (m && compareSemver(version, AGY_MIN_VERSION) < 0) {
      return { ok: false, version, error: `agy version ${version} < required ${AGY_MIN_VERSION}` };
    }
    return { ok: true, version };
  } catch (e) {
    return { ok: false, version: null, error: `agy not runnable: ${e.message}` };
  }
}

const AGY_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "ultra", "max"];
const AGY_EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|ultra|max)$/i;
const AGY_LABEL_EFFORT_RE = /^(.+?)\s*\((low|medium|high|xhigh|ultra|max)\)$/i;
const AGY_FAMILY_DEFAULT_EFFORT = {
  "gemini-4-neon": "high",
  "gemini-4-carbon": "medium",
  "gemini-4-hydrogen": "high",
  "claude-opus-5-5": "high",
  "claude-sonnet-5-5": "high",
};
const AGY_VARIANT_FAMILY_RE = /^(?:gemini-4-[a-z0-9-]+|claude-(?:opus|sonnet|haiku|fable)-[0-9-]+)$/i;

export function parseAgyModelVariant(id, label = "") {
  if (typeof id !== "string" || !id) return null;
  const idMatch = id.match(AGY_EFFORT_SUFFIX_RE);
  if (!idMatch) return null;
  const baseId = idMatch[1];
  const effort = idMatch[2].toLowerCase();
  const cleanLabel = typeof label === "string" ? label.trim() : "";
  if (cleanLabel && cleanLabel !== id) {
    const lblMatch = cleanLabel.match(AGY_LABEL_EFFORT_RE);
    if (!lblMatch || lblMatch[2].toLowerCase() !== effort) return null;
    return { baseId, baseLabel: lblMatch[1].trim(), effort };
  }
  if (!AGY_VARIANT_FAMILY_RE.test(baseId)) return null;
  return { baseId, baseLabel: baseId, effort };
}

export function groupAgyModels(rawEntries) {
  const byId = new Map();
  for (const entry of rawEntries || []) {
    const id = typeof entry?.id === "string" ? entry.id.trim() : "";
    if (!id) continue;
    const label = typeof entry?.label === "string" && entry.label.trim() ? entry.label.trim() : id;
    const variant = parseAgyModelVariant(id, label);
    if (!variant) {
      if (!byId.has(id)) {
        byId.set(id, { id, label, efforts: [] });
      }
      continue;
    }
    let group = byId.get(variant.baseId);
    if (!group) {
      group = {
        id: variant.baseId,
        label: variant.baseLabel,
        efforts: [],
        variantIds: {},
        defaultEffort: variant.effort,
      };
      byId.set(variant.baseId, group);
    }
    if (!group.variantIds) group.variantIds = {};
    group.variantIds[variant.effort] = id;
    if (!group.efforts.includes(variant.effort)) group.efforts.push(variant.effort);
  }
  const rank = (ef) => {
    const idx = AGY_EFFORT_ORDER.indexOf(ef);
    return idx === -1 ? 99 : idx;
  };
  return [...byId.values()].map((m) => {
    if (Array.isArray(m.efforts) && m.efforts.length) {
      m.efforts = [...m.efforts].sort((a, b) => rank(a) - rank(b));
    }
    return m;
  });
}

export function resolveAgyModelAndEffort(model = "", effort = "") {
  const cleanModel = typeof model === "string" ? model.trim() : "";
  const cleanEffort = typeof effort === "string" ? effort.trim().toLowerCase() : "";
  if (!cleanModel) return { model: "", effort: cleanEffort };

  const existingVariant = parseAgyModelVariant(cleanModel);
  if (existingVariant) {
    if (cleanEffort && AGY_EFFORT_ORDER.includes(cleanEffort)) {
      return { model: `${existingVariant.baseId}-${cleanEffort}`, effort: "" };
    }
    return { model: cleanModel, effort: "" };
  }

  if (AGY_VARIANT_FAMILY_RE.test(cleanModel)) {
    const chosenEffort = (cleanEffort && AGY_EFFORT_ORDER.includes(cleanEffort))
      ? cleanEffort
      : (AGY_FAMILY_DEFAULT_EFFORT[cleanModel.toLowerCase()] || "");
    if (chosenEffort) {
      return { model: `${cleanModel}-${chosenEffort}`, effort: "" };
    }
  }

  return { model: cleanModel, effort: cleanEffort };
}

export function buildCommand({
  mode = "new",
  nativeSessionId = "",
  prompt,
  cwd,
  readOnly = undefined,
  permissionMode,
  model = "",
  effort = "",
  role = "worker",
}) {
  void role; // MCP gating for agy is enforced via AGENT_BRIDGE_ROLE in worker-exec.mjs
  const bin = resolveAgyBin();
  const workDir = cwd || process.cwd();
  const args = ["-p", prompt, "--output-format", "stream-json", "--add-dir", workDir];

  if (mode === "resume" && nativeSessionId) {
    args.push("--conversation", nativeSessionId);
  }

  const permission = resolvePermissionMode({ permissionMode, readOnly });
  if (permission === "read-only") {
    args.push(
      "--mode",
      "plan",
      "--sandbox",
      "--settings",
      JSON.stringify({ permissions: { allow: AGY_READONLY_ALLOW } })
    );
  } else if (permission === "turbo") {
    args.push("--dangerously-skip-permissions");
  } else {
    args.push(
      "--mode",
      "accept-edits",
      "--sandbox",
      "--settings",
      JSON.stringify({ permissions: { allow: AGY_WRITABLE_ALLOW } })
    );
  }

  const resolved = resolveAgyModelAndEffort(model, effort);
  if (resolved.model) args.push("--model", resolved.model);
  if (resolved.effort) args.push("--effort", resolved.effort);

  return {
    bin,
    args,
    cwd: workDir,
    stdinText: null, // MUST close stdin immediately for agy
    model: resolved.model || null,
    effort: resolved.effort || (effort ? String(effort).trim().toLowerCase() : null),
    sandbox: permission === "read-only" ? "plan" : permission === "turbo" ? "bypassPermissions" : "accept-edits+sandbox",
  };
}

/** Parse one NDJSON line from `agy -p --output-format stream-json`. */
export function parseStreamLine(raw, ctx) {
  const out = [];
  if (!raw || typeof raw !== "object") return out;

  if (raw.conversation_id && !ctx.nativeSessionId) {
    ctx.nativeSessionId = raw.conversation_id;
  }

  if (raw.event === "init") {
    if (raw.conversation_id) ctx.nativeSessionId = raw.conversation_id;
    return out;
  }

  if (raw.event === "step_update" && raw.step_update) {
    const su = raw.step_update;
    if (su.conversation_id && !ctx.nativeSessionId) ctx.nativeSessionId = su.conversation_id;

    if (su.step_type === "agent_response") {
      ctx._respBuf = ctx._respBuf || new Map();
      const idx = su.step_index ?? 0;
      if (su.text_delta) {
        ctx._respBuf.set(idx, (ctx._respBuf.get(idx) || "") + su.text_delta);
        if (su.state !== "DONE") {
          out.push({ type: "stream_delta", textDelta: su.text_delta });
        }
      }
      if (su.state === "DONE") {
        out.push({ type: "stream_delta", reset: ["text", "thinking", "thinkingTokens"] });
        const full = (ctx._respBuf.get(idx) || "").trim();
        if (full) {
          ctx.lastMessage = full;
          out.push({ type: "message", id: `agy-m-${idx}`, text: full, phase: "commentary" });
        } else if (su.usage?.thinking_tokens > 0) {
          out.push({ type: "thinking", id: `agy-r-${idx}`, text: "", status: "completed" });
        }
      }
      return out;
    }

    if (su.step_type === "tool") {
      const idx = su.step_index ?? 0;
      const toolName = su.tool_name || su.tool_info?.name || "tool";
      const params = su.tool_info?.parameters || {};
      const errMsg = su.tool_info?.error?.message || "";
      const isDenied = Boolean(errMsg && /permission check failed|user denied permission/i.test(errMsg));

      let kind = "toolCall";
      let label = `调用工具: ${toolName}`;
      let detail = "";
      if (toolName === "run_command") {
        kind = "commandExecution";
        const cmd = String(params.CommandLine || params.command || "");
        label = `执行命令: ${truncateText(cmd, 110)}`;
        detail = cmd;
      } else if (["write_file", "edit_file", "write_to_file", "replace_file_content", "multi_replace_file_content"].includes(toolName)) {
        kind = "fileChange";
        const fp = String(params.Path || params.TargetFile || params.path || "");
        label = `修改文件${fp ? `: ${basename(fp)}` : ""}`;
        detail = fp;
      } else if (toolName === "search_web" || toolName === "read_url_content") {
        kind = "webSearch";
        label = `搜索: ${truncateText(params.query || params.Url || "", 100)}`;
        detail = String(params.query || params.Url || "");
      } else {
        detail = truncateText(JSON.stringify(params), 400);
      }

      const status =
        su.state === "ACTIVE"
          ? "running"
          : isDenied
            ? "denied"
            : su.state === "ERROR"
              ? "error"
              : "completed";

      out.push({
        type: "action",
        id: `agy-t-${idx}`,
        kind: isDenied ? "deniedAction" : kind,
        label: isDenied ? `被拒绝的操作: ${detail || label}` : label,
        detail,
        output: truncateText(su.tool_info?.output || errMsg || "", 1500),
        denied: isDenied,
        durationMs: typeof su.duration_seconds === "number" ? Math.round(su.duration_seconds * 1000) : null,
        status,
      });
    }
    return out;
  }

  if (raw.event === "result" && raw.result) {
    const r = raw.result;
    ctx.turnCompleted = true;
    ctx.seenResultEvent = true;
    if (r.conversation_id) ctx.nativeSessionId = r.conversation_id;
    const okStatus = String(r.status || "").toUpperCase() === "SUCCESS";
    const resp = typeof r.response === "string" ? r.response.trim() : "";
    const denied = Array.isArray(r.denied_actions) ? r.denied_actions : [];
    ctx.deniedActions = denied;
    ctx.usage = r.usage || null;
    if (resp) ctx.finalMessage = resp;

    // Stage 0 verified: agy exits 0 even when headless permission denial leaves empty response.
    if (!okStatus) {
      ctx.isError = true;
      ctx.errorMessage = r.error || `agy result status: ${r.status || "UNKNOWN"}`;
    } else if (!resp && denied.length > 0) {
      ctx.isError = false; // captured as deniedActions / waiting_input
    }
    return out;
  }

  return out;
}

export function takeoverCommand(nativeSessionId, cwd) {
  if (!nativeSessionId) return "";
  const cmd = `agy --conversation ${quoteShell(nativeSessionId)}`;
  return cwd ? `cd ${quoteShell(cwd)} && ${cmd}` : cmd;
}
