import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { isUsageRecord } from "@rivus/agent-kit-sessions/public";
import { qwenCodeUsageDecoder as decoder } from "../src/usage.js";

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of stream) {
    items.push(item);
  }
  return items;
}

const path = "/qwen/usage/token-usage-2026-11.jsonl";
const fixture = await readFile(new URL("fixtures/usage/token-usage-2026-11.jsonl", import.meta.url), "utf8");

it("decodes provider-specific reasoning once and resumes after append without replay", async () => {
  const lines = fixture.trimEnd().split("\n");
  const platform = createMemoryPlatform({ files: { [path]: `${lines[0]}\n` }, chunkSize: 13 });
  const first = decoder.decode(platform, { path }, { final: true });
  const initial = await collect(first);
  expect(initial[0]).toMatchObject({
    requestId: "usage-1",
    granularity: "request",
    usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, cacheReadTokens: 40, reasoningTokens: 5 }
  });
  expect(first.cursor).toBeDefined();
  const appended = createMemoryPlatform({ files: { [path]: fixture }, chunkSize: 17 });
  const resumed = await collect(decoder.decode(appended, { path }, { from: first.cursor, final: true }));
  expect(resumed).toHaveLength(2);
  expect(resumed[0]).toMatchObject({
    requestId: "usage-2",
    usage: { inputTokens: 50, outputTokens: 13, totalTokens: 63 }
  });
  expect(resumed[1]).toMatchObject({
    requestId: "usage-3",
    usage: { inputTokens: 80, outputTokens: 12, cacheReadTokens: 60 }
  });
  const records = [...initial, ...resumed].filter(isUsageRecord);
  expect(new Set(records.map((record) => decoder.usageKey(record))).size).toBe(3);
  expect(records.every((record) => record.usage.cacheWriteTokens === undefined)).toBe(true);
});

it("skips malformed and missing usage and rejects future schema generations", async () => {
  const missing = { schemaVersion: 1, id: "empty", sessionId: "s1", timestamp: "2026-11-29T10:00:00Z" };
  const platform = createMemoryPlatform({
    files: { [path]: `not json\n${JSON.stringify(missing)}\n${JSON.stringify({ ...missing, schemaVersion: 2 })}\n` }
  });
  expect(await collect(decoder.decode(platform, { path }, { final: true }))).toMatchObject([
    { error: { _tag: "UnknownFormatGeneration", line: 3 } }
  ]);
});

it("keeps an explicitly persisted zero row and treats a missing ledger as unavailable", async () => {
  const zero = {
    schemaVersion: 1,
    id: "zero",
    sessionId: "s1",
    timestamp: "2026-11-29T10:00:00Z",
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0
  };
  const platform = createMemoryPlatform({ files: { [path]: `${JSON.stringify(zero)}\n` } });
  expect(await collect(decoder.decode(platform, { path }, { final: true }))).toMatchObject([
    { usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
  ]);
  expect(await collect(decoder.decode(platform, { path: "/missing" }))).toMatchObject([
    { error: { _tag: "SessionNotFound" } }
  ]);
});
