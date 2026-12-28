import { err, type Result } from "@rivus/agent-kit-catalog/public";

import type { QuotaError, QuotaReadOptions, QuotaReading } from "../../domain/quota/value-objects/quota.js";
import type { QuotaPlatform, QuotaServiceTable } from "../spi.js";

/** Reads quota or balance data for `provider` using the supplied service table. */
export async function readQuota(
  platform: QuotaPlatform,
  provider: string,
  table: QuotaServiceTable,
  options?: QuotaReadOptions
): Promise<Result<QuotaReading, QuotaError>> {
  const adapter = Object.hasOwn(table, provider) ? table[provider] : undefined;
  if (adapter === undefined) {
    return err({ _tag: "QuotaProviderUnsupported", provider });
  }
  return adapter.read(platform, options);
}
