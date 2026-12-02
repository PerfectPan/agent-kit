import { describe, expect, it } from "vite-plus/test";
import { kiloJson, kiloMessage, kiloStepRow, kiloStepUsage } from "./records.js";

const record = (data: unknown, created = 1000) => {
  const row = kiloStepRow(
    {
      id: "p1",
      session_id: "s1",
      row: 1,
      time_created: 3000,
      time_updated: 3000,
      data: JSON.stringify(data),
      session_created: 1000,
      message_data: JSON.stringify({
        role: "assistant",
        modelID: "fallback",
        providerID: "provider",
        time: { created }
      })
    },
    "/fixtures/kilo.db"
  );
  return row === undefined ? undefined : kiloStepUsage(row);
};
const tokens = (value: unknown) => record(value)?.usage;

describe("Kilo step records", () => {
  it("restores inclusive input/output and preserves each missing count", () => {
    expect(
      tokens({
        type: "step-finish",
        tokens: {
          input: 10,
          output: 5,
          reasoning: 2,
          cache: { read: 3, write: 1 }
        }
      })
    ).toEqual({
      inputTokens: 14,
      outputTokens: 7,
      totalTokens: 21,
      reasoningTokens: 2,
      cacheReadTokens: 3,
      cacheWriteTokens: 1
    });
    expect(tokens({ type: "step-finish", tokens: { reasoning: 4, cache: { read: 2 } } })).toEqual({
      reasoningTokens: 4,
      cacheReadTokens: 2
    });
    expect(tokens({ type: "step-finish", tokens: { input: -1, output: "2", total: 0 } })).toEqual({
      totalTokens: 0
    });
    expect(tokens({ type: "step-finish" })).toBeUndefined();
  });
  it("keeps reported total, zero cost and actual routed model without inventing absent fields", () => {
    expect(
      record({
        type: "step-finish",
        tokens: { input: 1, output: 2, total: 9 },
        cost: 0,
        model: { modelID: "routed", providerID: "router" },
        time: { end: 2000 }
      })
    ).toMatchObject({
      requestId: "p1",
      sessionId: "s1",
      model: "routed",
      provider: "router",
      timestamp: 2000,
      costUsd: 0,
      costSource: "agent",
      usage: { totalTokens: 9 }
    });
    const missing = record({ type: "step-finish", tokens: { input: 0 } });
    expect(missing).toMatchObject({
      timestamp: 3000,
      model: "fallback",
      usage: { inputTokens: 0 }
    });
    expect(missing).not.toHaveProperty("costUsd");
    expect(missing?.usage).not.toHaveProperty("outputTokens");
    expect(missing).not.toHaveProperty("durationMs");
  });
  it("takes the step's active elapsed time, else a sound end − start span, as the request duration", () => {
    const duration = (time: unknown) => record({ type: "step-finish", tokens: { input: 1 }, time })?.durationMs;
    expect(duration({ start: 1000, end: 3000, elapsed: 1500 })).toBe(1500);
    expect(duration({ start: 1000, end: 3000 })).toBe(2000);
    expect(duration({ elapsed: 0 })).toBe(0);
    // A span that ends before it starts, or that lacks an end, is no duration; neither is a time Count dropped.
    expect(duration({ start: 3000, end: 1000 })).toBeUndefined();
    expect(duration({ start: 1000 })).toBeUndefined();
    expect(duration({ end: 3000 })).toBeUndefined();
    expect(duration({ start: -5, end: 3000 })).toBeUndefined();
    expect(duration({ start: 1000, end: Number.NaN })).toBeUndefined();
    expect(duration({ elapsed: "12" })).toBeUndefined();
  });
  it("excludes zero-cost history predating a fork while keeping a new free request", () => {
    const value = { type: "step-finish", tokens: { input: 1 }, cost: 0 };
    expect(record(value, 500)).toBeUndefined();
    expect(record(value, 1000)).toBeDefined();
    expect(record({ ...value, cost: 0.01 }, 500)).toBeDefined();
  });
  it("skips malformed JSON and invalid envelopes", () => {
    expect(kiloJson("{")).toBeUndefined();
    for (const value of [null, [], 3, { type: "other" }]) {
      expect(record(value)).toBeUndefined();
    }
    for (const value of [null, { role: "system" }]) {
      expect(kiloMessage(value)).toBeUndefined();
    }
  });
});
