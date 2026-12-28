import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  DEFAULT_QUOTA_TIMEOUT_MS,
  QuotaAbortedError,
  raceAbort,
  withQuotaDeadline,
  type QuotaBalance,
  type QuotaError,
  type QuotaPlatform,
  type QuotaReading,
  type QuotaWindow
} from "@rivus/agent-kit-quota/spi";
import { joinPath } from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";

import { CODEX_ID, CODEX_SESSIONS_DIR } from "../facts.js";
import { CODEX_SESSION_FILES } from "../layout.js";
import { buildCodexWindow, mapCodexCredits, mapCodexSpendControl, normalizeCodexPlan } from "./format.js";
import { readTailText } from "./tail.js";

const LogWindow = z.looseObject({
  used_percent: z.number(),
  window_minutes: z.optional(z.nullable(z.number())),
  resets_at: z.optional(z.nullable(z.number()))
});

const LogCredits = z.looseObject({
  has_credits: z.optional(z.boolean()),
  unlimited: z.optional(z.boolean()),
  balance: z.optional(z.nullable(z.union([z.string(), z.number()])))
});

const LogSpendControl = z.looseObject({
  limit: z.string(),
  used: z.optional(z.nullable(z.union([z.string(), z.number()]))),
  remaining_percent: z.optional(z.nullable(z.number())),
  resets_at: z.optional(z.nullable(z.number())),
  unit: z.optional(z.nullable(z.string()))
});

const LogTokenCountEvent = z.looseObject({
  timestamp: z.optional(z.string()),
  type: z.literal("event_msg"),
  payload: z.looseObject({
    type: z.literal("token_count"),
    rate_limits: z.looseObject({
      plan_type: z.optional(z.nullable(z.string())),
      limit_id: z.optional(z.nullable(z.string())),
      limit_name: z.optional(z.nullable(z.string())),
      primary: z.optional(z.nullable(LogWindow)),
      secondary: z.optional(z.nullable(LogWindow)),
      credits: z.optional(z.nullable(LogCredits)),
      individual_limit: z.optional(z.nullable(LogSpendControl))
    })
  })
});

interface RankedJsonl {
  readonly path: string;
  readonly mtimeMs: number;
  readonly size: number;
}

interface FoundRateLimitEvent {
  readonly key: string;
  readonly event: z.output<typeof LogTokenCountEvent>;
  readonly observedAtMs: number;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new QuotaAbortedError();
  }
}

async function pushRolloutStat(
  platform: QuotaPlatform,
  full: string,
  out: RankedJsonl[],
  signal: AbortSignal
): Promise<void> {
  try {
    const stat = await raceAbort(platform.fs.stat(full), signal);
    if (stat?.kind === "file") {
      out.push({ path: full, mtimeMs: stat.mtimeMs, size: stat.size });
    }
  } catch (error) {
    if (error instanceof QuotaAbortedError) {
      throw error;
    }
    // Skip unreadable individual rollout files.
  }
}

async function collectNewestRollouts(
  platform: QuotaPlatform,
  dir: string,
  depth: number,
  out: RankedJsonl[],
  signal: AbortSignal
): Promise<void> {
  if (depth > 5) {
    return;
  }
  throwIfAborted(signal);
  let entries;
  try {
    entries = await raceAbort(platform.fs.list(dir), signal);
  } catch (error) {
    if (error instanceof QuotaAbortedError) {
      throw error;
    }
    return;
  }
  for (const entry of entries) {
    throwIfAborted(signal);
    const full = joinPath(dir, entry.name);
    if (entry.kind === "dir") {
      await collectNewestRollouts(platform, full, depth + 1, out, signal);
    } else if (entry.kind === "file" && CODEX_SESSION_FILES.match(entry.name)) {
      await pushRolloutStat(platform, full, out, signal);
    }
  }
}

function normalizedBucketKey(limitId: string | null | undefined): string {
  const trimmed = limitId?.trim();
  return trimmed !== undefined && trimmed !== "" ? trimmed : "codex";
}

function collectRateLimitEventsFromText(
  text: string,
  fallbackMs: number,
  bestByKey: Map<string, FoundRateLimitEvent>
): void {
  const lines = text.split("\n");
  const seenInFile = new Set<string>();
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (line === undefined || line === "" || !line.includes('"rate_limits"')) {
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = z.safeParse(LogTokenCountEvent, raw);
    if (!parsed.success) {
      continue;
    }
    const key = normalizedBucketKey(parsed.data.payload.rate_limits.limit_id);
    if (seenInFile.has(key)) {
      continue;
    }
    seenInFile.add(key);
    const ts = parsed.data.timestamp === undefined ? NaN : Date.parse(parsed.data.timestamp);
    const observedAtMs = Number.isFinite(ts) ? ts : fallbackMs;
    const prev = bestByKey.get(key);
    if (prev === undefined || observedAtMs > prev.observedAtMs) {
      bestByKey.set(key, { key, event: parsed.data, observedAtMs });
    }
  }
}

