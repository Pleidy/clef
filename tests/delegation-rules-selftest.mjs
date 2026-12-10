#!/usr/bin/env node
/** P2 instruction channels and target discovery; no monitor or model required. */
import assert from "node:assert/strict";
import os from "node:os";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient } from "./fixtures/mcp-client.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-p2-rules-"));
os.homedir = () => root;
syncBuiltinESMExports();
Object.assign(process.env, {
  HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, "codex"),
  CLEF_CODEX_HOME: join(root, "codex"), BRIDGE_CODEX_HOME: join(root, "codex"),
  CLAUDE_CONFIG_DIR: join(root, "claude"), CLEF_SESSION_HOST: "", CLEF_HOST_GENERATION: "",
  CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", CLEF_UPDATER_DISABLED: "1",
});
installFakeClis(root);
const store = await import("../core/store.mjs");
const { buildEffectivePrompt } = await import("../core/runner.mjs");
const { clefConversationRules, delegationTargets, delegationMention } = await import("../core/delegation-rules.mjs");
const { NativeTransport, persistentCommand } = await import("../core/session-protocols.mjs");
const { getAdapter } = await import("../adapters/index.mjs");
const providers = ["codex", "claude", "opencode", "antigravity", "pi", "dsh"];
store.writeSettings({
  providers: Object.fromEntries(providers.map(id => [id, { enabled: true, permissionMode: "ask" }])),
  customProviders: [{ id: "proxy", name: "ocgo", protocol: "openai-responses", baseUrl: "https://fixture.invalid", apiKey: "fixture-secret-p2", defaultDriver: "codex", models: [{ id: "deepseek-v4.1-flash" }] }],
});
const settings = store.readSettings();
const rules = clefConversationRules({ role: "master", provider: "codex", customProviderId: "proxy", model: "deepseek-v4.1-flash" }, settings);
assert.equal(Array.from(rules).length, 503);
for (const key of ["调用/让/叫/用/交给/派", "开个子会话", "让另一个 agent", "同名点名也必须开子会话", "prompt 原样转交完整原话", "不得删去「让 <执行端>」前缀或只取任务部分", "不先加载技能、不读文件、不查环境", "只调一次 clef.agent_wait", "禁止 shell CLI", "permission_mode", "ocgo", "API Key", "deepseek-v4.1-flash"]) assert(rules.includes(key), key);
assert(!rules.includes("fixture-secret-p2"));
const childRules = clefConversationRules({ role: "worker", provider: "codex" }, settings);
assert(childRules.includes("作为子会话：自己干活，不再开子会话，除非任务要求"));
assert(!childRules.includes("[Clef 主会话规则]"));
const out = join(store.APP_ROOT, "docs/design/delegation-p2");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "master-rules.txt"), rules + "\n");
writeFileSync(join(out, "child-rules.txt"), childRules + "\n");
console.log("PASS P2 rules: locked 503-character example, identity/targets/verbatim and same-name delegation, one wait, child version, no credentials");

for (const provider of providers) {
  for (const role of ["master", "worker"]) {
    const text = clefConversationRules({ provider, role }, settings);
    const spec = getAdapter(provider).buildCommand({ provider, role, cwd: root, prompt: "original", clefInstructions: text, selfContainedMcp: true, sessionId: "fixture" });
    if (provider === "codex") {
      const flag = spec.args.find(a => a.startsWith("developer_instructions="));
      assert.equal(JSON.parse(flag.slice("developer_instructions=".length)), text);
      assert(!persistentCommand(provider, spec, root, { role }).args.some(a => a.startsWith("developer_instructions=")));
    } else if (provider === "claude") assert.equal(spec.args[spec.args.indexOf("--append-system-prompt") + 1], text);
    const first = buildEffectivePrompt("original", { isNew: true, role, provider, clefInstructions: text });
    const next = buildEffectivePrompt("followup", { isNew: false, role, provider, clefInstructions: text });
    assert.equal(first.includes(text), !["codex", "claude"].includes(provider));
    assert(!next.includes(text));
    if (role === "worker") assert(!first.includes("确有不同的子任务时可使用 clef MCP 向下派发"));
  }
}
for (const mode of ["new", "resume", "fork"]) {
  const calls = [], stub = {
    provider: "codex", write: async () => {}, emit() {},
    request: async (method, params) => {
      calls.push({ method, params });
      return method === "initialize" ? { userAgent: "codex-cli/0.173.0", platformOs: "macos", codexHome: root } : { thread: { id: "fixture", status: { type: "idle" } } };
    },
  };
  await NativeTransport.prototype.initialize.call(stub, { cwd: root, mode, nativeSessionId: mode === "new" ? "" : "native-fixture", permissionMode: "ask", clefInstructions: rules });
  assert.equal(calls.at(-1).method, `thread/${mode === "new" ? "start" : mode}`);
  assert.equal(calls.at(-1).params.developerInstructions, rules);
}
console.log("PASS P2 channels: all six master/child variants, Codex developer channel (start/resume/fork), Claude system append, ACP/pi/dsh first prefix only");

