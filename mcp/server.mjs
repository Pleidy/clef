#!/usr/bin/env node
/**
 * Unified Multi-CLI MCP Server (`clef`).
 * Supports Codex, Antigravity (agy), and Claude Code workers under a strict
 * single-master orchestration model.
 *
 * Security / anti-recursion:
 *  - When launched inside a worker subprocess (`AGENT_BRIDGE_ROLE=worker`),
 *    `tools/list` returns `[]` and every `tools/call` is refused.
 *  - All spawned workers run detached via `core/worker-exec.mjs` so tasks survive
 *    MCP restarts or host disconnects.
 */

import { createInterface } from "node:readline";
import {
  interruptSession,
  listSessions,
  startBatch,
  startWorkerSession,
} from "../core/runner.mjs";
import { getSessionMeta, findSessionByNativeId, upsertSessionMeta } from "../core/store.mjs";
import { viewSession } from "../core/view.mjs";

const IS_WORKER = process.env.AGENT_BRIDGE_ROLE === "worker";
const CALLER = process.env.AGENT_BRIDGE_CALLER || "cli";
const PINNED_MASTER_SESSION =
  process.env.AGENT_BRIDGE_ROLE === "master" ? String(process.env.AGENT_BRIDGE_MASTER_SESSION || "").trim() : "";
const resolveMasterSessionId = (raw) => PINNED_MASTER_SESSION || raw || "";

function checkPinnedOwnership(targetSessionId) {
  if (!PINNED_MASTER_SESSION || !targetSessionId) return null;
  const meta = getSessionMeta(targetSessionId) || findSessionByNativeId(targetSessionId);
  if (!meta || meta.masterSessionId !== PINNED_MASTER_SESSION) {
    return "禁止跨调用链续接或接管其他主会话的子会话。";
  }
  return null;
}

const ONE_SESSION_HELP =
  "默认原则：每个需求只开 1 个子会话，不要擅自拆成多个并行子会话。若任务明显可拆分为独立部分，先向用户提议拆分方案（子任务清单、可写任务独立 git worktree 与分支、独立额度消耗），征得同意后再调 agent_batch。";

const WAIT_HELP =
  "0-token 等待：Claude 主会话用 Bash 工具加 run_in_background: true 执行返回的 wait.mjs 命令，然后结束当前轮次；任务完成时系统自动唤醒，等待期间 0 token。不要循环调 agent_view 轮询（每次都会耗 token），除非用户明确要求在对话中展示步骤。";

const MASTER_IDENTITY_HELP =
  "请显式传入当前主会话信息：master_session_id、master_title、master_cwd（Claude 桌面端通过 mcp__ccd_session_mgmt__get_session {session_id:\"self\"} 获取；取不到则可省略，自动兜底）。";

const CONFIRM_HELP =
  "两级询问处理：若返回 status=waiting_input，riskLevel=normal 时由主会话直接代答并用 agent_reply 续接，但最终汇报时必须逐条列出「已代答确认：…」；riskLevel=high（或未知风险/被拒绝操作）时必须停下向用户汇报，经用户确认后再 agent_reply。";

const CLAUDE_SUB_HELP =
  CALLER === "claude"
    ? "注意：当前主会话已是 Claude，默认只调 codex 或 antigravity，不要调 provider=claude（除非用户明确点名）。"
    : "";

const PROVIDER_ENUM = ["codex", "antigravity", "claude"];
const CODEX_SANDBOXES = ["read-only", "workspace-write", "danger-full-access"];

const masterProps = {
  master_session_id: { type: "string", description: "当前主会话 ID，用于监听页「当前会话」归组与标题连续编号。" },
  master_title: { type: "string", description: "当前主会话标题，用于构造 {prefix}<MMDD>｜项目｜标题（n）。" },
  master_cwd: { type: "string", description: "当前主会话工作目录（用于推导项目名）。" },
  project: { type: "string", description: "可选项目名覆盖，通常省略。" },
  title: { type: "string", description: "可选自定义标题，通常省略由系统按规范自动生成。" },
};