function pushLogBucket(
  found: FoundRateLimitEvent,
  idPrefix: string,
  group: string | undefined,
  windows: QuotaWindow[],
  balances: QuotaBalance[]
): void {
  const limits = found.event.payload.rate_limits;
  if (limits.primary !== undefined && limits.primary !== null) {
    windows.push(
      buildCodexWindow({
        idPrefix,
        slot: "primary",
        group,
        usedPercent: limits.primary.used_percent,
        windowMinutes: limits.primary.window_minutes,
        resetsAtSec: limits.primary.resets_at
      })
    );
  }
  if (limits.secondary !== undefined && limits.secondary !== null) {
    windows.push(
      buildCodexWindow({
        idPrefix,
        slot: "secondary",
        group,
        usedPercent: limits.secondary.used_percent,
        windowMinutes: limits.secondary.window_minutes,
        resetsAtSec: limits.secondary.resets_at
      })
    );
  }
  if (limits.credits !== undefined && limits.credits !== null) {
    const balance = mapCodexCredits(
      idPrefix === "" ? "credits" : `${idPrefix}:credits`,
      limits.credits.has_credits === true,
      limits.credits.unlimited === true,
      limits.credits.balance
    );
    if (balance !== undefined) {
      balances.push(balance);
    }
  }
  const lim = limits.individual_limit;
  if (lim !== undefined && lim !== null) {
    const spend = mapCodexSpendControl(idPrefix, group, {
      limit: lim.limit,
      used: lim.used == null ? null : String(lim.used),
      remainingPercent: lim.remaining_percent,
      resetsAt: lim.resets_at,
      unit: lim.unit
    });
    if (spend !== undefined) {
      windows.push(spend);
    }
  }
}

function buildLogReading(bestByKey: ReadonlyMap<string, FoundRateLimitEvent>): QuotaReading {
  const windows: QuotaWindow[] = [];
  const balances: QuotaBalance[] = [];
  const codexBucket = bestByKey.get("codex");
  if (codexBucket !== undefined) {
    pushLogBucket(codexBucket, "", undefined, windows, balances);
  }
  const extraKeys = [...bestByKey.keys()].filter((key) => key !== "codex").toSorted();
  for (const key of extraKeys) {
    const bucket = bestByKey.get(key);
    if (bucket === undefined) {
      continue;
    }
    const group = bucket.event.payload.rate_limits.limit_name?.trim() || key;
    pushLogBucket(bucket, key, group, windows, balances);
  }
  let observedAtMs = 0;
  let newestBucket: FoundRateLimitEvent | undefined;
  for (const bucket of bestByKey.values()) {
    if (bucket.observedAtMs > observedAtMs) {
      observedAtMs = bucket.observedAtMs;
      newestBucket = bucket;
    }
  }
  const plan =
    normalizeCodexPlan(codexBucket?.event.payload.rate_limits.plan_type) ??
    normalizeCodexPlan(newestBucket?.event.payload.rate_limits.plan_type);
  return definedFields({
    provider: CODEX_ID,
    plan,
    observedAtMs,
    source: "log" as const,
    windows,
    balances
  });
}

async function scanNewestLogEvents(
  platform: QuotaPlatform,
  newest: readonly RankedJsonl[],
  signal: AbortSignal
): Promise<Map<string, FoundRateLimitEvent>> {
  const bestByKey = new Map<string, FoundRateLimitEvent>();
  for (const file of newest) {
    if (signal.aborted) {
      throw new QuotaAbortedError();
    }
    let text: string;
    try {
      text = await readTailText(platform, file, signal);
    } catch (error) {
      if (error instanceof QuotaAbortedError) {
        throw error;
      }
      continue;
    }
    collectRateLimitEventsFromText(text, file.mtimeMs, bestByKey);
  }
  return bestByKey;
}

/** Falls back to the newest `token_count` `rate_limits` event per bucket under `$CODEX_HOME/sessions`. */
export async function readCodexFromLogs(
  platform: QuotaPlatform,
  codexHome: string,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_QUOTA_TIMEOUT_MS
): Promise<Result<QuotaReading, QuotaError>> {
  return withQuotaDeadline(CODEX_ID, timeoutMs, signal, async (stepSignal) => {
    const sessionsDir = joinPath(codexHome, CODEX_SESSIONS_DIR);
    let rootStat;
    try {
      rootStat = await raceAbort(platform.fs.stat(sessionsDir), stepSignal);
    } catch (error) {
      if (error instanceof QuotaAbortedError) {
        throw error;
      }
      return err({
        _tag: "QuotaUnavailable",
        provider: CODEX_ID,
        message: error instanceof Error ? error.message : String(error)
      });
    }
    if (rootStat?.kind !== "dir") {
      return err({
        _tag: "QuotaUnavailable",
        provider: CODEX_ID,
        message: "no Codex sessions directory found for fallback"
      });
    }
    const files: RankedJsonl[] = [];
    await collectNewestRollouts(platform, sessionsDir, 0, files, stepSignal);
    const newest = files.toSorted((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 8);
    const bestByKey = await scanNewestLogEvents(platform, newest, stepSignal);
    if (bestByKey.size === 0) {
      return err({
        _tag: "QuotaUnavailable",
        provider: CODEX_ID,
        message: "no rate_limits event found in Codex session logs"
      });
    }
    return ok(buildLogReading(bestByKey));
  });
}
