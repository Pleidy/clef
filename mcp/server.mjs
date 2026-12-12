#!/usr/bin/env node
/**
 * Unified Multi-CLI MCP Server (`clef`).
 * Dispatch identity is inferred from the caller and connection.
 *  - All spawned workers run detached via `core/worker-exec.mjs` so tasks survive
 *    MCP restarts or host disconnects.
 */

import { createInterface } from "node:readline";
import {
  interruptSession,
  listSessions,
  startBatch,
  startWorkerSession,
  checkDispatchActor,
  checkDispatchTarget,
  setDispatchWaiting,
  mergeSessionWorktree,
  cleanupSessionWorktree,
  resolveWaitingSession,
} from "../core/runner.mjs";
import { getDescriptor, PROVIDER_IDS, normalizeProvider } from "../adapters/index.mjs";
import { renameSession, readSettings, getSessionMeta, findSessionByNativeId, batchPath, readJsonSafe, appendEvent, appendLog } from "../core/store.mjs";
import { resolveMasterIdentity } from "../core/master-identity.mjs";
import { changeRun, recordTurnDeliveries } from "../core/runs.mjs";
import { viewSession } from "../core/view.mjs";
import { recordWaitDeliveries, waitForTargets, waitProgressMessage } from "../core/wait.mjs";
import { updater, readCurrentVersion } from "../core/updater.mjs";
import { loginShellEnv } from "../core/shell.mjs";
import { readLease } from "../core/session-runtime.mjs";
import { dispatchTargets, dispatchInstructions } from "../core/dispatch-targets.mjs";

void loginShellEnv().catch(() => {});
const CALLER = process.env.AGENT_BRIDGE_CALLER || "cli";
const ACTOR_ID = process.env.CLEF_SESSION_ID || "";
let ACTOR_META = ACTOR_ID ? getSessionMeta(ACTOR_ID) : null;
let ACTOR = ACTOR_ID ? { sessionId: ACTOR_ID, rootSessionId: process.env.CLEF_ROOT_ID || ACTOR_META?.rootSessionId,
  turnId: process.env.CLEF_TURN_ID || ACTOR_META?.activeTurnId } : null;
let READ_ONLY = false;
let lastHostDiagnostic = "";
function refreshHostActor() {
  if (process.env.CLEF_SESSION_HOST !== "1" || !ACTOR_ID) return;
  const lease = readLease(ACTOR_ID);
  ACTOR_META = getSessionMeta(ACTOR_ID);
  ACTOR = { sessionId: ACTOR_ID, rootSessionId: ACTOR_META?.rootSessionId, turnId: ACTOR_META?.activeTurnId };
  READ_ONLY = !lease || lease.owner !== "chat" || String(lease.generation) !== process.env.CLEF_HOST_GENERATION;
  const reason = !lease ? "找不到会话 lease，可能 CLEF_HOME 未传递" : lease.owner !== "chat" ? "会话 lease 已交给终端" : String(lease.generation) !== process.env.CLEF_HOST_GENERATION ? "会话 lease generation 已失效" : "";
  if (reason && lastHostDiagnostic !== reason) {
    const notice = { type: "interaction.notice", turnId: ACTOR.turnId, method: "clef/mcp/lease", reason: `${reason}；Clef MCP 暂以只读模式返回空工具列表` };
    // If HOME routing is missing, the resident host journals the stderr notice;
    // never create an orphan session in an unrelated default data directory.
    if (ACTOR_META) appendEvent(ACTOR_ID, notice);
    console.error(`[CLEF_MCP_DIAGNOSTIC]${JSON.stringify({ ...notice, journaled: Boolean(ACTOR_META) })}`);
  }
  lastHostDiagnostic = reason;
}
const overrideMasterIds = new Set();
function dispatchMasterOptions(a) {
  const identity = resolveMasterIdentity({ env: process.env, actor: ACTOR_META, caller: CALLER,
    masterSessionId: a.master_session_id, masterTitle: a.master_title, masterCwd: a.master_cwd, runTitle: a.run_title });
  if (!ACTOR && a.master_session_id) overrideMasterIds.add(identity.masterSessionId);
  return identity;
}

function checkPinnedOwnership(targetSessionId) {
  return ACTOR && targetSessionId ? checkDispatchTarget(ACTOR, targetSessionId) : null;
}

