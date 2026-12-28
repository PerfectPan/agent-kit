import * as z from "zod/mini";

import { definedFields, err, homeFromRule, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  clampPercent,
  DEFAULT_QUOTA_TIMEOUT_MS,
  findExecutable,
  parseQuotaJson,
  type QuotaAdapter,
  type QuotaBalance,
  type QuotaError,
  type QuotaPlatform,
  type QuotaReadOptions,
  type QuotaReading,
  type QuotaWindow
} from "@rivus/agent-kit-quota/spi";

import { AGY_COMMAND, AGY_HOME, AGY_ID, HOME_ENV } from "./facts.js";

const AgyBucketSchema = z.looseObject({
  id: z.optional(z.nullable(z.string())),
  bucket_id: z.optional(z.nullable(z.string())),
  bucketId: z.optional(z.nullable(z.string())),
  display_name: z.optional(z.nullable(z.string())),
  displayName: z.optional(z.nullable(z.string())),
  name: z.optional(z.nullable(z.string())),
  window: z.optional(z.nullable(z.string())),
  window_seconds: z.optional(z.nullable(z.number())),
  windowSeconds: z.optional(z.nullable(z.number())),
  remaining_fraction: z.optional(z.nullable(z.number())),
  remainingFraction: z.optional(z.nullable(z.number())),
  remaining_amount: z.optional(z.nullable(z.number())),
  remainingAmount: z.optional(z.nullable(z.number())),
  reset_time: z.optional(z.nullable(z.string())),
  resetTime: z.optional(z.nullable(z.string())),
  reset_in_seconds: z.optional(z.nullable(z.number())),
  resetInSeconds: z.optional(z.nullable(z.number())),
  disabled: z.optional(z.nullable(z.boolean()))
});

const AgyGroupSchema = z.looseObject({
  id: z.optional(z.nullable(z.string())),
  group_name: z.optional(z.nullable(z.string())),
  display_name: z.optional(z.nullable(z.string())),
  displayName: z.optional(z.nullable(z.string())),
  name: z.optional(z.nullable(z.string())),
  buckets: z.optional(z.nullable(z.array(AgyBucketSchema)))
});

const AgyCreditsSchema = z.union([
  z.number(),
  z.looseObject({
    remaining: z.optional(z.nullable(z.number())),
    remaining_credits: z.optional(z.nullable(z.number())),
    available: z.optional(z.nullable(z.boolean()))
  })
]);

