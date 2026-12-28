import { definedFields, ok, type Result } from "@rivus/agent-kit-catalog/public";
import * as z from "zod/mini";

import {
  parseQuotaPayload,
  type QuotaBalance,
  type QuotaError,
  type QuotaReadOptions,
  type QuotaReading
} from "./quota.js";

const DEEPSEEK_BASE_URL = "https://api.deepseek.com";

export const DEEPSEEK_QUOTA_ID = "deepseek";

const DecimalString = z.string().check(z.regex(/^-?\d+(?:\.\d+)?$/));

const DeepSeekBalanceInfo = z.looseObject({
  currency: z.enum(["CNY", "USD"]),
  total_balance: DecimalString,
  granted_balance: z.optional(DecimalString),
  topped_up_balance: z.optional(DecimalString)
});

const DeepSeekBalanceResponse = z.looseObject({
  is_available: z.boolean(),
  balance_infos: z.array(DeepSeekBalanceInfo)
});

function parseDecimal(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function deepSeekEndpoint(options?: QuotaReadOptions): string {
  const override = options?.credentials?.baseUrl;
  const base = override !== undefined && override !== "" ? override.replace(/\/+$/, "") : DEEPSEEK_BASE_URL;
  return base.endsWith("/user/balance") ? base : `${base}/user/balance`;
}

/** Parses a DeepSeek `GET /user/balance` JSON response. */
export function parseDeepSeekBalanceResponse(
  provider: string,
  body: string,
  observedAtMs: number
): Result<QuotaReading, QuotaError> {
  const parsed = parseQuotaPayload(provider, body, DeepSeekBalanceResponse, "response does not match balance schema");
  if (!parsed.ok) {
    return parsed;
  }
  const balances: QuotaBalance[] = parsed.value.balance_infos.map((info) => {
    const remaining = parseDecimal(info.total_balance) ?? null;
    const granted = parseDecimal(info.granted_balance);
    const toppedUp = parseDecimal(info.topped_up_balance);
    return definedFields({
      id: info.currency,
      unit: info.currency,
      available: parsed.value.is_available,
      unlimited: false,
      remaining,
      granted,
      toppedUp
    });
  });
  return ok({
    provider,
    observedAtMs,
    source: "live",
    windows: [],
    balances
  });
}
