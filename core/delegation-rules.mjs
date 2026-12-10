/** Clef-owned conversation instructions and the targets used by @ delegation. */
import { getDescriptor, PROVIDER_IDS } from "../adapters/index.mjs";
import { profileAliasKey } from "./model-profiles.mjs";
import { resolveProviderSelection } from "./provider-selection.mjs";

export function delegationTargets(settings) {
  return [
    ...PROVIDER_IDS.filter(id => settings.providers[id]?.enabled).map(provider => ({ provider, customProviderId: "", name: getDescriptor(provider).label, token: provider })),
    ...settings.customProviders.filter(p => p.enabled !== false && p.runMode !== "direct").flatMap(p => {
      const { provider } = resolveProviderSelection({ customProviderId: p.id }, { settings });
      return provider ? [{ provider, customProviderId: p.id, name: p.name, token: p.name }] : [];
    }),
  ];
}

export function delegationMention(text, settings, selected) {
  const targets = delegationTargets(settings), source = String(text || "").trimStart();
  if (selected) {
    const target = targets.find(t => selected.customProviderId ? t.customProviderId === selected.customProviderId : !t.customProviderId && t.provider === selected.provider);
    if (!target) throw Error(`找不到已启用的执行端。可用：${targets.map(t => t.name).join("、")}`);
    const prefix = [target.token, target.name].find(alias => source.slice(1,alias.length+1).toLowerCase() === alias.toLowerCase() && /\s/.test(source[alias.length+1] || " "));
    return { target, prompt: source.startsWith("@") && prefix ? source.slice(prefix.length+1).replace(/^\s+/, "") : String(text || "") };
  }
  if (!source.startsWith("@")) return null;
  const candidates = targets.flatMap(target => [...new Set([target.token, target.name, ...(target.provider === "antigravity" && !target.customProviderId ? ["agy"] : [])])]
    .filter(Boolean).map(alias => ({ target, alias })));
  const matches = candidates.filter(({ alias }) => source.slice(1, 1 + alias.length).toLowerCase() === alias.toLowerCase() && /\s/.test(source[1 + alias.length] || " "))
    .sort((a,b) => b.alias.length - a.alias.length || Boolean(a.target.customProviderId) - Boolean(b.target.customProviderId));
  if (!matches.length) return null;
  const first = matches[0], conflicts = matches.filter(m => profileAliasKey(m.alias) === profileAliasKey(first.alias) && Boolean(m.target.customProviderId) === Boolean(first.target.customProviderId));
  if (new Set(conflicts.map(m => m.target.customProviderId || m.target.provider)).size > 1) throw Error(`代理端名称重复：${conflicts.map(m => `${m.target.name}（${m.target.customProviderId}）`).join("、")}`);
  return { target: first.target, prompt: source.slice(first.alias.length + 1).replace(/^\s+/, "") };
}

export function clefConversationRules({ role = "worker", provider, model = "", customProviderId = "" }, settings) {
  if (role !== "master") return "[Clef 子会话规则]\n作为子会话：自己干活，不再开子会话，除非任务要求。不要原样转派收到的任务；原话中的执行端点名是交给你做。失败如实说明，不用 shell CLI 或原生子代理绕过 Clef。";
  const proxy = settings.customProviders.find(p => p.id === customProviderId), profile = settings.providers[provider] || {};
  const login = proxy ? `${proxy.name} 代理端 / API Key` : profile.authMode === "oauth" ? "官方登录" : "本机 CLI 登录/配置";
  const available = delegationTargets(settings).map(t => t.customProviderId ? `${t.name}（${t.provider} 驱动）` : t.token).join("、");
  return [
    "[Clef 主会话规则]",
    `当前执行端：${getDescriptor(provider)?.label || provider}；登录方式：${login}；模型：${model || "执行端默认"}。`,
    `已启用执行端：${available || "无"}。`,
    "用户说「调用/让/叫/用/交给/派 <执行端>」「开个子会话」「让另一个 agent」或点名做事即委派。同名点名也必须开子会话，按设置默认登录/模型启动。",
    "立即 clef.agent_start，prompt 原样转交完整原话，不改写，不得删去「让 <执行端>」前缀或只取任务部分；不先加载技能、不读文件、不查环境（身份已由 Clef 提供）。",
    "只调一次 clef.agent_wait 阻塞等待，不轮询；简洁汇报附入口。失败如实说明，禁止 shell CLI（opencode run/codex exec/claude -p）、原生子代理及其他绕路。",
    "权限：请求批准问联网/外部写入/风险；帮我批准仅问风险；完全访问不问。子档用设置默认，不继承主档；明确要求更高档位才传 permission_mode，由 Clef 弹确认卡。",
  ].join("\n");
}
