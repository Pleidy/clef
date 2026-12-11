import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { getAdapter } from "../adapters/index.mjs";
import { prepareWorkerCommand } from "./launch-context.mjs";
import { requestDirect } from "./direct-api.mjs";
import { probeTimedOut } from "./shell.mjs";
import { ensureDirs, readSettings, STATE_DIR } from "./store.mjs";

const run = promisify(execFile);
export async function testProviderConnection(config) {
  const profile = config.modelProfiles?.find((p) => p.id === "default") || config.standard || {};
  const startedAtMs = Date.now(), model = profile.model || (typeof config.models?.[0] === "string" ? config.models[0] : config.models?.[0]?.id);
  if (!model) throw new Error("请先填写默认模型");
  try {
    if (config.runMode === "direct") {
      const reply = await requestDirect(config, [{ role: "user", content: "Reply OK." }], { model, effort: profile.effort, maxTokens: 32, signal: AbortSignal.timeout(30_000) });
      if (!reply.text.trim()) throw new Error("模型服务返回了空回复");
    } else {
      ensureDirs();
      const settings = readSettings(), provider = config.defaultDriver, adapter = getAdapter(provider);
      if (!adapter || !settings.providers[provider]?.enabled) throw new Error("请选择已启用的兼容 CLI");
      const testConfig = { ...config, id: `test-${randomUUID()}` };
      const job = { provider, mode: "new", role: "worker", customProviderId: testConfig.id, cwd: STATE_DIR,
        permissionMode: "read-only", readOnly: true, model, effort: profile.effort || "", allowMcp: [],
        prompt: "只回复 OK，不读取文件，不执行命令。" };
      const { cmdSpec, childEnv } = await prepareWorkerCommand(adapter, job, {
        settingsReader: () => ({ ...settings, customProviders: [testConfig] }), checkSettingsMode: () => {},
      });
      const execution = run(cmdSpec.bin, cmdSpec.args, { env: childEnv, cwd: cmdSpec.cwd, timeout: 30_000, maxBuffer: 512 * 1024 });
      execution.child.stdin?.on("error", () => {});
      execution.child.stdin?.end(cmdSpec.stdinText ?? "");
      // A CLI can emit its structured upstream error and then exit nonzero.
      const result = await execution.catch(error => ({
        stdout: error.stdout || "", failed: true,
        error: error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "CLI 测试输出过大" : probeTimedOut(error) ? "CLI 测试超时，30 秒内未收到完整回复" : "",
      }));
      const ctx = { seenResultEvent: false, isError: false, errorMessage: "", finalMessage: "", lastMessage: "", deniedActions: [] };
      for (const line of result.stdout.split("\n")) {
        let frame;
        try { frame = JSON.parse(line); } catch { continue; }
        if (!frame || typeof frame !== "object" || Array.isArray(frame)) continue;
        adapter.parseStreamLine(frame, ctx);
      }
      const hasReply = Boolean((ctx.finalMessage || ctx.lastMessage)?.trim());
      const ended = provider === "claude" ? ctx.turnCompleted : adapter.descriptor.successRule !== "resultEvent" || ctx.seenResultEvent;
      if (result.failed || ctx.isError || ctx.errorMessage || !ended || !hasReply) {
        return { ok: false, model, durationMs: Date.now() - startedAtMs, testedAtMs: Date.now(),
          error: ctx.providerError || result.error || "CLI 未返回成功的模型回复，请检查服务地址、认证方式与模型 ID" };
      }
    }
    return { ok: true, model, runMode: config.runMode || "cli", durationMs: Date.now() - startedAtMs, message: config.runMode === "direct" ? "直接 API 请求成功" : `${config.defaultDriver} CLI 请求成功`, testedAtMs: Date.now() };
  } catch (error) {
    // CLI stderr and remote bodies may contain credentials; never return them.
    return { ok: false, model, durationMs: Date.now() - startedAtMs, testedAtMs: Date.now(),
      error: config.runMode === "direct" ? String(error.message).split(config.apiKey || "\0").join("[REDACTED]") : "CLI 连接测试失败，请检查执行端、模型、API Key 与服务地址" };
  }
}