function ownsRun(masterSessionId) {
  return ACTOR ? ACTOR.sessionId === masterSessionId : overrideMasterIds.has(masterSessionId) ||
    resolveMasterIdentity({ env: process.env, caller: CALLER }).masterSessionId === masterSessionId;
}

function receivesResult(meta, turn) {
  const owner = turn?.masterSessionId || meta.masterSessionId;
  return ownsRun(owner) || Boolean(ACTOR && ACTOR.sessionId === (turn?.parentSessionId || meta.parentSessionId));
}

const ONE_SESSION_HELP =
  "默认原则：每个需求只开 1 个子会话，不要擅自拆成多个并行子会话。若任务明显可拆分为独立部分，先向用户提议拆分方案（子任务清单、冲突时自动使用独立 git worktree、独立额度消耗），征得同意后再调 agent_batch。";

const WAIT_STRATEGY = process.env.AGENT_BRIDGE_ROLE ? "blocking" : getDescriptor(CALLER)?.callerWaitStrategy || "background-generic";
const WAIT_HELP =
  WAIT_STRATEGY === "blocking"
    ? "0-token 等待（阻塞等待）：先用右侧内置浏览器打开返回的 monitorUrl 并展示直链，再调用单个 MCP 工具 agent_wait(session_id) 静默阻塞等待（已配 12 小时超时，等待期间 0 token）；严禁短间隔循环 exec_command/write_stdin 或 agent_view 轮询。"
    : WAIT_STRATEGY === "background-bash"
      ? "0-token 等待（后台 Bash）：用 Bash 工具加 run_in_background: true 与 timeout: 7200000 执行返回的 wait.mjs 命令（附带 --timeout 7000），然后结束当前轮次；完成或到达 7000s 分段窗口时系统自动唤醒（若仍在运行再重挂一次），严禁循环调 agent_view 轮询。"
      : "0-token 等待：后台运行返回的 wait.mjs 命令并结束当前轮次；任务完成时系统自动唤醒，等待期间 0 token。不要循环调 agent_view 轮询（每次都会耗 token），除非用户明确要求在对话中展示步骤。";

const RUN_HELP = "同一用户需求的派发与续接始终传同一个 run_id，新需求传新 ID；同一子会话可跨需求复用，每次 turn 独立归轮。任务结束时，主会话调用一次 agent_finish_run。";

const CONFIRM_HELP =
  "两级询问处理：若返回 status=waiting_input，用 agent_reply 续接；若已自行处理请调用 agent_resolve_waiting 结案。riskLevel=normal 时由主会话直接代答，最终汇报时逐条列出「已代答确认：…」；riskLevel=high（或未知风险/被拒绝操作）时必须先向用户确认。用户已在 Clef 中选择时以用户选择为准，不重复续接该问题。";

const CALLER_SUB_HELP =
  "明确点名与当前同名的执行端，也直接开子会话；失败不改用 shell CLI 或原生子代理绕过。";

const PROVIDER_ENUM = PROVIDER_IDS;
const DISPATCH_ENUM = [...PROVIDER_IDS];
const DISPATCH_PROVIDER = { type: "string", enum: DISPATCH_ENUM, description: "执行端 id 或代理端名称（走其默认驱动）" };
const enabledProviderIds = (settings = readSettings()) => PROVIDER_IDS.filter((id) => settings.providers[id].enabled);
const CODEX_SANDBOXES = ["read-only", "workspace-write", "danger-full-access"];
const INSTRUCTIONS = [ONE_SESSION_HELP, WAIT_HELP, RUN_HELP, CONFIRM_HELP, CALLER_SUB_HELP, "高风险操作停下问用户。",
  "权限默认继承用户设置；分析任务不自动降为只读，analysis 不改业务代码且不占写锁。model_profile 按配置别名或 id 选择；model_tier 保持兼容，新建默认配置、续接继承实际参数；isolation=auto 冲突时隔离，worktree 强制隔离，shared 共享；conflict_policy 默认跟随设置。省略 model/effort 使用预设，空字符串跟随 CLI 默认。Worker 继承用户 MCP，三档与单次只读任务均可委派。无可继承 run_id 时，run_title 与主会话生成固定轮次 ID；所有目录用绝对路径；Clef 自动识别主会话，master_* 仅用于可选覆盖，project/title 可覆盖自动命名。同步超时默认 1800 秒；agent_wait 默认 43200 秒、上限 86400 秒，since_ms 过滤旧 turn；view 的 cursor 默认为 0，wait_seconds 上限 110。"].join("\n");

