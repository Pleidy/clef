import { getDescriptor } from "../adapters/index.mjs";
export { addUsage } from "./usage-math.mjs";

export function normalizeUsage(provider, raw) {
  return getDescriptor(provider)?.normalizeUsage?.(raw) ?? null;
}
