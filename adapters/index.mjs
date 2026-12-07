import { readdirSync } from "node:fs";

const files = readdirSync(new URL(".", import.meta.url)).filter((name) => name.endsWith(".mjs") && name !== "index.mjs").sort();
const adapters = (await Promise.all(files.map((name) => import(new URL(name, import.meta.url)))))
  .filter((adapter) => adapter.descriptor)
  .sort((a, b) => (a.descriptor.order ?? Number.MAX_SAFE_INTEGER) - (b.descriptor.order ?? Number.MAX_SAFE_INTEGER) || a.descriptor.id.localeCompare(b.descriptor.id));
export const PROVIDER_IDS = adapters.map(({ descriptor }) => descriptor.id);
export const ADAPTERS = Object.fromEntries(adapters.flatMap((adapter) =>
  [adapter.descriptor.id, ...adapter.descriptor.aliases].map((id) => [id, adapter])));
export const PROVIDER_CATALOG = Object.fromEntries(adapters.map(({ descriptor }) =>
  [descriptor.id, { label: descriptor.label, ...descriptor.catalog }]));

export function visibleProviderIds(settings = {}) {
  return PROVIDER_IDS.filter((id) => !getDescriptor(id).experimental || settings.experimentalProviders === true);
}

export function normalizeProvider(name) {
  const key = String(name || "").trim().toLowerCase();
  return Object.hasOwn(ADAPTERS, key) ? ADAPTERS[key].descriptor.id : "";
}

export function getDescriptor(provider) {
  return getAdapter(provider)?.descriptor || null;
}

export function driversForProtocol(protocol) {
  return PROVIDER_IDS.filter((id) => getDescriptor(id).customProtocols.includes(protocol));
}

export function getAdapter(provider) {
  const norm = normalizeProvider(provider);
  return norm ? ADAPTERS[norm] : null;
}
