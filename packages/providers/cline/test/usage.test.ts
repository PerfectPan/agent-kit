import { expect, it } from "vite-plus/test";
import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { decodeUsage, isUsageRecord, scanUsage } from "@rivus/agent-kit-sessions/public";
import { clineUsageDecoder as decoder } from "../src/usage.js";
import { cline } from "../src/identity.js";
import { billed, collect, files, manifestPath, path, snapshot, root } from "./support.js";

const providers = { identity: { cline }, usage: { cline: decoder } };
const encode = (messages: unknown[]): string => JSON.stringify({ ...snapshot, messages });

it("reads inclusive input, cache and recorded cost without inventing lost reasoning or model call counts", async () => {
  const platform = createMemoryPlatform({ files, chunkSize: 11 });
  const result = (await collect(decoder.decode(platform, { path }))).filter(isUsageRecord);
  expect(result).toHaveLength(3);
  expect(result[0]).toMatchObject({
    requestId: "a1",
    sessionId: "demo",
    granularity: "turn",
    model: "test-model",
    provider: "example",
    costUsd: 0.012,
    costSource: "agent",
    usage: { inputTokens: 120, cacheReadTokens: 40, cacheWriteTokens: 5 }
  });
  for (const record of result) {
    expect(record.usage.outputTokens).toBeUndefined();
    expect(record.usage.totalTokens).toBeUndefined();
    expect(record.usage.reasoningTokens).toBeUndefined();
    expect(record.modelCalls).toBeUndefined();
  }
});

it("deduplicates teammate continuation across files without consuming sidecar or manifest totals", async () => {
  const platform = createMemoryPlatform({ files, env: { CLINE_SESSION_DATA_DIR: root } });
  const items = await collect(scanUsage(platform, { agents: ["cline"], providers }));
  expect(items.every(isUsageRecord)).toBe(true);
  const records = items.filter(isUsageRecord);
  expect(records).toHaveLength(6);
  expect(records.reduce((total, row) => total + (row.usage.inputTokens ?? 0), 0)).toBe(300);
  expect(records.find((record) => record.requestId === "ca1")?.agentLaneId).toBe("demo__explore");
});

it("resumes after early exit, equal-size rewrites, shorter snapshots, late metrics and backward clocks", async () => {
  const platform = createMemoryPlatform({
    files: {
      [path]: encode([billed("a", 1), billed("b", 2), { id: "c", role: "assistant", content: "Pending", ts: 1000 }])
    }
  });
  const first = decoder.decode(platform, { path });
  for await (const item of first) {
    expect(item).toMatchObject({ requestId: "a" });
    break;
  }
  const saved = structuredClone(first.cursor);
  const second = decoder.decode(platform, { path }, { from: saved });
  expect(await collect(second)).toMatchObject([{ requestId: "b" }]);
  await platform.fs.writeAtomic(path, encode([billed("a", 1), billed("b", 2), billed("c", 3, 1000)]));
  const third = decoder.decode(platform, { path }, { from: second.cursor });
  expect(await collect(third)).toMatchObject([{ requestId: "c", timestamp: 1000 }]);
  await platform.fs.writeAtomic(path, encode([billed("d", 4, 500)]));
  const fourth = decoder.decode(platform, { path }, { from: third.cursor });
  expect(await collect(fourth)).toMatchObject([{ requestId: "d" }]);
  await platform.fs.writeAtomic(path, encode([billed("e", 5, 500)]));
  const fifth = decoder.decode(platform, { path }, { from: fourth.cursor });
  expect(await collect(fifth)).toMatchObject([{ requestId: "e" }]);
  expect(await collect(decoder.decode(platform, { path }, { from: fifth.cursor }))).toEqual([]);
});

it("restores the public until queue and advances over since-filtered records", async () => {
  const platform = createMemoryPlatform({
    files: { [path]: encode([billed("a", 1, 100), billed("b", 2, 200), billed("c", 3, 300)]) }
  });
  const first = decodeUsage(platform, "cline", { path }, { providers, since: 150, until: 250 });
  expect(await collect(first)).toMatchObject([{ requestId: "b" }]);
  expect(first.cursor?.queue).toHaveLength(1);
  const next = decodeUsage(platform, "cline", { path }, { providers, from: first.cursor });
  expect(await collect(next)).toMatchObject([{ requestId: "c" }]);
  expect(await collect(decodeUsage(platform, "cline", { path }, { providers, from: next.cursor }))).toEqual([]);
});