const masterProps = {
  master_session_id: { type: "string" },
  master_title: { type: "string" },
  master_cwd: { type: "string" },
  project: { type: "string" },
  title: { type: "string" },
};

const taskLabel = { type: "string", description: "步骤标题，用 8–20 个中文字说明任务。" };
const execProps = {
  model_profile: { type: "string", description: "模型配置 id 或别名；优先于 model_tier，显式参数再覆盖。" },
  fast: { type: "boolean", description: "仅官方 Codex/Claude 支持；false 可覆盖配置。" },
  model_tier: { type: "string", enum: ["deep", "standard"] },
  isolation: { type: "string", enum: ["auto", "worktree", "shared"] },
  conflict_policy: { type: "string", enum: ["auto", "queue", "worktree", "shared"] },
  task_intent: { type: "string", enum: ["write", "analysis"] },
  label: taskLabel,
  run_id: { type: "string", description: "同一需求的派发、审查、续接传同一 run_id。" },
  run_title: { type: "string" },
  workflow_stage: { type: "string", enum: ["design", "review", "execute", "verify"] },
  permission_mode: { type: "string", enum: ["ask", "auto-review", "full-access"], description: "默认继承设置；仅用户明确要求时传。" },
  custom_provider_id: { type: "string", description: "已保存代理端的 id 或名称（优先 id）" },
  cwd: { type: "string" },
  read_only: { type: "boolean", description: "默认继承设置；仅用户明确要求时传。" },
  sandbox: { type: "string", enum: CODEX_SANDBOXES },
  model: { type: "string" },
  effort: { type: "string" },
};

