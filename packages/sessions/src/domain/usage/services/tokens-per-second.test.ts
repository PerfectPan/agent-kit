import { describe, expect, it } from "vite-plus/test";

import type { SessionRequestUsage } from "../../session/value-objects/session-summary.js";
import type { UsageRecord } from "../value-objects/usage-record.js";
import { pairedTokensPerSecond, tokensPerSecond } from "./tokens-per-second.js";

const UNUSABLE: readonly (number | undefined)[] = [undefined, Number.NaN, Number.POSITIVE_INFINITY, -1];

describe("tokensPerSecond", () => {
  it("is output tokens per second of the request, reasoning included", () => {
    expect(tokensPerSecond(250, 2000)).toBe(125);
    expect(tokensPerSecond(1, 1000)).toBe(1);
    expect(tokensPerSecond(0, 500)).toBe(0);
  });

  it("is unknown without an output count or without a duration", () => {
    expect(tokensPerSecond(undefined, 1000)).toBeUndefined();
    expect(tokensPerSecond(100, undefined)).toBeUndefined();
    expect(tokensPerSecond(undefined, undefined)).toBeUndefined();
  });

  it.each(UNUSABLE)("is unknown for an output count of %p", (outputTokens) => {
    expect(tokensPerSecond(outputTokens, 1000)).toBeUndefined();
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY])("is unknown for a duration of %p", (durationMs) => {
    expect(tokensPerSecond(100, durationMs)).toBeUndefined();
  });
});

describe("pairedTokensPerSecond", () => {
  it("divides the summed output tokens by the summed durations, not the mean of the rates", () => {
    // 100 tokens in 1000 ms (100/s) and 300 tokens in 1000 ms (300/s): the mean is 200/s, the work is 200/s too.
    expect(
      pairedTokensPerSecond([
        { usage: { outputTokens: 100 }, durationMs: 1000 },
        { usage: { outputTokens: 300 }, durationMs: 1000 }
      ])
    ).toBe(200);
    // 100 tokens in 1000 ms (100/s) and 300 tokens in 3000 ms (100/s): the work is 100/s.
    expect(
      pairedTokensPerSecond([
        { usage: { outputTokens: 100 }, durationMs: 1000 },
        { usage: { outputTokens: 300 }, durationMs: 3000 }
      ])
    ).toBe(100);
    // 100 tokens in 1000 ms (100/s) and 50 tokens in 100 ms (500/s): the mean is 300/s, the work is 136.36/s.
    expect(
      pairedTokensPerSecond([
        { usage: { outputTokens: 100 }, durationMs: 1000 },
        { usage: { outputTokens: 50 }, durationMs: 100 }
      ])
    ).toBeCloseTo(136.36, 2);
  });

  it("pairs a request only when both its output count and its duration are usable", () => {
    const paired = { usage: { outputTokens: 100 }, durationMs: 1000 };
    // A request without a duration adds its tokens to neither sum.
    expect(pairedTokensPerSecond([paired, { usage: { outputTokens: 900 } }])).toBe(100);
    // A request without output tokens adds its duration to neither sum.
    expect(pairedTokensPerSecond([paired, { durationMs: 9000 }])).toBe(100);
    // A request with only input tokens adds nothing.
    expect(pairedTokensPerSecond([paired, { usage: { inputTokens: 900 }, durationMs: 9000 }])).toBe(100);
    // A zero or negative duration, or a non-finite one, is not a duration.
    expect(pairedTokensPerSecond([paired, { usage: { outputTokens: 900 }, durationMs: 0 }])).toBe(100);
    expect(pairedTokensPerSecond([paired, { usage: { outputTokens: 900 }, durationMs: -1 }])).toBe(100);
    expect(pairedTokensPerSecond([paired, { usage: { outputTokens: 900 }, durationMs: Number.NaN }])).toBe(100);
    // A negative or non-finite output count is not a count.
    expect(pairedTokensPerSecond([paired, { usage: { outputTokens: -5 }, durationMs: 9000 }])).toBe(100);
    expect(
      pairedTokensPerSecond([paired, { usage: { outputTokens: Number.POSITIVE_INFINITY }, durationMs: 9000 }])
    ).toBe(100);
  });

  it("is unknown when nothing paired", () => {
    expect(pairedTokensPerSecond([])).toBeUndefined();
    expect(pairedTokensPerSecond([{ usage: { outputTokens: 100 } }, { durationMs: 1000 }, {}])).toBeUndefined();
  });

  it("never pairs the duration of a turn or a session aggregate", () => {
    const request = { usage: { outputTokens: 100 }, durationMs: 1000, granularity: "request" as const };
    const aggregate = { usage: { outputTokens: 900 }, durationMs: 1000, granularity: "turn" as const };
    expect(pairedTokensPerSecond([request, aggregate])).toBe(100);
    expect(pairedTokensPerSecond([aggregate, { ...aggregate, granularity: "session" }])).toBeUndefined();
  });

  it("accepts UsageRecords and request events alike", () => {
    const records: UsageRecord[] = [
      {
        agent: "claude-code",
        sessionId: "s",
        granularity: "request",
        timestamp: 1,
        usage: { outputTokens: 100, reasoningTokens: 40 },
        durationMs: 2000,
        source: { file: "f", offset: 0, length: 0, line: 1 }
      }
    ];
    expect(pairedTokensPerSecond(records)).toBe(50);
    const requests: SessionRequestUsage[] = [
      { model: "m", usage: { outputTokens: 10 }, granularity: "request", durationMs: 500 }
    ];
    expect(pairedTokensPerSecond(requests)).toBe(20);
  });
});
