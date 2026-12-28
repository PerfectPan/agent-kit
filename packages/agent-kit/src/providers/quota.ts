import { agyQuota } from "@rivus/agent-kit-provider-agy/quota";
import { codexQuota } from "@rivus/agent-kit-provider-codex/quota";
import {
  deepSeekQuotaAdapter,
  zhipuQuotaAdapter,
  type QuotaAdapter,
  type QuotaServiceTable
} from "@rivus/agent-kit-quota/public";

const builtinQuotaMap: Readonly<Record<"agy" | "codex" | "deepseek" | "zhipu", QuotaAdapter>> = {
  agy: agyQuota,
  codex: codexQuota,
  deepseek: deepSeekQuotaAdapter,
  zhipu: zhipuQuotaAdapter
};

export const builtinQuotaProviders: readonly QuotaAdapter[] = Object.values(builtinQuotaMap);

export function quotaTable(adapters?: readonly QuotaAdapter[]): QuotaServiceTable {
  if (adapters === undefined || adapters.length === 0) {
    return builtinQuotaMap;
  }
  const entries = [
    ...Object.entries(builtinQuotaMap),
    ...adapters.map((adapter) => [adapter.provider, adapter] as const)
  ];
  return Object.fromEntries(entries);
}