const TOOLS = [
  {
    name: "agent_start",
    description: "点名执行端或需子会话时直接调用，原样转交 prompt。按返回提示阻塞等待（一次 agent_wait）或后台等待，不要轮询。高风险问用户；waiting_input 用 agent_reply，自行处理用 agent_resolve_waiting。",
    inputSchema: {
      type: "object",
      properties: {
        provider: DISPATCH_PROVIDER,
        prompt: { type: "string" },
        session_id: { type: "string" },
        fork: { type: "boolean" },
        wait_lock_sec: { type: "number" },
        ...execProps,
        ...masterProps,
      },
      required: ["prompt"],
    },
  },
  {
    name: "agent_run",
    description: "同步启动或续接并等待本轮结果。",
    inputSchema: {
      type: "object",
      properties: {
        provider: DISPATCH_PROVIDER,
        prompt: { type: "string" },
        session_id: { type: "string" },
        fork: { type: "boolean" },
        wait_lock_sec: { type: "number" },
        timeout_sec: { type: "number" },
        ...execProps,
        ...masterProps,
      },
      required: ["prompt"],
    },
  },
  {
    name: "agent_reply",
    description: "追问或代答确认，路由到原 driver；默认后台，false 同步等待。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        prompt: { type: "string" },
        background: { type: "boolean" },
        fork: { type: "boolean" },
        wait_lock_sec: { type: "number" },
        timeout_sec: { type: "number" },
        ...execProps,
        master_session_id: masterProps.master_session_id,
        master_title: masterProps.master_title,
        master_cwd: masterProps.master_cwd,
      },
      required: ["session_id", "prompt"],
    },
  },
  {
    name: "agent_resolve_waiting",
    description: "主会话自行处理或不再续接时结案；已有用户选择时以用户为准。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        decision: { type: "string" },
        note: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "agent_review",
    description: "deep 档位 analysis 审查，继承权限；省略 provider 优先另一已启用 driver，自定义服务商按原路由。",
    inputSchema: {
      type: "object",
      properties: {
        provider: DISPATCH_PROVIDER,
        prompt: { type: "string" },
        session_id: { type: "string" },
        background: { type: "boolean" },
        ...execProps,
        ...masterProps,
      },
      required: ["prompt"],
    },
  },
  {
    name: "agent_batch",
    description: "经用户同意后并行派发；参数同 agent_start，冲突时隔离工作树，超额排队。合并前先问用户。",
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          minItems: 2,
          items: {
            type: "object",
            properties: {
              ...Object.fromEntries(Object.entries(execProps).map(([key, { description, ...schema }]) => [key, schema])),
              session_id: { type: "string" },
              prompt: { type: "string" },
              label: taskLabel,
              provider: DISPATCH_PROVIDER,
              custom_provider_id: execProps.custom_provider_id,
              cwd: { type: "string" },
              read_only: execProps.read_only,
              permission_mode: execProps.permission_mode,
            },
            required: ["prompt"],
          },
        },
        provider: DISPATCH_PROVIDER,
        max_parallel: { type: "number" },
        ...execProps,
        ...masterProps,
      },
      required: ["tasks"],
    },
  },
  {
    name: "agent_finish_run",
    description: "结束当前主会话下的任务，可附结果摘要。",
    inputSchema: { type: "object", properties: { run_id: { type: "string" }, summary: { type: "string" } }, required: ["run_id"] },
  },
  {
    name: "agent_wait",
    description: "单次 0-token 阻塞等待会话/批次；遇高风险待确认停下问用户。禁止循环轮询；10 分钟无输出仅提示。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        session_ids: { type: "array", items: { type: "string" } },
        batch_id: { type: "string" },
        timeout_sec: { type: "number" },
        since_ms: { type: "number" },
      },
    },
  },
  {
    name: "agent_view",
    description: "增量查看步骤，会消耗 token；仅用户要求时使用，常规用 agent_wait。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        cursor: { type: "number" },
        wait_seconds: { type: "number" },
        full: { type: "boolean" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "agent_list_sessions",
    description: "列出会话摘要、实时状态、模型配置 modelProfiles 和代理端 proxies（id/名称/驱动/启用/模型）。",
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
        session_id: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "agent_merge_worktree",
    description: "预览 diff/提交；用户确认后 confirm=true 自动提交、合并回 baseBranch 并清理；冲突中止。",
    inputSchema: { type: "object", properties: { session_id: { type: "string" }, confirm: { type: "boolean" } }, required: ["session_id"] },
  },
  {
    name: "agent_discard_worktree",
    description: "预览改动与未合并提交；用户二次确认后 confirm=true 放弃工作树和分支，改动丢失。",
    inputSchema: { type: "object", properties: { session_id: { type: "string" }, confirm: { type: "boolean" } }, required: ["session_id"] },
  },
  {
    name: "agent_check_update",
    description: "只读检查更新；用户确认后 apply=true 安装并重启。",
    inputSchema: {
      type: "object",
      properties: {
        force: { type: "boolean" },
        apply: { type: "boolean" },
      },
    },
  },
];

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
function visibleTools() {
  const settings = readSettings();
  const ids = enabledProviderIds(settings);
  const dispatchIds = [...new Set(dispatchTargets(settings).map(({ name }) => name))];
  const copy = (value) => value === PROVIDER_ENUM ? ids : value === DISPATCH_ENUM ? dispatchIds : Array.isArray(value) ? value.map(copy) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)])) : value;
  return copy(TOOLS).map((tool) => tool.name === "agent_start" || tool.name === "agent_run"
    ? { ...tool, description: `${tool.description} 可派发：${dispatchIds.join("、") || "无"}。` }
    : tool);
}
const textResult = (id, text, isError = false) =>
  send({ jsonrpc: "2.0", id, result: { isError, content: [{ type: "text", text }] } });

function formatSyncResult(r) {
  if (r.noOp) return `${r.notice}\n${r.message}`;
  const lines = [
    ...(r.notice ? [`⚠ ${r.notice}`] : []),
    `session_id: ${r.sessionId}${r.nativeSessionId ? ` (native: ${r.nativeSessionId})` : ""}`,
    `provider: ${r.provider} | title: ${r.title} | status: ${r.status}${r.durationMs ? ` | duration: ${Math.round(r.durationMs / 1000)}s` : ""}`,
    `[桌面端打开](clef://session/${r.sessionId}) · [浏览器查看](${r.monitorUrl})`,
    ...(r.workspaceWarning ? [r.workspaceWarning] : []),
    ...(r.workspaceNotice ? [r.workspaceNotice] : []),
    ...(r.authNotice ? [r.authNotice] : []),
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
    lines.push(CONFIRM_HELP);
  }
  if (r.error) lines.push(`错误: ${r.error}`);
  if (r.images?.some(image => image.path)) lines.push(`图片：\n${r.images.filter(image => image.path).map(image => image.path).join("\n")}`);
  if (r.finalMessage) lines.push(`\n${r.finalMessage}`);
  recordTurnDeliveries([r], receivesResult);
  return lines.join("\n");
}

