import {
  readQuota as contextReadQuota,
  type QuotaAdapter,
  type QuotaPlatform,
  type QuotaReadOptions
} from "@rivus/agent-kit-quota/public";

import { builtinQuotaProviders, quotaTable } from "./providers/quota.js";

export { builtinQuotaProviders };
export type {
  QuotaAdapter,
  QuotaBalance,
  QuotaBalanceUnit,
  QuotaCredentials,
  QuotaError,
  QuotaPlatform,
  QuotaReadOptions,
  QuotaReading,
  QuotaRegion,
  QuotaSource,
  QuotaUnit,
  QuotaWindow
} from "@rivus/agent-kit-quota/public";

export type BuiltinQuotaProviderId = "agy" | "codex" | "deepseek" | "zhipu";
export type QuotaProviderId = BuiltinQuotaProviderId | (string & {});

export type ReadQuotaOptions = QuotaReadOptions & {
  readonly providers?: readonly QuotaAdapter[];
};

export function readQuota(
  platform: QuotaPlatform,
  provider: QuotaProviderId,
  options?: ReadQuotaOptions
): ReturnType<typeof contextReadQuota> {
  const { providers, ...readOptions } = options ?? {};
  return contextReadQuota(platform, provider, quotaTable(providers), readOptions);
}
