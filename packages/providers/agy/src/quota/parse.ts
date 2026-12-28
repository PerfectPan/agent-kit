import * as z from "zod/mini";

import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  clampPercent,
  parseQuotaJson,
  type QuotaBalance,
  type QuotaError,
  type QuotaReading,
  type QuotaWindow
} from "@rivus/agent-kit-quota/spi";

import { AGY_ID } from "../facts.js";

const optStr = z.optional(z.nullable(z.string()));
const optNum = z.optional(z.nullable(z.number()));
const optBool = z.optional(z.nullable(z.boolean()));

const AgyBucketSchema = z.looseObject({
  id: optStr,
  bucket_id: optStr,
  bucketId: optStr,
  display_name: optStr,
  displayName: optStr,
  name: optStr,
  window: optStr,
  window_seconds: optNum,
  windowSeconds: optNum,
  remaining_fraction: optNum,
  remainingFraction: optNum,
  remaining_amount: optNum,
  remainingAmount: optNum,
  reset_time: optStr,
  resetTime: optStr,
  reset_in_seconds: optNum,
  resetInSeconds: optNum,
  disabled: optBool
});

const AgyGroupSchema = z.looseObject({
  id: optStr,
  group_name: optStr,
  display_name: optStr,
  displayName: optStr,
  name: optStr,
  buckets: z.optional(z.nullable(z.array(AgyBucketSchema)))
});

const AgyCreditsSchema = z.union([
  z.number(),
  z.looseObject({
    remaining: optNum,
    remaining_credits: optNum,
    available: optBool
  })
]);

const agyIdentityFields = {
  plan: optStr,
  plan_tier: optStr,
  plan_name: optStr,
  user_tier: optStr,
  email: optStr,
  account: optStr
};

const AgyUsageResponse = z.looseObject({
  ...agyIdentityFields,
  groups: z.optional(z.nullable(z.array(AgyGroupSchema))),
  buckets: z.optional(z.nullable(z.array(AgyBucketSchema))),
  credits: z.optional(z.nullable(AgyCreditsSchema)),
  remaining_credits: optNum
});

const AgyCommandEnvelope = z.looseObject({
  status: optStr,
  error: optStr,
  ...agyIdentityFields,
  command: z.optional(
    z.nullable(
      z.looseObject({
        name: optStr,
        data: z.optional(z.unknown())
      })
    )
  )
});

function parseWindowSeconds(raw: z.output<typeof AgyBucketSchema>): number | null {
  const direct = raw.window_seconds ?? raw.windowSeconds ?? undefined;
  if (direct !== undefined && Number.isFinite(direct) && direct > 0) {
    return Math.round(direct);
  }
  const label = raw.window?.toLowerCase();
  if (label === undefined) {
    return null;
  }
  if (label === "5h" || label.includes("5-hour") || label.includes("5 hour")) {
    return 18_000;
  }
  if (label === "weekly" || label === "7d" || label === "week" || label.includes("week")) {
    return 604_800;
  }
  if (label === "daily" || label === "1d" || label === "day") {
    return 86_400;
  }
  return null;
}