function formatBgResult(r) {
  if (r.noOp) return `${r.notice}\n${r.message}`;
  const backgroundCmd = `${r.waitCommand} --timeout 7000`;
  const waitHint =
    WAIT_STRATEGY === "blocking"
      ? [
          `0-token 等待（先在右侧浏览器打开上方监听链接，再调用单次 MCP 工具，严禁循环轮询）：`,
          `agent_wait({ session_id: "${r.sessionId}:${r.turnId}" })`,
        ]
      : WAIT_STRATEGY === "background-bash"
        ? [
            `0-token 等待命令（用 Bash 工具 run_in_background: true 与 timeout: 7200000 运行，然后结束当前轮次）：`,
            backgroundCmd,
          ]
        : [
            `0-token 等待命令（后台运行后结束当前轮次，等待期间 0 token）：`,
            r.waitCommand,
          ];
  return [
    ...(r.notice ? [`⚠ ${r.notice}`] : []),
    r.queued ? `子会话已排队，等待工作区释放（阻塞者：${(r.blockedBy || []).join(", ") || "前序任务"}）。` : `已后台启动子会话（脱离 MCP 运行，重启不中断）。`,
    ...(r.isolation?.worktree ? [`worktree: ${r.isolation.worktree} · branch: ${r.isolation.branch} · baseBranch: ${r.isolation.baseBranch || "未记录"}`] : []),
    ...(r.workspaceWarning ? [r.workspaceWarning] : []),
    ...(r.workspaceNotice ? [r.workspaceNotice] : []),
    ...(r.authNotice ? [r.authNotice] : []),
    `session_id: ${r.sessionId}`,
    `turn_id: ${r.turnId}`,
    `provider: ${r.provider}`,
    `title: ${r.title}`,
    `cwd: ${r.cwd}`,
    `[桌面端打开](clef://session/${r.sessionId}) · [浏览器查看](${r.monitorUrl})`,
    ...waitHint,
  ].join("\n");
}

function executionOptions(a) {
  return { modelProfile: a.model_profile, fast: a.fast, modelTier: a.model_tier ?? a.task_mode, isolation: a.isolation, conflictPolicy: a.conflict_policy,
    taskIntent: a.task_intent, roleLabel: a.label, runId: a.run_id, runTitle: a.run_title, workflowStage: a.workflow_stage,
    dispatchFrom: ACTOR, masterReply: true };
}

