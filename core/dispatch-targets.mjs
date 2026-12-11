import { getDescriptor, PROVIDER_IDS, normalizeProvider } from "../adapters/index.mjs";
import { AGENT_SKILL_MARKER } from "./store-base.mjs";
export { AGENT_SKILL_MARKER };

export function dispatchTargets(settings) {
  const ids = PROVIDER_IDS.filter((id) => settings.providers[id]?.enabled);
  return [
    ...ids.map((name) => ({ name, label: `${name}（执行端 · ${getDescriptor(name).label}）` })),
    ...settings.customProviders.filter((p) => p.enabled !== false && p.runMode !== "direct" && ids.includes(p.defaultDriver) && p.name && !normalizeProvider(p.name))
      .map((p) => ({ name: p.name, label: `${p.name}（服务商代理端 · ${getDescriptor(p.defaultDriver).label} 驱动）` })),
  ];
}

export function dispatchInstructions(settings) {
  return `可派发：${dispatchTargets(settings).map((t) => t.label).join("、") || "无，请先在 Clef 设置中启用执行端"}。\n用户说“调用 / 让 / 用 / 问 <名称>”时，直接调用 agent_start，provider 填该名称；不要在 shell 里找同名命令，也不要用原生子代理代替。失败如实报告。`;
}

export function renderAgentSkill(settings) {
  return `---\nname: agent\ndescription: 用户要求调用、让、用、问某个执行端或服务商代理端时，通过 Clef MCP 派发任务。\n---\n\n${AGENT_SKILL_MARKER}\n# Clef 任务派发\n\n${dispatchInstructions(settings)}\n\n默认每个需求只开一个子会话；明确点名当前同名执行端也交给 Clef。不要先查找同名命令或改用其他执行端。\n同一需求的派发与续接使用相同 run_id。已提供主会话身份时直接派发，不另查身份。\n派发后按工具返回的等待方式等待，不循环轮询。需要续接时使用 agent_reply。\n高风险或不可逆操作停下问用户；失败如实说明，不绕过 Clef。\n`;
}
