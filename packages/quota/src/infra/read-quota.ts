import { err, type Result } from "@rivus/agent-kit-catalog/public";
import type { Platform, PlatformProcess } from "@rivus/agent-kit-platform/public";

import type { QuotaError, QuotaReadOptions, QuotaReading } from "../lib/quota.js";

/** The slice of `Platform` quota adapters may use. */
export type QuotaPlatform = Pick<Platform, "clock" | "env" | "fs" | "home" | "os" | "fetch"> & {
  readonly process: {
    readonly run: PlatformProcess["run"];
    readonly spawn?: PlatformProcess["spawn"];
  };
};

/** One provider's quota reader implementation (`quota-v1`). */
export interface QuotaAdapter {
  readonly specificationVersion: "quota-v1";
  readonly provider: string;
  read(platform: QuotaPlatform, options?: QuotaReadOptions): Promise<Result<QuotaReading, QuotaError>>;
}

export type QuotaServiceTable = Readonly<Partial<Record<string, QuotaAdapter>>>;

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