async function callTool(id, name, a = {}, meta = {}) {
  if (READ_ONLY) return textResult(id, "会话 lease 已失效，不能调用 Clef 工具。", true);
  if (["agent_start", "agent_run", "agent_reply", "agent_review", "agent_batch", "agent_finish_run"].includes(name)) {
    const identity = ACTOR ? checkDispatchActor(ACTOR) : null;
    if (identity && !identity.ok) return textResult(id, identity.error, true);
  }

  switch (name) {
    case "agent_finish_run": {
      if (typeof a.run_id !== "string" || !a.run_id.trim()) return textResult(id, "缺少 run_id。", true);
      if (a.summary !== undefined && typeof a.summary !== "string") return textResult(id, "summary 必须是文本。", true);
      const result = changeRun(a.run_id, { by: "master", summary: a.summary, canFinish: ownsRun });
      return textResult(id, result.ok ? JSON.stringify(result.run) : result.error, !result.ok);
    }
    case "agent_resolve_waiting": {
      if (!a.session_id) return textResult(id, "缺少 session_id。", true);
      const target = getSessionMeta(a.session_id) || findSessionByNativeId(a.session_id);
      const owner = target?.parentSessionId || target?.masterSessionId;
      const masterSessionId = ACTOR?.sessionId || (overrideMasterIds.has(owner) ? owner : resolveMasterIdentity({ env: process.env, caller: CALLER }).masterSessionId);
      const r = await resolveWaitingSession(a.session_id, { reason: "master", masterSessionId,
        decision: a.decision || "", note: a.note || "" });
      return textResult(id, r.noOp ? `${r.notice}\n${r.message}` : [r.notice, r.ok ? `已结案 ${r.sessionId}（reason=master）${a.decision ? `\n决定：${a.decision}` : ""}${a.note ? `\n说明：${a.note}` : ""}` : r.error].filter(Boolean).join("\n"), !r.ok);
    }
    case "agent_merge_worktree":
    case "agent_discard_worktree": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const result = name === "agent_merge_worktree" ? mergeSessionWorktree({ sessionId: a.session_id, confirm: a.confirm === true }) : cleanupSessionWorktree({ sessionId: a.session_id, force: a.confirm === true });
      const summary = result.summary;
      return textResult(id, result.ok ? result.needsConfirm
        ? `请先征得用户确认：${name === "agent_merge_worktree" ? `合并回 ${summary.baseBranch}` : "放弃工作树，以下改动和未合并提交将丢失"}。\n${JSON.stringify(summary, null, 2)}`
        : result.merged ? "已合并并删除工作树及分支" : "已放弃并删除工作树及分支"
        : result.error, !result.ok);
    }
    case "agent_start": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const r = await startWorkerSession({
        supersedeWaiting: true,
        provider: a.provider,
        sessionId: a.session_id || "",
        prompt: a.prompt,
        ...executionOptions(a),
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
        ...dispatchMasterOptions(a),
        waitForCompletion: false,
      });
      return textResult(id, r.exhausted ? r.message : r.ok ? formatBgResult(r) : r.error, !r.ok);
    }

    case "agent_run": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const r = await startWorkerSession({
        supersedeWaiting: true,
        provider: a.provider,
        sessionId: a.session_id || "",
        prompt: a.prompt,
        ...executionOptions(a),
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
        ...dispatchMasterOptions(a),
        waitForCompletion: true,
        syncTimeoutSec: Number(a.timeout_sec) || 1800,
      });
      return textResult(id, r.exhausted ? r.message : r.sessionId ? formatSyncResult(r) : r.error, !r.ok);
    }

    case "agent_reply": {
      if (!a.session_id || !a.prompt) return textResult(id, "缺少 session_id 或 prompt。", true);
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const bg = a.background !== false;
      const r = await startWorkerSession({
        sessionId: a.session_id,
        prompt: a.prompt,
        ...executionOptions(a),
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
        ...dispatchMasterOptions(a),
        waitForCompletion: !bg,
        syncTimeoutSec: Number(a.timeout_sec) || 1800,
      });
      if (r.noOp) return textResult(id, `${r.notice}\n${r.message}`);
      if (r.exhausted) return textResult(id, r.message);
      if (!r.ok && !r.sessionId) return textResult(id, r.error, true);
      return textResult(id, bg ? formatBgResult(r) : formatSyncResult(r), !r.ok);
    }

    case "agent_review": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const bg = Boolean(a.background);
      const r = await startWorkerSession({
        supersedeWaiting: true,
        provider: a.provider || (a.session_id || a.custom_provider_id ? undefined : enabledProviderIds().find((id) => id !== normalizeProvider(ACTOR_META?.provider || CALLER)) || enabledProviderIds()[0]),
        sessionId: a.session_id || "",
        prompt: a.prompt,
        cwd: a.cwd || "",
        title: a.title || "",
        project: a.project || "",
        ...executionOptions(a),
        modelTier: a.model_tier ?? a.task_mode ?? (a.model_profile === undefined ? "deep" : undefined), taskIntent: "analysis", workflowStage: "review",
        sandbox: a.sandbox || "",
        allowMcp: a.allow_mcp || [],
        readOnly: typeof a.read_only === "boolean" ? a.read_only : undefined,
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        role: "worker",
        ...dispatchMasterOptions(a),
        waitForCompletion: !bg,
        syncTimeoutSec: 1800,
      });
      if (r.exhausted) return textResult(id, r.message);
      if (!r.ok && !r.sessionId) return textResult(id, r.error, true);
      return textResult(id, bg ? formatBgResult(r) : formatSyncResult(r), !r.ok);
    }

    case "agent_batch": {
      for (const task of a.tasks || []) {
        const ownErr = checkPinnedOwnership(task.session_id);
        if (ownErr) return textResult(id, ownErr, true);
      }
      const r = await startBatch({
        tasks: (a.tasks || []).map((t) => ({
          ...t, ...executionOptions(t),
          readOnly: typeof t.read_only === "boolean" ? t.read_only : t.readOnly,
          customProviderId: t.custom_provider_id ?? t.customProviderId,
          permissionMode: t.permission_mode ?? t.permissionMode,
          allowMcp: t.allow_mcp ?? t.allowMcp,
        })),
        ...executionOptions(a),
        provider: a.provider,
        cwd: a.cwd || "",
        sandbox: a.sandbox || "",
        allowMcp: a.allow_mcp || [],
        readOnly: typeof a.read_only === "boolean" ? a.read_only : undefined,
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        maxParallel: a.max_parallel || 3,
        ...dispatchMasterOptions(a),
        project: a.project || "",
      });
      if (!r.ok) return textResult(id, r.error, true);
      if (r.exhausted) return textResult(id, r.message);
      const b = r.batch;
      const lines = b.tasks.map(
        (t) =>
          `- [${t.provider}] ${t.label} · session_id: ${t.sessionId || t.resumeSessionId} · turn_id: ${t.turnId}: ${
            t.state === "failed"
              ? `未启动（${t.error}）`
              : `${t.state === "queued" ? "排队中" : "启动中"} · ${t.readOnly ? "只读" : "可写"}` +
                (t.worktree ? ` · worktree ${t.worktree}（分支 ${t.branch}，基于 ${t.baseBranch || "HEAD"}）` : ` · ${t.cwd}`) + [t.workspaceWarning, t.workspaceNotice].filter(Boolean).map((notice) => `\n  ${notice}`).join("")
          }`
      );
      const batchWaitHint =
        WAIT_STRATEGY === "blocking"
          ? `0-token 等待全部完成（先打开上方监听链接，再调用单次 MCP 工具）：\nagent_wait({ batch_id: "${b.id}" })`
          : WAIT_STRATEGY === "background-bash"
            ? `0-token 等待全部完成（Bash run_in_background: true, timeout: 7200000，然后结束当前轮次）：\n${r.waitCommand} --timeout 7000`
            : `0-token 等待全部完成（后台运行后结束当前轮次）：\n${r.waitCommand}`;
      return textResult(
        id,
        `Agent batch ${b.id}: 共 ${b.tasks.length} 个任务（最大并行 ${b.maxParallel}）。\n${lines.join("\n")}\nmonitor: ${r.monitorUrl}\n${r.message || ""}\n${batchWaitHint}`,
        b.tasks.every((task) => task.state === "failed")
      );
    }

    case "agent_wait": {
      const targetIds = [
        ...(typeof a.session_id === "string" && a.session_id.trim() ? [a.session_id.trim()] : []),
        ...(Array.isArray(a.session_ids) ? a.session_ids.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : []),
      ];
      const batchId = typeof a.batch_id === "string" ? a.batch_id.trim() : "";
      if (!targetIds.length && !batchId) {
        return textResult(id, "缺少 session_id、session_ids 或 batch_id。", true);
      }
      for (const sid of targetIds) {
        const ownErr = checkPinnedOwnership(sid.split(":")[0]);
        if (ownErr) return textResult(id, ownErr, true);
      }
      if (ACTOR && batchId) {
        const batch = /^[\w-]+$/.test(batchId) ? readJsonSafe(batchPath(batchId), null) : null;
        const ownsMaster = batch?.masterSessionId && (batch.masterSessionId === ACTOR.sessionId || !checkPinnedOwnership(batch.masterSessionId));
        const ownsTasks = batch?.tasks?.length && batch.tasks.every((task) => {
          const sid = task.sessionId || task.resumeSessionId;
          return sid && !checkPinnedOwnership(sid);
        });
        if (!ownsMaster && !ownsTasks) return textResult(id, "只能等待归属自己子树的批次。", true);
      }
      const timeoutSec = a.timeout_sec !== undefined ? Number(a.timeout_sec) : 43200;
      const progressToken = meta.progressToken;
      let progress = 0;
      const timer = progressToken === undefined ? null : setInterval(() => {
        progress += 30;
        send({ jsonrpc: "2.0", method: "notifications/progress",
          params: { progressToken, progress, message: waitProgressMessage(targetIds, batchId) } });
      }, 30_000);
      timer?.unref?.();
      let result;
      try {
        if (ACTOR) await setDispatchWaiting(ACTOR, true);
        result = await waitForTargets({
          ids: targetIds,
          batchId,
          sinceMs: Number.isFinite(Number(a.since_ms)) ? Number(a.since_ms) : Date.now() - 120_000,
          timeoutSec,
          checkParent: false,
        });
      } finally {
        if (timer !== null) clearInterval(timer);
        if (ACTOR) await setDispatchWaiting(ACTOR, false);
      }
      recordWaitDeliveries(result.entries, receivesResult);
      return textResult(id, result.text || "(无返回内容)", !result.ok);
    }

    case "agent_view": {
      if (!a.session_id) return textResult(id, "缺少 session_id。", true);
      const r = await viewSession(a.session_id, Number(a.cursor) || 0, {
        waitSec: Number(a.wait_seconds) || 0,
        full: Boolean(a.full),
        includeResult: true,
      });
      recordTurnDeliveries(r.results, receivesResult);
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
      const settings = readSettings();
      const modelProfiles = Object.fromEntries([...Object.entries(settings.providers), ...settings.customProviders.filter((p) => p.enabled !== false).map((p) => [p.id, p])]
        .map(([key, config]) => [key, config.modelProfiles.map(({ id, alias, model }) => ({ id, alias, model }))]));
      const proxies = settings.customProviders.map((p) => ({ id: p.id, name: p.name, driver: p.defaultDriver, enabled: p.enabled !== false, models: p.models.map((m) => m.id) }));
      return textResult(id, JSON.stringify({ count: list.length, sessions: list, modelProfiles, proxies }, null, 2));
    }

    case "agent_name_session": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const meta = getSessionMeta(a.session_id) || findSessionByNativeId(a.session_id);
      if (!meta) return textResult(id, `找不到会话：${a.session_id}`, true);
      renameSession(meta.sessionId, String(a.title));
      return textResult(id, `已重命名会话 ${meta.sessionId} → ${String(a.title).trim()}`);
    }

    case "agent_interrupt": {
      if (!a.session_id) return textResult(id, "缺少 session_id。", true);
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const r = interruptSession(a.session_id);
      return textResult(id, r.ok ? `已中断会话 ${r.sessionId}（pid=${r.pid}）。` : r.error, !r.ok);
    }

    case "agent_check_update": {
      if (ACTOR && a.apply === true) return textResult(id, "嵌套会话不能安装更新或重启 Clef，请交由宿主主会话处理。", true);
      const force = a.force !== false;
      const u = force ? await updater.checkForUpdates({ force: true }) : updater.getStatus();
      if (a.apply === true) {
        if (!u.hasUpdate) {
          return textResult(id, `Clef 当前已是最新版本 v${u.currentVersion || readCurrentVersion()}（模式：${u.installMode}），无需更新。`);
        }
        const r = await updater.applyUpdate({ relaunchApp: true });
        return textResult(
          id,
          r.ok
            ? `已启动 Clef 更新（v${u.currentVersion} → v${u.latestVersion}）：${r.message || "更新完成后将自动重启。"}`
            : `无法启动更新：${r.error || "未知错误"}`,
          !r.ok
        );
      }
      const lines = [
        `Clef 版本检查（仓库：${u.repo || "Pleidy/clef"}）`,
        `- 当前版本：v${u.currentVersion || readCurrentVersion()}（模式：${u.installMode || "unknown"}，架构：${u.arch || process.arch}）`,
        `- 最新版本：${u.latestVersion ? `v${u.latestVersion}` : "暂无已发布 Release"}`,
        `- 可更新：${u.hasUpdate ? "是" : "否"}${u.hasUpdate ? `（支持自更新：${u.canSelfUpdate ? "是" : "否"}）` : ""}`,
      ];
      if (u.releaseUrl) lines.push(`- 发布页：${u.releaseUrl}`);
      if (u.disabledReason) lines.push(`- 提示：${u.disabledReason}`);
      if (u.error) lines.push(`- 检查异常：${u.error}`);
      if (u.hasUpdate && u.releaseNotes) {
        lines.push(`\n更新说明：\n${String(u.releaseNotes).slice(0, 1200)}`);
      }
      return textResult(id, lines.join("\n"), Boolean(u.error && !u.latestVersion));
    }

    default:
      return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } });
  }
}

async function handle(msg) {
  refreshHostActor();
  const { id, method, params } = msg;
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      logMetadataFields("clientInfo", params?.clientInfo);
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "clef", version: readCurrentVersion() },
          ...(READ_ONLY ? {} : { instructions: `${dispatchInstructions(readSettings())}\n${INSTRUCTIONS}` }),
        },
      });
    case "ping":
      return send({ jsonrpc: "2.0", id, result: {} });
    case "tools/list":
      return send({ jsonrpc: "2.0", id, result: { tools: READ_ONLY ? [] : visibleTools() } });
    case "tools/call":
      logMetadataFields("_meta", params?._meta);
      return callTool(id, params?.name, params?.arguments || {}, params?._meta || {});
    default:
      return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

function logMetadataFields(name, fields) {
  if (!READ_ONLY && fields && typeof fields === "object") appendLog("_mcp", `${JSON.stringify({ [name]: Object.keys(fields) })}\n`);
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
