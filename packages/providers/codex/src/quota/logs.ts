import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  clampPercent,
  DEFAULT_QUOTA_TIMEOUT_MS,
  type QuotaBalance,
  type QuotaError,
  type QuotaPlatform,
  type QuotaReading,
  type QuotaWindow
} from "@rivus/agent-kit-quota/spi";
import { joinPath } from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";

import { CODEX_ID, CODEX_SESSION_SUFFIX, CODEX_SESSIONS_DIR } from "../facts.js";
import { codexWindowLabel, mapCodexCredits, normalizeCodexPlan } from "./format.js";

/** Maximum bytes read from the tail of each rollout JSONL file during fallback. */
const TAIL_READ_BYTES = 512 * 1024;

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

const LogTokenCountEvent = z.looseObject({
  timestamp: z.optional(z.string()),
  type: z.literal("event_msg"),
  payload: z.looseObject({
    type: z.literal("token_count"),
    rate_limits: z.looseObject({
      plan_type: z.optional(z.nullable(z.string())),
      limit_id: z.optional(z.nullable(z.string())),
      primary: z.optional(z.nullable(LogWindow)),
      secondary: z.optional(z.nullable(LogWindow)),
      credits: z.optional(z.nullable(LogCredits))
    })
  })
});

interface RankedJsonl {
  readonly path: string;
  readonly mtimeMs: number;
  readonly size: number;
}

async function collectNewestRollouts(
  platform: QuotaPlatform,
  dir: string,
  depth: number,
  out: RankedJsonl[],
  signal?: AbortSignal
): Promise<void> {
  if (depth > 5 || signal?.aborted) {
    return;
  }
  let entries;
  try {
    entries = await platform.fs.list(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (signal?.aborted) {
      return;
    }
    const full = joinPath(dir, entry.name);
    if (entry.kind === "dir") {
      await collectNewestRollouts(platform, full, depth + 1, out, signal);
    } else if (entry.kind === "file" && entry.name.endsWith(CODEX_SESSION_SUFFIX)) {
      const stat = await platform.fs.stat(full);
      if (stat?.kind === "file") {
        out.push({ path: full, mtimeMs: stat.mtimeMs, size: stat.size });
      }
    }
  }
}

async function readTailText(platform: QuotaPlatform, file: RankedJsonl, signal?: AbortSignal): Promise<string> {
  const start = Math.max(0, file.size - TAIL_READ_BYTES);
  const decoder = new TextDecoder();
  let text = "";
  const stream = start > 0 ? platform.fs.read(file.path, { start }) : platform.fs.read(file.path);
  for await (const chunk of stream) {
    if (signal?.aborted) {
      break;
    }
    text += decoder.decode(chunk, { stream: true });
  }
  text += decoder.decode();
  if (start > 0) {
    const firstNewline = text.indexOf("\n");
    return firstNewline >= 0 ? text.slice(firstNewline + 1) : text;
  }
  return text;
}

function mapLogWindow(raw: z.output<typeof LogWindow>, defaultMins: number, fallbackLabel: string): QuotaWindow {
  const mins = raw.window_minutes ?? defaultMins;
  const windowSeconds = Number.isFinite(mins) && mins > 0 ? Math.round(mins * 60) : null;
  const usedPercent = clampPercent(raw.used_percent);
  const label = codexWindowLabel(windowSeconds, fallbackLabel);
  return {
    id: label,
    label,
    windowSeconds,
    usedPercent,
    remainingPercent: usedPercent === null ? null : Math.max(0, Math.min(100, 100 - usedPercent)),
    resetsAtMs:
      typeof raw.resets_at === "number" && Number.isFinite(raw.resets_at) ? Math.round(raw.resets_at * 1000) : null
  };
}

function findLastRateLimitEvent(
  text: string,
  fallbackMs: number
): { event: z.output<typeof LogTokenCountEvent>; observedAtMs: number } | undefined {
  const lines = text.split("\n");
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
    const ts = parsed.data.timestamp === undefined ? NaN : Date.parse(parsed.data.timestamp);
    return { event: parsed.data, observedAtMs: Number.isFinite(ts) ? ts : fallbackMs };
  }
  return undefined;
}

function buildLogReading(found: { event: z.output<typeof LogTokenCountEvent>; observedAtMs: number }): QuotaReading {
  const limits = found.event.payload.rate_limits;
  const windows: QuotaWindow[] = [];
  const balances: QuotaBalance[] = [];
  if (limits.primary !== undefined && limits.primary !== null) {
    windows.push(mapLogWindow(limits.primary, 300, "5h"));
  }
  if (limits.secondary !== undefined && limits.secondary !== null) {
    windows.push(mapLogWindow(limits.secondary, 10_080, "7d"));
  }
  if (limits.credits !== undefined && limits.credits !== null) {
    const balance = mapCodexCredits(
      "credits",
      limits.credits.has_credits === true,
      limits.credits.unlimited === true,
      limits.credits.balance
    );
    if (balance !== undefined) {
      balances.push(balance);
    }
  }
  return definedFields({
    provider: CODEX_ID,
    plan: normalizeCodexPlan(limits.plan_type),
    observedAtMs: found.observedAtMs,
    source: "log" as const,
    windows,
    balances
  });
}

async function scanNewestLogEvent(
  platform: QuotaPlatform,
  newest: readonly RankedJsonl[],
  signal?: AbortSignal
): Promise<{ event: z.output<typeof LogTokenCountEvent>; observedAtMs: number } | undefined> {
  let best: { event: z.output<typeof LogTokenCountEvent>; observedAtMs: number } | undefined;
  for (const file of newest) {
    if (signal?.aborted) {
      return undefined;
    }
    let text: string;
    try {
      text = await readTailText(platform, file, signal);
    } catch {
      continue;
    }
    if (signal?.aborted) {
      return undefined;
    }
    const found = findLastRateLimitEvent(text, file.mtimeMs);
    if (found !== undefined && (best === undefined || found.observedAtMs > best.observedAtMs)) {
      best = found;
    }
  }
  return best;
}

/** Falls back to the newest `token_count` `rate_limits` event recorded under `$CODEX_HOME/sessions`. */
export async function readCodexFromLogs(
  platform: QuotaPlatform,
  codexHome: string,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_QUOTA_TIMEOUT_MS
): Promise<Result<QuotaReading, QuotaError>> {
  if (signal?.aborted) {
    return err({ _tag: "QuotaTimeout", provider: CODEX_ID, timeoutMs });
  }
  const sessionsDir = joinPath(codexHome, CODEX_SESSIONS_DIR);
  const rootStat = await platform.fs.stat(sessionsDir);
  if (rootStat?.kind !== "dir") {
    return err({
      _tag: "QuotaUnavailable",
      provider: CODEX_ID,
      message: "no Codex sessions directory found for fallback"
    });
  }
  const files: RankedJsonl[] = [];
  await collectNewestRollouts(platform, sessionsDir, 0, files, signal);
  if (signal?.aborted) {
    return err({ _tag: "QuotaTimeout", provider: CODEX_ID, timeoutMs });
  }
  const newest = files.toSorted((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 8);
  const best = await scanNewestLogEvent(platform, newest, signal);
  if (signal?.aborted) {
    return err({ _tag: "QuotaTimeout", provider: CODEX_ID, timeoutMs });
  }
  if (best === undefined) {
    return err({
      _tag: "QuotaUnavailable",
      provider: CODEX_ID,
      message: "no rate_limits event found in Codex session logs"
    });
  }
  return ok(buildLogReading(best));
}