const execProps = {
  permission_mode: { type: "string", enum: ["read-only", "accept-edits", "auto", "turbo"], description: "统一权限，默认使用服务商配置（auto）。" },
  custom_provider_id: { type: "string", description: "已在桌面设置保存的自定义服务商 ID；空字符串使用本机态。" },
  cwd: { type: "string", description: "子会话工作目录绝对路径（默认当前目录）。" },
  read_only: { type: "boolean", description: "只读模式（true = 禁止写文件与破坏性命令；默认 false）。" },
  sandbox: {
    type: "string",
    enum: CODEX_SANDBOXES,
    description: "仅 Codex 生效的沙箱级别：默认 workspace-write（可写工作区且联网开启），只读用 read-only，按需升级 danger-full-access。",
  },
  model: { type: "string", description: "可选模型名（省略使用构建/方案默认；空字符串跟随 CLI 默认）。" },
  effort: { type: "string", description: "可选推理强度（省略使用构建/方案默认；空字符串跟随 CLI 默认）。" },
  allow_mcp: {
    type: "array",
    items: { type: "string" },
    description: "可选：仅 Codex 生效，按名称显式放行特定 config.toml MCP（默认全部禁载，严禁放行 clef）。",
  },
};

const TOOLS = [
  {
    name: "agent_start",
    description:
      `在后台（脱离 MCP 独立运行）启动新子会话或续接已有子会话，立即返回 sessionId、监听页链接与 0-token wait.mjs 命令。${WAIT_HELP} ${ONE_SESSION_HELP} ${MASTER_IDENTITY_HELP} ${CONFIRM_HELP} ${CLAUDE_SUB_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: PROVIDER_ENUM, description: "执行端 CLI：codex / antigravity / claude（续接已有 session_id 时可省略）。" },
        prompt: { type: "string", description: "发给子会话的完整自包含指令。" },
        session_id: { type: "string", description: "可选：续接该已有会话（不传则新建）。" },
        fork: { type: "boolean", description: "仅 Codex 生效：为 true 时从 session_id 分叉出新会话（常用于原会话被锁定且不想释放时）。" },
        wait_lock_sec: { type: "number", description: "仅 Codex 续接生效：遇到写锁时等待对方释放的秒数（如 600）；默认 0 立即返回占用方信息。" },
        ...execProps,
        ...masterProps,
      },
      required: ["prompt"],
    },
  },
  {
    name: "agent_run",
    description:
      `同步启动或续接子会话并等待本轮结束直接返回结果（适合短任务，或无后台唤醒能力的主会话如 Codex）。${ONE_SESSION_HELP} ${MASTER_IDENTITY_HELP} ${CONFIRM_HELP} ${CLAUDE_SUB_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: PROVIDER_ENUM, description: "执行端 CLI：codex / antigravity / claude。" },
        prompt: { type: "string", description: "发给子会话的完整自包含指令。" },
        session_id: { type: "string", description: "可选：续接该已有会话。" },
        fork: { type: "boolean", description: "仅 Codex 生效：从 session_id 分叉。" },
        wait_lock_sec: { type: "number", description: "仅 Codex 续接生效：等待锁释放秒数。" },
        timeout_sec: { type: "number", description: "同步等待超时秒数（默认 1800）。" },
        ...execProps,
        ...masterProps,
      },
      required: ["prompt"],
    },
  },
  {
    name: "agent_reply",
    description:
      `向已有子会话发送追问或代答确认，自动路由到原 provider。background=true（默认）立即返回 0-token wait.mjs 命令；background=false 同步等待结果。${CONFIRM_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "要续接的 session_id。" },
        prompt: { type: "string", description: "追问内容或对 waiting_input 的明确选择/指令。" },
        background: { type: "boolean", description: "true（默认）后台运行并返回 wait.mjs；false 同步等待。" },
        fork: { type: "boolean", description: "仅 Codex 生效：分叉出新会话。" },
        wait_lock_sec: { type: "number", description: "仅 Codex 生效：等待写锁释放秒数。" },
        timeout_sec: { type: "number", description: "background=false 时的超时秒数（默认 1800）。" },
        ...execProps,
      },
      required: ["session_id", "prompt"],
    },
  },
  {
    name: "agent_review",
    description:
      `只读审查快捷入口（固定 read_only=true，物理禁止改文件/删文件），用于让指定 CLI 做方案审阅或 Code Review。${MASTER_IDENTITY_HELP} ${CLAUDE_SUB_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: PROVIDER_ENUM, description: "执行端 CLI：codex / antigravity / claude。" },
        prompt: { type: "string", description: "待审查的方案、问题或审查范围说明。" },
        session_id: { type: "string", description: "可选：在已有会话中继续审查。" },
        background: { type: "boolean", description: "true 后台返回 wait.mjs；false（默认）同步等待审查意见。" },
        cwd: execProps.cwd,
        custom_provider_id: execProps.custom_provider_id,
        model: execProps.model,
        effort: execProps.effort,
        ...masterProps,
      },
      required: ["provider", "prompt"],
    },
  },
  {
    name: "agent_batch",
    description:
      `并行执行多个独立任务（必须先征得用户同意拆分！${ONE_SESSION_HELP}）。可写任务在 Git 仓库内自动分配独立 git worktree 与分支，超出 max_parallel 自动排队，返回一条 wait.mjs --batch 命令统一 0-token 等待。合并各分支回主分支前必须先问用户。${WAIT_HELP} ${MASTER_IDENTITY_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          minItems: 2,
          items: {
            type: "object",
            properties: {
              prompt: { type: "string", description: "该子任务的完整自包含指令。" },
              label: { type: "string", description: "简短 ASCII 标签（用于分支名和汇总），如 api、web-ui。" },
              provider: { type: "string", enum: PROVIDER_ENUM, description: "该子任务的执行端（默认继承批次 provider）。" },
              cwd: { type: "string", description: "子任务工作目录。" },
              read_only: { type: "boolean", description: "是否只读。" },
              permission_mode: execProps.permission_mode,
              custom_provider_id: execProps.custom_provider_id,
              sandbox: { type: "string", enum: CODEX_SANDBOXES },
              model: { type: "string" },
              effort: { type: "string" },
              isolation: {
                type: "string",
                enum: ["auto", "worktree", "shared"],
                description: "auto（默认）：Git 仓库内可写任务自动独立 worktree；worktree：强制；shared：共享 cwd。",
              },
            },
            required: ["prompt"],
          },
        },
        provider: { type: "string", enum: PROVIDER_ENUM, description: "批次默认 provider（默认 codex）。" },
        max_parallel: { type: "number", description: "最大并发数（默认 3，上限 6），超出排队。" },
        ...execProps,
        ...masterProps,
      },
      required: ["tasks"],
    },
  },
  {
    name: "agent_view",
    description:
      "在当前对话里增量查看任意子会话的执行步骤（支持 cursor 与 wait_seconds 长轮询）。每次调用都消耗主会话 token，仅在用户明确要求「在对话里看步骤」时使用；常规等待请用 wait.mjs 或打开监听页。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "会话 ID（bridge sessionId 或原生 Codex session_id）。" },
        cursor: { type: "number", description: "上次返回的 cursor（默认 0 从头读取）。" },
        wait_seconds: { type: "number", description: "最多等待多少秒有新步骤（默认 0，上限 110）。" },
        full: { type: "boolean", description: "是否不截断输出（默认 false）。" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "agent_list_sessions",
    description: "列出 Clef 管理的子会话摘要与实时状态。",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: PROVIDER_ENUM },
        master_caller: { type: "string" },
        master_session_id: { type: "string" },
        status: { type: "string" },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "agent_name_session",
    description: "重命名一个已有的 Clef 会话标题。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        title: { type: "string" },
      },
      required: ["session_id", "title"],
    },
  },
  {
    name: "agent_interrupt",
    description: "立即终止正在后台运行的子会话进程组（SIGTERM）。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "要中断的 session_id。" },
      },
      required: ["session_id"],
    },
  },
];

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const textResult = (id, text, isError = false) =>
  send({ jsonrpc: "2.0", id, result: { isError, content: [{ type: "text", text }] } });

function formatSyncResult(r) {
  const lines = [
    `session_id: ${r.sessionId}${r.nativeSessionId ? ` (native: ${r.nativeSessionId})` : ""}`,
    `provider: ${r.provider} | title: ${r.title} | status: ${r.status}${r.durationMs ? ` | duration: ${Math.round(r.durationMs / 1000)}s` : ""}`,
    `[桌面端打开](clef://session/${r.sessionId}) · [浏览器查看](${r.monitorUrl})`,
  ];
  if (r.deniedActions?.length) {
    lines.push(`⚠ 被权限模式拒绝的操作: ${JSON.stringify(r.deniedActions)}`);
  }
  if (r.status === "waiting_input" && r.questionInfo) {
    lines.push(
      `❓ waiting_input | riskLevel=${r.questionInfo.riskLevel} | recommendedAction=${r.questionInfo.recommendedAction}`
    );
    if (r.questionInfo.impact) lines.push(`影响: ${r.questionInfo.impact}`);
    if (r.questionInfo.question) lines.push(`询问: ${r.questionInfo.question}`);
    if (r.questionInfo.options?.length) lines.push(`选项: ${r.questionInfo.options.join(" / ")}`);
  }
  if (r.error) lines.push(`错误: ${r.error}`);
  if (r.finalMessage) lines.push(`\n${r.finalMessage}`);
  return lines.join("\n");
}