const AgyUsageResponse = z.looseObject({
  plan: z.optional(z.nullable(z.string())),
  plan_tier: z.optional(z.nullable(z.string())),
  plan_name: z.optional(z.nullable(z.string())),
  user_tier: z.optional(z.nullable(z.string())),
  email: z.optional(z.nullable(z.string())),
  account: z.optional(z.nullable(z.string())),
  groups: z.optional(z.nullable(z.array(AgyGroupSchema))),
  buckets: z.optional(z.nullable(z.array(AgyBucketSchema))),
  quota: z.optional(z.nullable(z.record(z.string(), AgyBucketSchema))),
  credits: z.optional(z.nullable(AgyCreditsSchema)),
  remaining_credits: z.optional(z.nullable(z.number()))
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
    if (Number.isFinite(parsed)) {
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
  const rawId = firstDefined(raw.id, raw.bucket_id, raw.bucketId, fallbackId) ?? fallbackId;
  const id = group !== undefined && !rawId.includes(":") ? `${group}:${rawId}` : rawId;
  const label =
    firstDefined(raw.display_name, raw.displayName, raw.name) ?? shortWindowLabel(windowSeconds, raw.window ?? rawId);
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
  if (typeof credits === "object" && credits !== null) {
    const remaining = credits.remaining ?? credits.remaining_credits ?? undefined;
    if (remaining !== undefined && Number.isFinite(remaining)) {
      return [
        {
          id: "credits",
          unit: "credits",
          available: credits.available ?? remaining > 0,
          unlimited: false,
          remaining
        }
      ];
    }
    return [];
  }
  if (
    data.remaining_credits !== undefined &&
    data.remaining_credits !== null &&
    Number.isFinite(data.remaining_credits)
  ) {
    return [
      {
        id: "credits",
        unit: "credits",
        available: data.remaining_credits > 0,
        unlimited: false,
        remaining: data.remaining_credits
      }
    ];
  }
  return [];
}

function extractAgyWindows(data: z.output<typeof AgyUsageResponse>, observedAtMs: number): QuotaWindow[] {
  const windows: QuotaWindow[] = [];
  for (const group of data.groups ?? []) {
    const groupName =
      group.group_name ?? group.display_name ?? group.displayName ?? group.name ?? group.id ?? undefined;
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
  if (data.quota !== undefined && data.quota !== null) {
    for (const [key, bucket] of Object.entries(data.quota)) {
      const mapped = mapBucket(bucket, undefined, key, observedAtMs);
      if (mapped !== undefined) {
        windows.push(mapped);
      }
    }
  }
  return windows;
}

function hasQuotaContainer(data: z.output<typeof AgyUsageResponse>): boolean {
  return (
    data.groups !== undefined ||
    data.buckets !== undefined ||
    data.quota !== undefined ||
    data.credits !== undefined ||
    data.remaining_credits !== undefined
  );
}

/** Parses `agy usage --json` stdout into a normalized `QuotaReading`. */
export function parseAgyUsageOutput(body: string, observedAtMs: number): Result<QuotaReading, QuotaError> {
  const json = parseQuotaJson(AGY_ID, body);
  if (!json.ok) {
    return json;
  }
  const parsed = z.safeParse(AgyUsageResponse, json.value);
  if (!parsed.success || !hasQuotaContainer(parsed.data)) {
    return err({
      _tag: "QuotaInvalidResponse",
      provider: AGY_ID,
      message: "agy usage output does not match expected schema"
    });
  }
  const data = parsed.data;
  const plan = data.plan_tier ?? data.plan_name ?? data.user_tier ?? data.plan ?? undefined;
  const accountId = data.email ?? data.account ?? undefined;
  return ok(
    definedFields({
      provider: AGY_ID,
      accountId: accountId && accountId.length > 0 ? accountId : undefined,
      plan: plan && plan.length > 0 ? plan : undefined,
      observedAtMs,
      source: "live" as const,
      windows: extractAgyWindows(data, observedAtMs),
      balances: extractAgyCredits(data)
    })
  );
}

const MAX_ERROR_MESSAGE_CHARS = 512;

function classifyAgyExitFailure(
  code: number | null,
  signal: string | null,
  stdout: string,
  stderr: string
): QuotaError {
  const combined = `${stderr}\n${stdout}`.trim().slice(0, MAX_ERROR_MESSAGE_CHARS);
  if (/sign in|authentication required|not logged in/i.test(combined)) {
    return {
      _tag: "QuotaUnauthenticated",
      provider: AGY_ID,
      message: combined || "Antigravity CLI authentication required"
    };
  }
  if (/gemini api key|not available with a gemini api key|agent platform/i.test(combined)) {
    return {
      _tag: "QuotaAccountUnsupported",
      provider: AGY_ID,
      reason: combined || "Antigravity quota is not available for this sign-in method"
    };
  }
  return {
    _tag: "QuotaUnavailable",
    provider: AGY_ID,
    message: combined || `agy usage exited with status ${code ?? signal ?? "unknown"}`
  };
}

export const agyQuota: QuotaAdapter = {
  specificationVersion: "quota-v1",
  provider: AGY_ID,
  async read(platform: QuotaPlatform, options?: QuotaReadOptions): Promise<Result<QuotaReading, QuotaError>> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_QUOTA_TIMEOUT_MS;
    if (options?.signal?.aborted) {
      return err({ _tag: "QuotaTimeout", provider: AGY_ID, timeoutMs });
    }
    const executable = await findExecutable(platform, AGY_COMMAND);
    if (executable === undefined) {
      return err({
        _tag: "QuotaUnavailable",
        provider: AGY_ID,
        message: "agy binary not found on PATH"
      });
    }
    const customHome = options?.credentials?.home;
    const env =
      customHome !== undefined && customHome !== ""
        ? { ...platform.env, [HOME_ENV]: customHome }
        : { ...platform.env, [HOME_ENV]: homeFromRule(AGY_ID, AGY_HOME, platform).path };
    const runOptions = options?.signal === undefined ? { timeoutMs, env } : { timeoutMs, env, signal: options.signal };
    let result;
    try {
      result = await platform.process.run(executable, ["usage", "--json"], runOptions);
    } catch (error) {
      if (options?.signal?.aborted) {
        return err({ _tag: "QuotaTimeout", provider: AGY_ID, timeoutMs });
      }
      return err({
        _tag: "QuotaUnavailable",
        provider: AGY_ID,
        message: error instanceof Error ? error.message : String(error)
      });
    }
    if (result.timedOut) {
      return err({ _tag: "QuotaTimeout", provider: AGY_ID, timeoutMs });
    }
    if (result.code !== 0) {
      return err(classifyAgyExitFailure(result.code, result.signal, result.stdout, result.stderr));
    }
    return parseAgyUsageOutput(result.stdout, platform.clock.now());
  }
};
