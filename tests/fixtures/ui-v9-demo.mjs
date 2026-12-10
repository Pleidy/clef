/** Fictional v9 review data. Contains no user settings or credentials. */
export const v9Profiles = [
  { id: "default", alias: "默认", model: "gpt-6.2-sol", effort: "low", fast: false, permissionMode: "auto", guardrails: { enabled: true, text: "保留已有改动，执行完成后汇报验证结果。" } },
  { id: "orchestrator", alias: "编排模型", model: "gpt-6.2-astra", effort: "high", fast: true, permissionMode: "auto", guardrails: { enabled: true, text: "先梳理任务与依赖，再派发必要的子任务。\n保留用户已有改动，完成后汇报结果与验证情况。" } },
  { id: "deep", alias: "深度", model: "gpt-6.2-astra", effort: "max", fast: false, permissionMode: "auto", guardrails: { enabled: true, text: "复核方案与验证结果。" } },
];
export const v9Models = [
  { id: "gpt-6.2-sol", label: "Sol · 日常执行", contextWindow: 256000, efforts: ["low", "medium", "high"] },
  { id: "gpt-6.2-astra", label: "Astra · 深度编排", contextWindow: 512000, efforts: ["low", "medium", "high", "max"] },
];
export const v9Steps = [
  ["claude", "梳理主会话与子任务的选中入口", 166, 8100], ["codex", "核对聊天页的配置切换方式", 192, 9400],
  ["codex", "整理命名配置的迁移规则", 268, 12600], ["antigravity", "检查中控与实时视图的切换", 159, 7500],
  ["codex", "调整输入卡与选择器的展示", 221, 10200], ["claude", "复核代理端的独立配置", 245, 11800],
  ["codex", "统一各执行端的品牌标志", 118, 4300], ["codex", "核对设置列表的列宽与状态", 152, 6700],
  ["claude", "检查下一轮参数与队列行为", 199, 8800], ["codex", "整理界面验收结果与交付记录", 103, 4800],
];
export const v9MasterId = "b9090000-0000-4000-8000-000000000001";
export const v9ExternalId = "b9090000-0000-4000-8000-000000000002";
export const v9ProxyId = "b9090000-0000-4000-8000-000000000003";
export function seedV9Sessions(store, cwd) {
  const now = Date.now(), start = now - 1900000;
  const complete = (meta, prompt, finalMessage, began, duration, usage) => {
    const turnId = `${meta.sessionId}-turn`;
    store.upsertSessionMeta(meta.sessionId, { ...meta, nativeSessionId: `fixture-${meta.sessionId}`, cwd, status: "completed", activeTurnId: turnId, modelProfileId: "default", modelProfileAlias: "默认", modelTier: "standard", permissionMode: "auto", fast: false,
      model: "gpt-6.2-sol", requestedModel: "gpt-6.2-sol", effort: "low", requestedEffort: "low", createdAtMs: began, updatedAtMs: began + duration, turnStartedAtMs: began, completedAtMs: began + duration, lastDurationMs: duration, usage, totalTurns: 1 });
    store.writeLiveState(meta.sessionId, { ...meta, turnId, cwd, status: "completed", turnStartedAtMs: began, completedAtMs: began + duration, usage, finalMessage });
    store.appendEvent(meta.sessionId, { type: "turn_start", turnId, provider: meta.provider, prompt, ts: began, runId: meta.runId, runTitle: meta.runTitle, label: meta.roleLabel || meta.title, masterSessionId: meta.masterSessionId });
    const rawUsage = meta.provider === "claude" ? { input_tokens: usage.input - (usage.cacheRead || 0), cache_read_input_tokens: usage.cacheRead || 0, output_tokens: usage.output }
      : { input_tokens: usage.input, cached_input_tokens: usage.cacheRead || 0, output_tokens: usage.output };
    store.appendEvent(meta.sessionId, { type: "turn_complete", turnId, status: "completed", finalMessage, durationMs: duration, usage: rawUsage, ts: began + duration });
  };
  for (const [masterId, provider, title, desktop] of [[v9MasterId, "codex", "任务编排体验调整", true], [v9ExternalId, "claude", "组件库接入流程梳理", false]]) {
    const runId = `${masterId}-round`, master = { sessionId: masterId, rootSessionId: masterId, masterSessionId: masterId, sessionRole: desktop ? "master" : "worker", masterCaller: desktop ? "desktop" : "claude", provider, title: `Clef｜${title}`, masterTitle: title, runId, runTitle: title, depth: 0 };
    let elapsed = 0;
    for (const [index, [childProvider, task, seconds, tokens]] of v9Steps.entries()) {
      const child = { ...master, sessionId: `b909${desktop ? "1" : "2"}${String(index).padStart(3,"0")}-0000-4000-8000-000000000001`, provider: childProvider, sessionRole: "worker", parentSessionId: masterId, depth: 1, roleLabel: task, title: task };
      complete(child, task, "已整理对应方案并核对验证结果。", start + elapsed, seconds * 1000, { input: tokens - 500, output: 500, cacheRead: 0, total: tokens }); elapsed += seconds * 1000;
    }
    complete(master, "梳理新建会话到子任务派发的流程。\n请保留当前的侧栏与中控布局，并说明配置在哪里生效。", "已经梳理完这条流程。主会话会保留在聊天页，子任务的进展可以随时切到中控查看。\n\n- **新建会话**：选择执行端和模型配置，再按需要调整权限与思考强度。\n- **继续对话**：输入卡里的配置调整从下一轮生效，运行中的任务继续使用原参数。\n- **派发子任务**：按配置别名选择模型；任务结果仍归入当前主会话的同一轮协作。\n\n这一轮的 10 个子任务都已返回。你可以在「中控版面」查看步骤、用量与完整会话。", start - 1000, elapsed + 2000, { input: 20000, output: 4600, total: 24600, cacheRead: 16400 });
  }
  for (const [index, [title, provider]] of [["设计令牌命名核对", "claude"], ["接口文档与字段核对", "codex"], ["新会话默认配置检查", "antigravity"], ["工作区并发策略审查", "opencode"], ["构建脚本兼容性检查", "pi"], ["整理发布前验收清单", "dsh"]].entries()) {
    const id = `b9090000-0000-4000-8000-${String(100 + index).padStart(12,"0")}`;
    complete({ sessionId: id, provider, title, sessionRole: "worker", rootSessionId: id, masterCaller: provider, ...(index === 1 ? { customProviderId: v9ProxyId, customProviderName: "opencodego" } : {}) }, title, "已核对并完成。", now - (index + 2) * 3600000, 180000, { input: 9000, output: 1000, total: 10000 });
  }
}