function formatBgResult(r) {
  return [
    `已后台启动子会话（脱离 MCP 运行，重启不中断）。`,
    `session_id: ${r.sessionId}`,
    `provider: ${r.provider}`,
    `title: ${r.title}`,
    `cwd: ${r.cwd}`,
    `[桌面端打开](clef://session/${r.sessionId}) · [浏览器查看](${r.monitorUrl})`,
    `0-token 等待命令（用 Bash 工具 run_in_background: true 运行，然后结束当前轮次）：`,
    r.waitCommand,
  ].join("\n");
}

async function callTool(id, name, a = {}) {
  if (IS_WORKER) {
    return textResult(id, "禁止调用：当前进程为受控 Worker（AGENT_BRIDGE_ROLE=worker），不允许再调度其他子会话。", true);
  }

  switch (name) {
    case "agent_start": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const r = await startWorkerSession({
        provider: a.provider,
        sessionId: a.session_id || "",
        prompt: a.prompt,
        taskMode: "build",
        cwd: a.cwd || "",
        title: a.title || "",
        project: a.project || "",
        readOnly: typeof a.read_only === "boolean" ? a.read_only : undefined,
        sandbox: a.sandbox || "",
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        allowMcp: a.allow_mcp || [],
        role: "worker",
        fork: Boolean(a.fork),
        waitLockSec: Number(a.wait_lock_sec) || 0,
        masterCaller: CALLER,
        masterSessionId: resolveMasterSessionId(a.master_session_id),
        masterTitle: a.master_title || "",
        masterCwd: a.master_cwd || "",
        waitForCompletion: false,
      });
      return textResult(id, r.ok ? formatBgResult(r) : r.error, !r.ok);
    }

    case "agent_run": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const r = await startWorkerSession({
        provider: a.provider,
        sessionId: a.session_id || "",
        prompt: a.prompt,
        taskMode: "build",
        cwd: a.cwd || "",
        title: a.title || "",
        project: a.project || "",
        readOnly: typeof a.read_only === "boolean" ? a.read_only : undefined,
        sandbox: a.sandbox || "",
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        allowMcp: a.allow_mcp || [],
        role: "worker",
        fork: Boolean(a.fork),
        waitLockSec: Number(a.wait_lock_sec) || 0,
        masterCaller: CALLER,
        masterSessionId: resolveMasterSessionId(a.master_session_id),
        masterTitle: a.master_title || "",
        masterCwd: a.master_cwd || "",
        waitForCompletion: true,
        syncTimeoutSec: Number(a.timeout_sec) || 1800,
      });
      return textResult(id, r.sessionId ? formatSyncResult(r) : r.error, !r.ok);
    }

    case "agent_reply": {
      if (!a.session_id || !a.prompt) return textResult(id, "缺少 session_id 或 prompt。", true);
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const bg = a.background !== false;
      const r = await startWorkerSession({
        sessionId: a.session_id,
        prompt: a.prompt,
        cwd: a.cwd || "",
        readOnly: typeof a.read_only === "boolean" ? a.read_only : undefined,
        sandbox: a.sandbox || "",
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        allowMcp: a.allow_mcp || [],
        role: "worker",
        fork: Boolean(a.fork),
        waitLockSec: Number(a.wait_lock_sec) || 0,
        masterCaller: CALLER,
        masterSessionId: resolveMasterSessionId(a.master_session_id),
        waitForCompletion: !bg,
        syncTimeoutSec: Number(a.timeout_sec) || 1800,
      });
      if (!r.ok && !r.sessionId) return textResult(id, r.error, true);
      return textResult(id, bg ? formatBgResult(r) : formatSyncResult(r), !r.ok);
    }

    case "agent_review": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const bg = Boolean(a.background);
      const r = await startWorkerSession({
        provider: a.provider,
        sessionId: a.session_id || "",
        prompt: a.prompt,
        cwd: a.cwd || "",
        title: a.title || "",
        project: a.project || "",
        readOnly: true,
        taskMode: "plan",
        sandbox: "read-only",
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: "read-only",
        role: "worker",
        masterCaller: CALLER,
        masterSessionId: resolveMasterSessionId(a.master_session_id),
        masterTitle: a.master_title || "",
        masterCwd: a.master_cwd || "",
        waitForCompletion: !bg,
        syncTimeoutSec: 1800,
      });
      if (!r.ok && !r.sessionId) return textResult(id, r.error, true);
      return textResult(id, bg ? formatBgResult(r) : formatSyncResult(r), !r.ok);
    }

    case "agent_batch": {
      const r = await startBatch({
        tasks: (a.tasks || []).map((t) => ({
          ...t,
          readOnly: typeof t.read_only === "boolean" ? t.read_only : t.readOnly,
          customProviderId: t.custom_provider_id ?? t.customProviderId,
          permissionMode: t.permission_mode ?? t.permissionMode,
        })),
        provider: a.provider || "codex",
        cwd: a.cwd || "",
        sandbox: a.sandbox || "",
        readOnly: Boolean(a.read_only),
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        maxParallel: a.max_parallel || 3,
        masterCaller: CALLER,
        masterSessionId: resolveMasterSessionId(a.master_session_id),
        masterTitle: a.master_title || "",
        masterCwd: a.master_cwd || "",
        project: a.project || "",
      });
      if (!r.ok) return textResult(id, r.error, true);
      const b = r.batch;
      const lines = b.tasks.map(
        (t) =>
          `- [${t.provider}] ${t.label}: ${
            t.state === "failed"
              ? `未启动（${t.error}）`
              : `${t.state === "queued" ? "排队中" : "启动中"} · ${t.readOnly ? "只读" : "可写"}` +
                (t.worktree ? ` · worktree ${t.worktree}（分支 ${t.branch}）` : ` · ${t.cwd}`)
          }`
      );
      return textResult(
        id,
        `Agent batch ${b.id}: 共 ${b.tasks.length} 个任务（最大并行 ${b.maxParallel}）。\n${lines.join("\n")}\nmonitor: ${r.monitorUrl}\n0-token 等待全部完成（Bash run_in_background: true，然后结束当前轮次）：\n${r.waitCommand}`
      );
    }

    case "agent_view": {
      if (!a.session_id) return textResult(id, "缺少 session_id。", true);
      const r = await viewSession(a.session_id, Number(a.cursor) || 0, {
        waitSec: Number(a.wait_seconds) || 0,
        full: Boolean(a.full),
      });
      return textResult(id, `${r.text || "(无新步骤)"}\n\n=== cursor=${r.cursor} status=${r.status}`);
    }

    case "agent_list_sessions": {
      const list = listSessions({
        provider: a.provider || "",
        masterCaller: a.master_caller || "",
        masterSessionId: a.master_session_id || "",
        status: a.status || "",
        limit: a.limit || 25,
      });
      return textResult(id, JSON.stringify({ count: list.length, sessions: list }, null, 2));
    }

    case "agent_name_session": {
      const meta = getSessionMeta(a.session_id) || findSessionByNativeId(a.session_id);
      if (!meta) return textResult(id, `找不到会话：${a.session_id}`, true);
      upsertSessionMeta(meta.sessionId, { title: String(a.title).trim() });
      return textResult(id, `已重命名会话 ${meta.sessionId} → ${String(a.title).trim()}`);
    }

    case "agent_interrupt": {
      if (!a.session_id) return textResult(id, "缺少 session_id。", true);
      const r = interruptSession(a.session_id);
      return textResult(id, r.ok ? `已中断会话 ${r.sessionId}（pid=${r.pid}）。` : r.error, !r.ok);
    }

    default:
      return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } });
  }
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "clef", version: "1.0.0" },
        },
      });
    case "ping":
      return send({ jsonrpc: "2.0", id, result: {} });
    case "tools/list":
      return send({ jsonrpc: "2.0", id, result: { tools: IS_WORKER ? [] : TOOLS } });
    case "tools/call":
      return callTool(id, params?.name, params?.arguments || {});
    default:
      return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  handle(msg).catch((e) => {
    if (msg.id !== undefined) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(e) } });
    }
  });
});
