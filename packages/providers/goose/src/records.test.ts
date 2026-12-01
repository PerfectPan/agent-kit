import { expect, it } from "vite-plus/test";
import { gooseLedgerRecord } from "./records.js";

it("keeps cache subsets, aggregate granularity and missing historical attribution", () => {
  const value = gooseLedgerRecord(
    {
      id: 1,
      session_id: "s1",
      created_timestamp: 1000,
      cost_source: "carried_forward",
      input_tokens: 100,
      output_tokens: 10,
      cache_read_tokens: 50,
      cache_write_tokens: 20
    },
    "/data/sessions.db"
  );
  expect(value).toMatchObject({
    timestamp: 1000000,
    granularity: "session",
    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, cacheReadTokens: 50, cacheWriteTokens: 20 }
  });
  expect(value).not.toHaveProperty("model");
  expect(value).not.toHaveProperty("provider");
});

it("rejects invalid counters and preserves cost-only observations", () => {
  expect(gooseLedgerRecord({ id: 1, session_id: "s", created_timestamp: 1, input_tokens: -1 }, "/db")).toBeUndefined();
  expect(gooseLedgerRecord({ id: 1, session_id: "s", created_timestamp: 1, cost: 0.5 }, "/db")).toMatchObject({
    usage: {},
    costUsd: 0.5,
    costSource: "agent"
  });
});
