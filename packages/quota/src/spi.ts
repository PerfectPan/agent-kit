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
} from "./domain/quota/value-objects/quota.js";
export { type QuotaAdapter, type QuotaPlatform, type QuotaServiceTable } from "./application/spi.js";
export { QuotaAbortedError, raceAbort, withQuotaDeadline } from "./application/services/deadline.js";
export { findExecutable, findExecutableCandidates, isEaccesError } from "./application/services/executable.js";
export { DEFAULT_QUOTA_TIMEOUT_MS } from "./application/services/http.js";