function parseResetMs(raw: z.output<typeof AgyBucketSchema>, nowMs: number): number | null {
  const iso = raw.reset_time ?? raw.resetTime ?? undefined;
  if (iso !== undefined && iso !== "") {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  const inSec = raw.reset_in_seconds ?? raw.resetInSeconds ?? undefined;
  if (inSec !== undefined && Number.isFinite(inSec) && inSec >= 0) {
    return nowMs + Math.round(inSec * 1000);
  }
  return null;
}

function shortWindowLabel(windowSeconds: number | null, fallback: string): string {
  if (windowSeconds === 18_000) {
    return "5h";
  }
  if (windowSeconds === 604_800) {
    return "7d";
  }
  if (windowSeconds === 86_400) {
    return "1d";
  }
  return fallback;
}

function firstDefined<T>(...values: readonly (T | null | undefined)[]): T | undefined {
  for (const value of values) {
    if (value !== null && value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function firstNonEmptyString(...values: readonly (string | null | undefined)[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function mapBucket(
  raw: z.output<typeof AgyBucketSchema>,
  group: string | undefined,
  fallbackId: string,
  nowMs: number
): QuotaWindow | undefined {
  if (raw.disabled === true) {
    return undefined;
  }
  const frac = firstDefined(raw.remaining_fraction, raw.remainingFraction);
  const amount = firstDefined(raw.remaining_amount, raw.remainingAmount);
  if (frac === undefined && amount === undefined) {
    return undefined;
  }
  const windowSeconds = parseWindowSeconds(raw);
  const remainingPercent = frac !== undefined ? clampPercent(frac * 100) : null;
  const usedPercent = remainingPercent === null ? null : Math.max(0, Math.min(100, 100 - remainingPercent));
  const rawId = firstNonEmptyString(raw.id, raw.bucket_id, raw.bucketId, fallbackId) ?? fallbackId;
  const id = group !== undefined && !rawId.includes(":") ? `${group}:${rawId}` : rawId;
  const label =
    firstNonEmptyString(raw.display_name, raw.displayName, raw.name) ??
    shortWindowLabel(windowSeconds, firstNonEmptyString(raw.window) ?? rawId);
  const remaining = amount !== undefined && Number.isFinite(amount) ? amount : undefined;
  return definedFields({
    id,
    label,
    group,
    windowSeconds,
    remainingPercent,
    usedPercent,
    remaining,
    unit: remaining === undefined ? undefined : ("credits" as const),
    resetsAtMs: parseResetMs(raw, nowMs)
  });
}

function extractAgyCredits(data: z.output<typeof AgyUsageResponse>): QuotaBalance[] {
  const { credits } = data;
  if (typeof credits === "number" && Number.isFinite(credits)) {
    return [{ id: "credits", unit: "credits", available: credits > 0, unlimited: false, remaining: credits }];
  }
  const creditObj = typeof credits === "object" && credits !== null ? credits : undefined;
  const availableOverride = creditObj?.available ?? undefined;
  const remaining = creditObj?.remaining ?? creditObj?.remaining_credits ?? data.remaining_credits ?? undefined;
  if (remaining === undefined || !Number.isFinite(remaining)) {
    return [];
  }
  return [
    { id: "credits", unit: "credits", available: availableOverride ?? remaining > 0, unlimited: false, remaining }
  ];
}

function extractAgyWindows(data: z.output<typeof AgyUsageResponse>, observedAtMs: number): QuotaWindow[] {
  const windows: QuotaWindow[] = [];
  for (const group of data.groups ?? []) {
    const groupName = firstNonEmptyString(
      group.group_name,
      group.display_name,
      group.displayName,
      group.name,
      group.id
    );
    for (const [index, bucket] of (group.buckets ?? []).entries()) {
      const mapped = mapBucket(bucket, groupName, `bucket-${index}`, observedAtMs);
      if (mapped !== undefined) {
        windows.push(mapped);
      }
    }
  }
  for (const [index, bucket] of (data.buckets ?? []).entries()) {
    const mapped = mapBucket(bucket, undefined, `bucket-${index}`, observedAtMs);
    if (mapped !== undefined) {
      windows.push(mapped);
    }
  }
  return windows;
}

function hasQuotaContainer(data: z.output<typeof AgyUsageResponse>): boolean {
  return [data.groups, data.buckets, data.credits, data.remaining_credits].some(
    (value) => value !== undefined && value !== null
  );
}

const MAX_ERROR_MESSAGE_CHARS = 512;

export function classifyAgyErrorMessage(rawMessage: string, fallbackMessage: string): QuotaError {
  const full = rawMessage.trim();
  const message = full.slice(0, MAX_ERROR_MESSAGE_CHARS) || fallbackMessage;
  if (/sign in|authentication required|not logged in/i.test(full)) {
    return { _tag: "QuotaUnauthenticated", provider: AGY_ID, message };
  }
  if (/gemini api key|not available with a gemini api key|agent platform/i.test(full)) {
    return { _tag: "QuotaAccountUnsupported", provider: AGY_ID, reason: message };
  }
  return { _tag: "QuotaUnavailable", provider: AGY_ID, message };
}

function unwrapAgyEnvelope(
  value: unknown
): Result<{ target: unknown; outer: z.output<typeof AgyCommandEnvelope> | undefined }, QuotaError> {
  const envelope = z.safeParse(AgyCommandEnvelope, value);
  if (!envelope.success) {
    return err({
      _tag: "QuotaInvalidResponse",
      provider: AGY_ID,
      message: "agy usage output does not match expected schema"
    });
  }
  const { status, error, command } = envelope.data;
  if (status !== undefined && status !== null) {
    const normalized = status.trim().toLowerCase();
    if (normalized !== "success" && normalized !== "ok") {
      return err(classifyAgyErrorMessage(error ?? "", `agy usage returned status ${status}`));
    }
  }
  if (command !== undefined && command !== null) {
    if (command.name !== undefined && command.name !== null) {
      const normalized = command.name.trim().toLowerCase();
      if (normalized !== "usage" && normalized !== "quota") {
        return err({ _tag: "QuotaInvalidResponse", provider: AGY_ID, message: "unexpected agy command response" });
      }
    }
    return ok({ target: command.data, outer: envelope.data });
  }
  return ok({ target: value, outer: undefined });
}

/** Parses `agy usage --json` stdout into a normalized `QuotaReading`. */
export function parseAgyUsageOutput(body: string, observedAtMs: number): Result<QuotaReading, QuotaError> {
  const json = parseQuotaJson(AGY_ID, body);
  if (!json.ok) {
    return json;
  }
  const unwrapped = unwrapAgyEnvelope(json.value);
  if (!unwrapped.ok) {
    return unwrapped;
  }
  const parsed = z.safeParse(AgyUsageResponse, unwrapped.value.target);
  if (!parsed.success || !hasQuotaContainer(parsed.data)) {
    return err({
      _tag: "QuotaInvalidResponse",
      provider: AGY_ID,
      message: "agy usage output does not match expected schema"
    });
  }
  const data = parsed.data;
  const outer = unwrapped.value.outer;
  const plan = firstNonEmptyString(
    data.plan_tier,
    data.plan_name,
    data.user_tier,
    data.plan,
    outer?.plan_tier,
    outer?.plan_name,
    outer?.user_tier,
    outer?.plan
  );
  const accountId = firstNonEmptyString(data.email, data.account, outer?.email, outer?.account);
  return ok(
    definedFields({
      provider: AGY_ID,
      accountId,
      plan,
      observedAtMs,
      source: "live" as const,
      windows: extractAgyWindows(data, observedAtMs),
      balances: extractAgyCredits(data)
    })
  );
}