assert.equal(delegationTargets(settings).length, 7);
assert.equal(delegationMention("@OPENCODE 写一行\n保留换行", settings).prompt, "写一行\n保留换行");
assert.equal(delegationMention("@agy 写", settings).target.provider, "antigravity");
assert.equal(delegationMention("@ocgo 写", settings).target.customProviderId, "proxy");
assert.equal(delegationMention("普通原文", settings), null);
const disabled = { ...settings, customProviders: settings.customProviders.map(p => ({ ...p, enabled: false })) };
assert(!delegationTargets(disabled).some(t => t.customProviderId));
const duplicate = { ...settings, customProviders: [...settings.customProviders, { ...settings.customProviders[0], id: "proxy2" }] };
assert.throws(() => delegationMention("@ocgo 写", duplicate), /重复/);
assert.equal(delegationMention("@ocgo 写", duplicate, { customProviderId: "proxy2" }).prompt, "写");
assert(!JSON.stringify(delegationTargets(settings)).includes("fixture-secret-p2"));
console.log("PASS P2 targets: enabled CLIs/proxies, exact body, aliases/case, disabled exclusion, duplicate-name explicit selection and no keys");

const client = mcpClient({ CLEF_SESSION_ID: "", CLEF_SESSION_HOST: "", AGENT_BRIDGE_ROLE: "master" });
try {
  const init = await client.request("initialize"), tools = await client.request("tools/list");
  const size = JSON.stringify(tools).length;
  assert(size < 12000, `tools/list ${size}`);
  assert.match(tools.tools.find(t => t.name === "agent_start").description, /直接调用.*原样转交.*不要轮询/);
  assert(init.instructions.includes("同名的执行端，也直接开子会话"));
  assert(!init.instructions.includes("不要调 provider="));
  writeFileSync(join(out, "rule-checks.json"), JSON.stringify({ passed: true, ruleLength: Array.from(rules).length, providers, mcpToolsLength: size }, null, 2) + "\n");
  console.log(`PASS P2 MCP: direct/original/one-wait descriptions, same-name delegation, tools/list ${size} <12000 characters`);
} finally { client.close(); }

const { approveDelegation } = await import("../core/delegation-permissions.mjs");
const { submitSessionCommand } = await import("../core/session-commands.mjs");
const actor = { sessionId: "binary-parent", turnId: "binary-turn" };
store.upsertSessionMeta(actor.sessionId, { provider: "codex", cwd: root, sessionRole: "master", permissionMode: "ask", activeTurnId: actor.turnId });
store.writeLiveState(actor.sessionId, { turnId: actor.turnId, status: "running" });
store.appendEvent(actor.sessionId, { type: "turn_start", turnId: actor.turnId, prompt: "原创确认任务" });
for (const decision of ["once", "deny"]) {
  const options = { provider: "opencode", permissionMode: "full-access", permissionExplicit: true };
  const pending = approveDelegation(options, actor).then(() => true, error => error.message);
  const card = store.readSessionCommands(actor.sessionId).turns[0].approvals.find(a => a.status === "pending");
  assert(card, "a later task must ask again after one-time permission");
  for (const invalid of ["session", "turbo"]) {
    const rejected = await submitSessionCommand({ sessionId: actor.sessionId, type: "approve", approvalId: card.approvalId, decision: invalid }, { waitForDispatch: true });
    assert.equal(rejected.ok, false); assert.match(rejected.error, /允许或拒绝/);
  }
  const response = await submitSessionCommand({ sessionId: actor.sessionId, type: "approve", approvalId: card.approvalId, decision }, { waitForDispatch: true });
  assert(response.ok, response.error);
  assert.equal(await pending, decision === "once" ? true : "用户拒绝了子会话权限提升");
}
console.log("PASS P3 binary confirmation: real command journal accepts allow/deny only, rejects session/turbo, one-time permission never authorizes the next task");
