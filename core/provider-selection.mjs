import { driversForProtocol, getDescriptor, normalizeProvider, visibleProviderIds } from "../adapters/index.mjs";
import { profileAliasKey } from "./model-profiles.mjs";

const proxyLabel = (proxy) => `${proxy.name}（${proxy.runMode === "direct" ? "直接 API" : `${getDescriptor(proxy.defaultDriver)?.label || proxy.defaultDriver} 驱动`}）`;
const availableProxies = (settings) => `可用代理端：${settings.customProviders.filter((p) => p.enabled !== false).map(proxyLabel).join("、") || "无"}`;

function findProxy(value, settings, preferId = true) {
  if (typeof value !== "string") throw new Error("customProviderId 必须是已保存代理端的 id 或名称，或空字符串");
  const byId = preferId && settings.customProviders.find((p) => p.id === value);
  if (byId) return byId;
  const matches = settings.customProviders.filter((p) => profileAliasKey(p.name) === profileAliasKey(value));
  if (matches.length > 1) throw new Error(`代理端名称「${value}」重复；冲突项：${matches.map((p) => `${proxyLabel(p)} [id: ${p.id}]`).join("、")}；请使用 id 指定；${availableProxies(settings)}`);
  if (!matches.length) throw new Error(`找不到已保存的代理端「${value}」（customProviderId）；${availableProxies(settings)}`);
  return matches[0];
}

/** All entry points share id-first proxy lookup and official-driver-first provider lookup. */
export function resolveProviderSelection(input, { settings, existing = null, allowDisabled = Boolean(existing) }) {
  const official = normalizeProvider(input.provider);
  const namedProxy = input.provider && !official ? findProxy(input.provider, settings, false) : null;
  const identifier = input.customProviderId !== undefined ? input.customProviderId : namedProxy?.id ?? existing?.customProviderId ?? "";
  const custom = identifier === "" ? null : findProxy(identifier, settings);
  if (!allowDisabled && custom?.enabled === false) throw new Error(`服务商代理端「${custom.name}」尚未启用；${availableProxies(settings)}`);
  const enabled = visibleProviderIds(settings);
  const candidates = custom ? driversForProtocol(custom.protocol).filter((id) => enabled.includes(id)) : enabled;
  const provider = normalizeProvider(official || namedProxy?.defaultDriver || existing?.provider ||
    (custom && candidates.includes(custom.defaultDriver) ? custom.defaultDriver : candidates[0]));
  return { provider, custom, customProviderId: custom?.id || "" };
}