it("retains its cursor through a partial rewrite, but invalidates changed settled usage", async () => {
  const platform = createMemoryPlatform({ files: { [path]: encode([billed("a", 1)]) } });
  const first = decoder.decode(platform, { path });
  await collect(first);
  await platform.fs.writeAtomic(path, "{");
  const partial = decoder.decode(platform, { path }, { from: first.cursor });
  expect(await collect(partial)).toMatchObject([{ error: { _tag: "ReadFailed" } }]);
  expect(partial.cursor).toEqual(first.cursor);
  await platform.fs.writeAtomic(path, encode([billed("a", 2)]));
  const changed = decoder.decode(platform, { path }, { from: partial.cursor });
  expect(await collect(changed)).toMatchObject([{ error: { _tag: "SourceChanged" } }]);
  expect(changed.cursor).toBeUndefined();
});

it("filters fork history by stable IDs even when new work has an earlier timestamp", async () => {
  const parentPath = `${root}/parent/parent.messages.json`;
  const platform = createMemoryPlatform({
    files: {
      [path]: encode([billed("old", 100), billed("new", 1, 500)]),
      [parentPath]: JSON.stringify({ ...snapshot, sessionId: "parent", messages: [billed("old", 100)] }),
      [manifestPath]: JSON.stringify({
        version: 1,
        session_id: "demo",
        metadata: { fork: { forkedFromSessionId: "parent" } }
      })
    }
  });
  expect(await collect(decoder.decode(platform, { path }))).toMatchObject([
    { requestId: "new", usage: { inputTokens: 1 } }
  ]);
  await platform.fs.remove(parentPath);
  expect(await collect(decoder.decode(platform, { path }))).toMatchObject([
    { error: { _tag: "SessionNotFound", path: parentPath } }
  ]);
  await platform.fs.writeAtomic(
    manifestPath,
    JSON.stringify({ version: 1, session_id: "demo", metadata: { fork: { forkedFromSessionId: "../../private" } } })
  );
  expect(await collect(decoder.decode(platform, { path }))).toMatchObject([{ error: { _tag: "ReadFailed" } }]);
});

it("leaves missing fields absent, retains explicit zeros and cost-only rows, and skips malformed messages", async () => {
  const platform = createMemoryPlatform({
    files: {
      [path]: encode([
        null,
        { role: "invalid" },
        { id: "empty", role: "assistant", content: [] },
        billed("zero", 0),
        { ...billed("missing", 1), metrics: { cacheReadTokens: 2 } },
        { ...billed("cost", 1), metrics: { cost: 0 } },
        { ...billed("bad", 1), metrics: { inputTokens: -1, cacheReadTokens: "2" } },
        { ...billed("untimed", 1), ts: undefined }
      ])
    }
  });
  const records = (await collect(decoder.decode(platform, { path }))).filter(isUsageRecord);
  expect(records.map((record) => [record.requestId, record.usage])).toEqual([
    ["zero", { inputTokens: 0 }],
    ["missing", { cacheReadTokens: 2 }],
    ["cost", {}]
  ]);
  expect(records[2]?.costUsd).toBe(0);
});

it("rejects imported ancestry and future generations without fabricating accounting or consuming the cursor", async () => {
  const platform = createMemoryPlatform({ files: { [path]: encode([billed("a", 1)]) } });
  const first = decoder.decode(platform, { path });
  await collect(first);
  for (const content of [
    { ...snapshot, version: 2 },
    { ...snapshot, origin: { ...snapshot.origin, mode: "import" }, messages: [billed("native-continuation", 3)] }
  ]) {
    await platform.fs.writeAtomic(path, JSON.stringify(content));
    const next = decoder.decode(platform, { path }, { from: first.cursor });
    expect(await collect(next)).toMatchObject([{ error: { _tag: "UnknownFormatGeneration" } }]);
    expect(next.cursor).toEqual(first.cursor);
  }
});

it("honors abort and reports missing snapshots", async () => {
  const platform = createMemoryPlatform();
  expect(await collect(decoder.decode(platform, { path }))).toMatchObject([{ error: { _tag: "SessionNotFound" } }]);
  const reason = new Error("cancel");
  const signal = AbortSignal.abort(reason);
  await expect(collect(decoder.decode(platform, { path }, { signal }))).rejects.toBe(reason);
});

it("keeps a lead session's identity when origin also names a parent thread", async () => {
  const platform = createMemoryPlatform({
    files: {
      [path]: JSON.stringify({
        ...snapshot,
        origin: { ...snapshot.origin, parentThreadId: "earlier-session" },
        messages: [billed("own", 1)]
      })
    }
  });
  const records = (await collect(decoder.decode(platform, { path }))).filter(isUsageRecord);
  expect(records).toHaveLength(1);
  expect(records[0]?.sessionId).toBe("demo");
  expect(records[0]?.agentLaneId).toBeUndefined();
});
