import type { UsageGranularity } from "../value-objects/usage-record.js";
import type { Usage } from "../value-objects/usage.js";

/** What a request's rate is computed from: the fields a `UsageRecord` or a request event carries, each possibly absent. */
export interface TokensPerSecondSample {
  readonly usage?: Usage;
  readonly durationMs?: number;
  readonly granularity?: UsageGranularity;
}

/** An output count a rate can divide by a duration: finite and not negative. */
function usableOutputTokens(outputTokens: number | undefined): outputTokens is number {
  return outputTokens !== undefined && Number.isFinite(outputTokens) && outputTokens >= 0;
}

/** A duration a rate can count tokens over: finite and above 0. */
function usableDurationMs(durationMs: number | undefined): durationMs is number {
  return durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0;
}

/**
 * Output tokens per second of one model request: `outputTokens * 1000 / durationMs`, the output tokens including
 * reasoning. `undefined` unless the count is finite and not negative and the duration finite and above 0, so a
 * figure the log lacks or that is unusable never turns into 0, NaN or Infinity. The duration must be the request's
 * own model time; a turn's or a session's wall clock, tool time included, is not one.
 * @beta
 */
export function tokensPerSecond(outputTokens: number | undefined, durationMs: number | undefined): number | undefined {
  return usableOutputTokens(outputTokens) && usableDurationMs(durationMs)
    ? (outputTokens * 1000) / durationMs
    : undefined;
}

/**
 * Output tokens per second over the requests of `samples`: the paired output tokens times 1000 over the paired
 * milliseconds, the rate of the summed work and not the mean of the requests' rates. A request pairs only when both
 * its output count and its duration are usable (`tokensPerSecond`); one lacking either adds to neither sum, so a
 * duration never counts tokens it did not produce and tokens never count a duration that did not produce them. A
 * `turn` or `session` aggregate is no request, and its duration never pairs. `undefined` when no request paired.
 * @beta
 */
export function pairedTokensPerSecond(samples: Iterable<TokensPerSecondSample>): number | undefined {
  let outputTokens = 0;
  let durationMs = 0;
  for (const { usage, durationMs: own, granularity } of samples) {
    const output = usage?.outputTokens;
    if (granularity !== "turn" && granularity !== "session" && usableOutputTokens(output) && usableDurationMs(own)) {
      outputTokens += output;
      durationMs += own;
    }
  }
  return tokensPerSecond(outputTokens, durationMs);
}
