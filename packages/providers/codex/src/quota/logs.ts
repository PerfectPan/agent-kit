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
import { joinPath, readBytes, walkFiles } from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";

import { CODEX_ID, CODEX_SESSIONS_DIR } from "../facts.js";
import { CODEX_SESSION_FILES } from "../layout.js";
import { normalizeCodexPlan, pushCodexRateLimitBucket } from "./format.js";

/** Maximum bytes read from the tail of each rollout JSONL file during fallback. */
const TAIL_READ_BYTES = 512 * 1024;
const NEWLINE_BYTE = 0x0a;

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

async function readTailText(
  platform: QuotaPlatform,
  file: { readonly path: string; readonly size: number },
  signal: AbortSignal
): Promise<string> {
  if (file.size <= 0) {
    return "";
  }
  const rawStart = Math.max(0, file.size - TAIL_READ_BYTES);
  const readStart = rawStart > 0 ? rawStart - 1 : 0;
  const buf = await raceAbort(readBytes(platform, file.path, { start: readStart, end: file.size }, { signal }), signal);
  if (buf.byteLength === 0) {
    return "";
  }
  const decoder = new TextDecoder();
  if (rawStart === 0) {
    return decoder.decode(buf);
  }
  const decoded = decoder.decode(buf.subarray(1));
  if (buf[0] === NEWLINE_BYTE) {
    return decoded;
  }
  const firstNewline = decoded.indexOf("\n");
  return firstNewline >= 0 ? decoded.slice(firstNewline + 1) : "";
}

async function pushRolloutStat(
  platform: QuotaPlatform,
  full: string,
  out: RankedJsonl[],
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted) {
    throw new QuotaAbortedError();
  }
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
  const { primary, secondary, credits, individual_limit: lim } = found.event.payload.rate_limits;
  pushCodexRateLimitBucket(
    {
      idPrefix,
      group,
      primary:
        primary === undefined || primary === null
          ? null
          : {
              usedPercent: primary.used_percent,
              windowMinutes: primary.window_minutes,
              resetsAtSec: primary.resets_at
            },
      secondary:
        secondary === undefined || secondary === null
          ? null
          : {
              usedPercent: secondary.used_percent,
              windowMinutes: secondary.window_minutes,
              resetsAtSec: secondary.resets_at
            },
      credits:
        credits === undefined || credits === null
          ? null
          : {
              hasCredits: credits.has_credits === true,
              unlimited: credits.unlimited === true,
              balance: credits.balance
            },
      spend:
        lim === undefined || lim === null
          ? null
          : {
              limit: lim.limit,
              used: lim.used,
              remainingPercent: lim.remaining_percent,
              resetsAt: lim.resets_at,
              unit: lim.unit
            }
    },
    windows,
    balances
  );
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
    let paths: string[];
    try {
      paths = await raceAbort(
        walkFiles(platform, sessionsDir, CODEX_SESSION_FILES, { signal: stepSignal, onError: () => undefined }),
        stepSignal
      );
    } catch (error) {
      if (error instanceof QuotaAbortedError || stepSignal.aborted) {
        throw error;
      }
      return err({
        _tag: "QuotaUnavailable",
        provider: CODEX_ID,
        message: error instanceof Error ? error.message : String(error)
      });
    }
    const files: RankedJsonl[] = [];
    for (const path of paths) {
      await pushRolloutStat(platform, path, files, stepSignal);
    }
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
