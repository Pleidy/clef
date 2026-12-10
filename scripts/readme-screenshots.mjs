#!/usr/bin/env node
/**
 * Regenerates the README screenshots from a fictional demo workspace.
 *
 *   node scripts/readme-screenshots.mjs [--out docs/images]
 *
 * Everything runs inside a temporary HOME: fake CLIs, a demo project ("acme-storefront"),
 * seeded sessions and a demo API provider with a placeholder key. No real account, project,
 * session or credential is read. Requires Chrome (CLEF_TEST_CHROME_BIN or the system install).
 *
 * docs/images/ is git-ignored: the README loads these files from the "readme-assets" GitHub release,
 * so screenshots never grow the repository. Upload new versions there after regenerating.
 */
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeClis } from "../tests/fixtures/environment.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const outArg = process.argv.indexOf("--out");
const OUT = resolve(ROOT, outArg > 0 ? process.argv[outArg + 1] : "docs/images");
const demoRoot = mkdtempSync(join(tmpdir(), "clef-readme-demo-"));
const chromeHome = process.env.HOME;
os.homedir = () => demoRoot; syncBuiltinESMExports();
Object.assign(process.env, { HOME: demoRoot, ZDOTDIR: demoRoot, CLEF_HOME: join(demoRoot, ".clef"), CLEF_CODEX_HOME: join(demoRoot, "codex-home"),
  BRIDGE_CODEX_HOME: join(demoRoot, "codex-home"), CODEX_HOME: join(demoRoot, ".codex"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(demoRoot);
const store = await import("../core/store.mjs");

const project = join(demoRoot, "work", "acme-storefront");
mkdirSync(project, { recursive: true });
store.writeSettings({
  providers: Object.fromEntries(["codex", "claude", "antigravity", "opencode", "pi", "dsh"].map((id) => [id, { enabled: ["codex", "claude", "antigravity", "opencode"].includes(id) }])),
  customProviders: [{ id: "demo-gateway", name: "Acme Gateway", enabled: true, runMode: "cli", protocol: "openai-chat", defaultDriver: "opencode",
    baseUrl: "https://gateway.example.com/v1", apiKey: "demo-placeholder-key",
    models: [{ id: "acme-coder-large", label: "Acme Coder Large", efforts: ["low", "medium", "high"] }, { id: "acme-coder-mini", label: "Acme Coder Mini", efforts: [] }],
    modelProfiles: [{ id: "default", alias: "默认", model: "acme-coder-large", effort: "medium", permissionMode: "auto" }] }],
});

const now = Date.now(), min = 60_000;
const masterId = "0a1b2c3d-0000-4000-8000-000000000001";
const run = { runId: "checkout-v2", runTitle: "结账流程 v2" };
// Raw usage in the union of driver formats (Codex/Claude *_tokens, OpenCode plain fields); each adapter normalizes its own.
const usage = (k) => ({ input_tokens: k * 900, output_tokens: k * 100, total_tokens: k * 1000, input: k * 900, output: k * 100, total: k * 1000 });
const sessionUsage = (k) => ({ input: k * 900, output: k * 100, total: k * 1000, cacheRead: k * 600 }); // normalized, as session records store it
const seeds = [
  { sessionId: masterId, provider: "claude", sessionRole: "master", workflowStage: "design", title: "结账流程 v2 重构", status: "running", startedAgo: 24, k: 38,
    output: "已拆分为 5 个子任务：现状梳理、方案评审、状态机实现、E2E 测试与移动端回归。" },
  { sessionId: "0a1b2c3d-0000-4000-8000-000000000002", provider: "codex", workflowStage: "design", title: "梳理结账模块现状", status: "completed", startedAgo: 22, durationMin: 4, k: 46,
    output: "结账逻辑分散在 `cart/`、`orders/` 与 `payments/` 三个模块；扣款重试缺少幂等键，订单状态由 6 处代码直接改写。" },
  { sessionId: "0a1b2c3d-0000-4000-8000-000000000003", provider: "claude", workflowStage: "review", title: "评审支付状态机方案", status: "completed", startedAgo: 17, durationMin: 3, k: 31, taskIntent: "analysis",
    output: "方案可行。建议把「已授权 → 已扣款」拆成显式事件，并为回调重放增加去重表。" },
  { sessionId: "0a1b2c3d-0000-4000-8000-000000000004", provider: "codex", workflowStage: "execute", title: "实现订单状态机与幂等扣款", status: "running", startedAgo: 12, k: 64,
    step: "执行命令: npm test -- orders/state-machine", output: "已新增 `OrderStateMachine`，正在迁移扣款与退款调用点。" },
  { sessionId: "0a1b2c3d-0000-4000-8000-000000000005", provider: "opencode", customProviderId: "demo-gateway", customProviderName: "Acme Gateway", model: "acme-coder-large",
    workflowStage: "execute", title: "补齐结账流程 E2E 测试", status: "running", startedAgo: 9, k: 27, step: "正在修改文件…", output: "覆盖下单、支付失败重试与优惠券叠加三条主路径。" },
  { sessionId: "0a1b2c3d-0000-4000-8000-000000000006", provider: "antigravity", workflowStage: "verify", title: "移动端结账页视觉回归", status: "waiting_input", startedAgo: 6, durationMin: 2, k: 18,
    questionInfo: { riskLevel: "normal", question: "旧版优惠券接口仍有 3% 流量，是否在 v2 中保留兼容层？", options: ["保留兼容层", "直接下线", "灰度两周后下线"] } },
];
const history = [
  { sessionId: "0a1b2c3d-0000-4000-8000-000000000011", provider: "codex", sessionRole: "master", title: "API 网关限流方案评估", status: "completed", startedAgo: 190, durationMin: 18, k: 52 },
  { sessionId: "0a1b2c3d-0000-4000-8000-000000000012", provider: "antigravity", sessionRole: "master", title: "商品搜索相关性调优", status: "completed", startedAgo: 320, durationMin: 25, k: 71 },
  { sessionId: "0a1b2c3d-0000-4000-8000-000000000013", provider: "claude", sessionRole: "master", title: "文档站点迁移到静态生成", status: "completed", startedAgo: 1500, durationMin: 41, k: 88 },
  { sessionId: "0a1b2c3d-0000-4000-8000-000000000014", provider: "opencode", sessionRole: "master", title: "库存同步任务重试策略", status: "completed", startedAgo: 2900, durationMin: 12, k: 23 },
];

const workers = [];
async function seed(entry, inRun) {
  const createdAtMs = now - entry.startedAgo * min;
  const done = entry.status !== "running";
  const durationMs = (entry.durationMin || entry.startedAgo) * min;
  const meta = { cwd: project, permissionMode: "auto", modelTier: "standard", taskIntent: "write", nativeSessionId: `demo-${entry.sessionId.slice(-4)}`,
    masterSessionId: inRun ? masterId : entry.sessionId, masterTitle: inRun ? "结账流程 v2 重构" : entry.title, masterCaller: inRun ? "claude" : entry.provider,
    ...(inRun ? run : { runId: `demo-${entry.sessionId.slice(-2)}`, runTitle: entry.title }), ...entry,
    createdAtMs, updatedAtMs: done ? createdAtMs + durationMs : now, activeTurnId: "t1", turnStartedAtMs: createdAtMs, usage: sessionUsage(entry.k), totalCommands: Math.round(entry.k / 6) };
  delete meta.startedAgo; delete meta.durationMin; delete meta.k; delete meta.output; delete meta.step;
  let pid = null;
  if (entry.status === "running") {
    const worker = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    workers.push(worker); await once(worker, "spawn"); pid = worker.pid;
    writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${pid}.process.json`), JSON.stringify({ pid, ppid: process.pid, pgid: 0,
      command: `${process.execPath} ${join(ROOT, "core/worker-exec.mjs")} agent-bridge-job-${entry.sessionId}-demo.json` }));
  }
  store.upsertSessionMeta(entry.sessionId, meta);
  const finalMessage = entry.questionInfo ? `<agent_bridge_question risk="${entry.questionInfo.riskLevel}">${JSON.stringify({ waitingInput: true, ...entry.questionInfo })}</agent_bridge_question>` : done ? entry.output || "已完成。" : "";
  store.writeLiveState(entry.sessionId, { ...meta, turnId: "t1", pid, status: entry.status,
    currentStep: entry.status === "running" ? { kind: "action", label: entry.step || "思考中" } : { kind: entry.status, label: entry.status === "waiting_input" ? "待主会话确认" : "已完成" }, finalMessage });
  const ts = (offset) => createdAtMs + offset * 1000;
  store.appendEvent(entry.sessionId, { type: "turn_start", turnId: "t1", prompt: entry.title, provider: entry.provider, runId: meta.runId, runTitle: meta.runTitle,
    workflowStage: entry.workflowStage, label: entry.title, roleLabel: entry.title, taskTitle: entry.title, masterSessionId: meta.masterSessionId, model: entry.model || "", permissionMode: "auto", ts: ts(0) });
  store.appendEvent(entry.sessionId, { type: "thinking", turnId: "t1", id: "r1", text: `先确认 ${entry.title} 的范围与相关模块。`, status: "completed", ts: ts(6) });
  for (const [i, cmd] of ["rg -n \"chargeCard|refund\" src", "git log --oneline -8 -- src/payments", "npm test -- orders"].entries())
    store.appendEvent(entry.sessionId, { type: "action", turnId: "t1", id: `c${i}`, kind: "commandExecution", label: `执行命令: ${cmd}`, detail: cmd, output: i === 2 ? "Tests: 48 passed, 48 total" : "", exitCode: 0, status: "completed", ts: ts(20 + i * 25) });
  if (entry.output) store.appendEvent(entry.sessionId, { type: "message", turnId: "t1", phase: done ? "final" : "commentary", text: entry.output, ts: ts(120) });
  if (done) store.appendEvent(entry.sessionId, { type: "turn_complete", turnId: "t1", status: entry.status, durationMs, finalMessage, usage: usage(entry.k),
    questionInfo: entry.questionInfo ? { waitingInput: true, ...entry.questionInfo } : null, ts: createdAtMs + durationMs });
}
mkdirSync(process.env.CLEF_FIXTURE_DIR, { recursive: true });
for (const entry of history) await seed(entry, false);
for (const entry of seeds) await seed(entry, entry.sessionId !== masterId);
for (const entry of seeds.slice(1)) store.upsertSessionMeta(entry.sessionId, { masterSessionId: masterId });
// upsertSessionMeta stamps "now"; restore each demo session's own last-activity time for the sidebar.
const indexFile = join(process.env.CLEF_HOME, "state", "sessions.json"), index = JSON.parse(readFileSync(indexFile, "utf8"));
for (const entry of [...history, ...seeds]) if (entry.status !== "running") index.sessions[entry.sessionId].updatedAtMs = now - (entry.startedAgo - (entry.durationMin || 0)) * min;
writeFileSync(indexFile, JSON.stringify(index));
for (const entry of [...history, ...seeds]) if (entry.status !== "running") {
  const liveFile = join(process.env.CLEF_HOME, "state", "live", `${entry.sessionId}.json`), live = JSON.parse(readFileSync(liveFile, "utf8"));
  writeFileSync(liveFile, JSON.stringify({ ...live, updatedAtMs: index.sessions[entry.sessionId].updatedAtMs }));
}

const chromePath = process.env.CLEF_TEST_CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync(chromePath)) throw new Error("Chrome is required: set CLEF_TEST_CHROME_BIN");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reservation = createServer();
await new Promise((r) => reservation.listen(0, "127.0.0.1", r));
const port = reservation.address().port;
await new Promise((r) => reservation.close(r));
process.env.AGENT_BRIDGE_PORT = String(port);
const { server } = await import("../monitor/server.mjs");
await new Promise((r) => server.listen(port, "127.0.0.1", r));
const profile = mkdtempSync(join(tmpdir(), "clef-readme-chrome-"));
const chrome = spawn(chromePath, ["--headless=new", "--use-mock-keychain", "--password-store=basic", "--no-sandbox", "--disable-gpu", "--no-first-run",
  "--no-default-browser-check", "--disable-background-networking", "--hide-scrollbars", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HOME: chromeHome } });
const activePort = join(profile, "DevToolsActivePort");
for (let i = 0; i < 200 && !existsSync(activePort); i++) await sleep(100);
const debugPort = Number(readFileSync(activePort, "utf8").split("\n")[0]);
const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
const socket = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl);
await new Promise((ok, fail) => { socket.addEventListener("open", ok, { once: true }); socket.addEventListener("error", fail, { once: true }); });
let counter = 0; const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data); const waiter = message.id && pending.get(message.id);
  if (waiter) { pending.delete(message.id); message.error ? waiter.reject(new Error(JSON.stringify(message.error))) : waiter.resolve(message.result); }
});
const cdp = (method, params = {}) => new Promise((ok, fail) => { const id = ++counter; pending.set(id, { resolve: ok, reject: fail }); socket.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => { const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
const waitFor = async (expression, label = expression) => { for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await sleep(150); } throw new Error(`timeout: ${label}`); };
const settle = () => evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,450))))");
const shot = async (name) => {
  await settle();
  const { data } = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64")); console.log(`wrote ${join(OUT, `${name}.png`)}`);
};
const viewport = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
const open = async (query = "") => { await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/${query}` }); await waitFor("typeof window.__agentBridgeSelect === 'function' && Boolean(document.querySelector('[data-source=all]'))", "app ready"); };

// Example transcripts: each CLI acting as the master and delegating through Clef. Neutral terminal styling,
// demo content only; this is an illustration, not a capture of the CLI's own interface.
const escapeHtml = (text) => String(text).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
function cliCard({ cli, accent, lines }) {
  const cell = (text) => Array.isArray(text) ? `<span class="k">${escapeHtml(text[0])}</span>${escapeHtml(text[1])}` : escapeHtml(text);
  const row = ([kind, text, note = ""]) => `<div class="l ${kind}"><span class="t">${cell(text)}</span>${note ? `<span class="n">${escapeHtml(note)}</span>` : ""}</div>`;
  return `<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0}body{width:1200px;padding:50px 60px;background:linear-gradient(135deg,#eef2f7,#e3e8f0);font:15px/1.65 "SF Mono",Menlo,Consolas,monospace}
    .w{border-radius:14px;overflow:hidden;background:#0f141b;box-shadow:0 24px 60px #0f172a33,0 0 0 1px #0f172a1a}
    .bar{height:42px;display:flex;align-items:center;gap:8px;padding:0 16px;background:#18202a;color:#8b98a9;font-size:13px}
    .bar i{width:12px;height:12px;border-radius:50%;background:#3a4553}.bar b{margin-left:10px;color:#c9d3df;font-weight:500}.bar em{margin-left:auto;font-style:normal;color:${accent}}
    .c{padding:22px 28px 26px;color:#c9d3df}.k{display:inline-block;width:170px}.l{display:flex;gap:16px;white-space:pre}.l .n{margin-left:auto;color:#6b7889}
    .user{margin-bottom:10px;padding:8px 12px;border-radius:8px;background:#1b2430;color:#eef3f8}.user .t::before{content:"› ";color:${accent}}
    .call .t{color:${accent}}.call .t::before{content:"● ";}.out{color:#8fa0b3}.out .t::before{content:"  └ "}.say{margin-top:8px;color:#e6ecf2}
    .ok .t{color:#4ade80}.warn .t{color:#fbbf24}.dim{color:#6b7889}.gap{height:10px}</style>
    <div class="w"><div class="bar"><i></i><i></i><i></i><b>${escapeHtml(cli)} · ~/work/acme-storefront</b><em>master · Clef</em></div>
    <div class="c">${lines.map(row).join("")}</div></div>`;
}
const cliCards = {
  "cli-claude": { cli: "Claude Code", accent: "#e8845c", lines: [
    ["user", "用 Clef 让 Codex 实现订单状态机，同时让 Antigravity 做移动端结账页回归"],
    ["call", 'clef.agent_start  provider: "codex"  label: "实现订单状态机与幂等扣款"'],
    ["out", "session 0a1b…0004 · 已在后台启动", "workspace-write"],
    ["call", 'clef.agent_start  provider: "antigravity"  label: "移动端结账页视觉回归"'],
    ["out", "session 0a1b…0006 · 已在后台启动", "read-only"],
    ["call", "Bash (background)  node core/wait.mjs 0a1b…0004 0a1b…0006"],
    ["out", "0 token 等待中，完成后自动唤醒"],
    ["say", "两个子会话已在后台运行，结果就绪后我会继续。"],
    ["gap", ""],
    ["ok", ["✓ Codex", "新增 OrderStateMachine，48 项测试通过"], "12m · 64K tokens"],
    ["warn", ["? Antigravity", "旧版优惠券接口仍有 3% 流量，是否保留兼容层？"], "待确认"],
  ] },
  "cli-codex": { cli: "Codex", accent: "#8b9cff", lines: [
    ["user", "实现完成了，请让 Claude Code 审查支付回调的幂等处理"],
    ["call", 'clef.agent_review  provider: "claude"  model_profile: "深度"'],
    ["out", "审查完成 · 3m 12s · 31K tokens"],
    ["say", "Claude Code 发现 2 处问题："],
    ["dim", "  1. 回调重放缺少去重表，重复通知会再次扣款"],
    ["dim", "  2. 退款路径未校验订单当前状态"],
    ["call", "apply_patch  payments/callback.ts  orders/refund.ts"],
    ["call", "npm test -- payments"],
    ["out", "Tests: 52 passed, 52 total"],
    ["call", 'clef.agent_reply  session: 0a1b…0003  "已按意见修复，请复核"'],
    ["ok", "✓ 复核通过，可以合并", "2m 05s"],
  ] },
  "cli-antigravity": { cli: "Antigravity", accent: "#5fb2ff", lines: [
    ["user", "把结账 E2E 测试拆成三条路径并行补齐"],
    ["call", "clef.agent_batch  3 tasks  max_parallel: 3"],
    ["out", ["下单主路径", "Acme Gateway · OpenCode"], "运行中"],
    ["out", ["支付失败重试", "Codex"], "运行中"],
    ["out", ["优惠券叠加", "Claude Code"], "工作区冲突 → 独立工作树"],
    ["call", "clef.agent_wait  batch b-7f3e"],
    ["out", "0 token 阻塞等待…"],
    ["gap", ""],
    ["ok", "✓ 3/3 完成 · 新增 21 个用例，全部通过", "14m · 96K tokens"],
    ["call", "clef.agent_merge_worktree  session: 0a1b…0019  confirm: true"],
    ["ok", "✓ 已合并回 main（--no-ff），工作树已清理"],
  ] },
};

try {
  mkdirSync(OUT, { recursive: true });
  await cdp("Page.enable"); await cdp("Runtime.enable");
  await viewport(1440, 900);

  // Hub: the current collaboration round of the master session.
  await open(`?sessionId=${masterId}`);
  await waitFor("document.querySelector('#detail-workspace-tabs [data-workspace-view=hub]')", "hub tab");
  await evaluate("document.querySelector('#detail-workspace-tabs [data-workspace-view=hub]').click()");
  await waitFor("document.querySelectorAll('.vr-node').length===5 && document.querySelector('.vr-stage')?.style.transform", "hub drawn");
  await evaluate("document.querySelector('.vr-node[data-state=running]')?.click()");
  await shot("hub");

  // Live split view of the running sessions.
  await evaluate("document.querySelector('#detail-workspace-tabs [data-workspace-view=live]')?.click()");
  await waitFor("document.querySelectorAll('.live-pane, .live-card, [data-live-session]').length>=2", "live panes");
  await shot("live");

  // New chat: executor picker with local CLIs and an API provider.
  await evaluate("document.getElementById('btn-new-session').click()");
  await waitFor("document.querySelector('[data-new-menu=provider]')", "new chat");
  await evaluate("document.querySelector('[data-new-menu=provider]').click()");
  await sleep(300);
  await shot("new-chat");

  // Dark appearance of the hub.
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await open(`?sessionId=${masterId}`);
  await waitFor("document.querySelector('#detail-workspace-tabs [data-workspace-view=hub]')", "hub tab");
  await evaluate("document.querySelector('#detail-workspace-tabs [data-workspace-view=hub]').click()");
  await waitFor("document.querySelectorAll('.vr-node').length===5 && document.querySelector('.vr-stage')?.style.transform", "hub drawn");
  await shot("hub-dark");

  // CLI example transcripts.
  await cdp("Emulation.setEmulatedMedia", { features: [] });
  await viewport(1200, 660);
  for (const [name, card] of Object.entries(cliCards)) {
    await cdp("Page.navigate", { url: `data:text/html;base64,${Buffer.from(cliCard(card)).toString("base64")}` });
    await waitFor("document.readyState==='complete' && Boolean(document.querySelector('.w'))", name);
    await viewport(1200, await evaluate("Math.ceil(document.body.getBoundingClientRect().height)"));
    await shot(name);
  }
} finally {
  socket.close(); chrome.kill(); server.close();
  for (const worker of workers) worker.kill();
  rmSync(demoRoot, { recursive: true, force: true }); rmSync(profile, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
}
