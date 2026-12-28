export type QuotaUnit = "tokens" | "requests" | "credits" | "USD";

export type QuotaBalanceUnit = "CNY" | "USD" | "credits";

export type QuotaSource = "live" | "log";

export type QuotaRegion = "cn" | "global";

export interface QuotaWindow {
  readonly id: string;
  readonly label: string;
  readonly group?: string;
  readonly windowSeconds: number | null;
  readonly remainingPercent: number | null;
  readonly usedPercent: number | null;
  readonly remaining?: number;
  readonly limit?: number;
  readonly used?: number;
  readonly unit?: QuotaUnit;
  /** Epoch milliseconds when this window resets, or null if unknown. */
  readonly resetsAtMs: number | null;
}

export interface QuotaBalance {
  readonly id: string;
  readonly unit: QuotaBalanceUnit;
  readonly available: boolean;
  readonly unlimited: boolean;
  readonly remaining: number | null;
  readonly granted?: number;
  readonly toppedUp?: number;
  readonly limit?: number;
}

export interface QuotaReading {
  readonly provider: string;
  /**
   * Raw upstream account identifier (e.g. an account UUID, user id, or signed-in email) when reported by an OAuth
   * CLI. Callers must hash or redact this before persisting or uploading.
   */
  readonly accountId?: string;
  readonly plan?: string;
  /** Epoch milliseconds when the reading was actually observed (live query time, or log event time on fallback). */
  readonly observedAtMs: number;
  readonly source: QuotaSource;
  readonly windows: readonly QuotaWindow[];
  readonly balances: readonly QuotaBalance[];
}

export type QuotaError =
  | { readonly _tag: "QuotaProviderUnsupported"; readonly provider: string }
  | { readonly _tag: "QuotaNotConfigured"; readonly provider: string; readonly reason: string }
  | { readonly _tag: "QuotaUnauthenticated"; readonly provider: string; readonly message: string }
  | { readonly _tag: "QuotaAccountUnsupported"; readonly provider: string; readonly reason: string }
  | { readonly _tag: "QuotaRateLimited"; readonly provider: string; readonly message: string }
  | { readonly _tag: "QuotaTimeout"; readonly provider: string; readonly timeoutMs: number }
  | { readonly _tag: "QuotaUnavailable"; readonly provider: string; readonly message: string }
  | { readonly _tag: "QuotaInvalidResponse"; readonly provider: string; readonly message: string };

export interface QuotaCredentials {
  readonly apiKey?: string;
  readonly region?: QuotaRegion;
  readonly baseUrl?: string;
  readonly home?: string;
}

export interface QuotaReadOptions {
  readonly credentials?: QuotaCredentials;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly allowLogFallback?: boolean;
}

/** Clamps a finite percentage into [0, 100]; returns null for non-finite values. */
export function clampPercent(value: number): number | null {
  if (!Number.isFinite(value)) {
    return null;
  }
  return Math.min(100, Math.max(0, value));
}

/** Parses a JSON string into an unknown value, returning `QuotaInvalidResponse` on malformed JSON. */
export function parseQuotaJson(
  provider: string,
  body: string
): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: QuotaError } {
  try {
    return { ok: true, value: JSON.parse(body) as unknown };
  } catch {
    return {
      ok: false,
      error: { _tag: "QuotaInvalidResponse", provider, message: "response body is not valid JSON" }
    };
  }
}

/** Parses a JSON string and validates it with a `zod/mini` schema-like safeParse function. */
export function parseQuotaPayload<T>(
  provider: string,
  body: string,
  safeParse: (value: unknown) => { readonly success: true; readonly data: T } | { readonly success: false },
  mismatchMessage: string
): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: QuotaError } {
  const json = parseQuotaJson(provider, body);
  if (!json.ok) {
    return json;
  }
  const parsed = safeParse(json.value);
  if (!parsed.success) {
    return { ok: false, error: { _tag: "QuotaInvalidResponse", provider, message: mismatchMessage } };
  }
  return { ok: true, value: parsed.data };
}
