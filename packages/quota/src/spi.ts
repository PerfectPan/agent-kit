/** Interfaces and shared helpers for provider quota implementations. */
export {
  clampPercent,
  parseQuotaJson,
  type QuotaBalance,
  type QuotaBalanceUnit,
  type QuotaCredentials,
  type QuotaError,
  type QuotaReadOptions,
  type QuotaReading,
  type QuotaRegion,
  type QuotaSource,
  type QuotaUnit,
  type QuotaWindow
} from "./lib/quota.js";
export { type QuotaAdapter, type QuotaPlatform, type QuotaServiceTable } from "./infra/read-quota.js";
export { QuotaAbortedError, raceAbort, withQuotaDeadline } from "./infra/deadline.js";
export { findExecutableCandidates, isEaccesError } from "./infra/executable.js";
export { DEFAULT_QUOTA_TIMEOUT_MS } from "./infra/http.js";
