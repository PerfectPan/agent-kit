import { expect, it } from "vite-plus/test";
import { qwenAssistantUsage, qwenBillingUsage, qwenRecordOf } from "./records.js";

it("counts cache inside input and reasoning once for each provider convention", () => {
  const counts = { inputTokens: 100, outputTokens: 20, reasoningTokens: 5, cacheReadTokens: 40 };
  expect(qwenBillingUsage(counts, "openai")).toEqual(counts);
  expect(qwenBillingUsage(counts, "qwen-oauth")).toEqual(counts);
  expect(qwenBillingUsage(counts, "gemini")).toEqual({ ...counts, outputTokens: 25 });
});

it("uses consistent totals to resolve old records without auth type and leaves ambiguous output absent", () => {
  const counts = { inputTokens: 100, outputTokens: 20, reasoningTokens: 5 };
  expect(qwenBillingUsage({ ...counts, totalTokens: 120 }, undefined).outputTokens).toBe(20);
  expect(qwenBillingUsage({ ...counts, totalTokens: 125 }, undefined).outputTokens).toBe(25);
  expect(qwenBillingUsage(counts, undefined)).not.toHaveProperty("outputTokens");
});

it("does not turn absent or malformed assistant usage into zero tokens", () => {
  const record = { uuid: "r1", sessionId: "s1", type: "assistant", parentUuid: null };
  expect(qwenAssistantUsage(record)).toBeUndefined();
  const parsed = qwenRecordOf({ ...record, usageMetadata: { promptTokenCount: "bad", candidatesTokenCount: -1 } });
  expect(parsed).toBeDefined();
  expect(qwenAssistantUsage(parsed!)).toBeUndefined();
  expect(qwenRecordOf(null)).toBeUndefined();
});
