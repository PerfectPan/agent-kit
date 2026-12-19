import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { posix } from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import { createNodePlatform } from "@rivus/agent-kit-platform-node/public";
import {
  foldTranscript,
  sessionPrompts,
  sessionRequestUsage,
  type UsageRecord
} from "@rivus/agent-kit-sessions/public";
import { gooseSessionAdapter } from "../src/sessions.js";
import { gooseUsageDecoder } from "../src/usage.js";
import { createGooseFixture } from "./fixtures/database.js";

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of source) {
    items.push(item);
  }
  return items;
}
const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0)) {
    await rm(path, { recursive: true, force: true });
  }
});
function openWritable(platform: ReturnType<typeof createNodePlatform>, file: string) {
  const db = platform.sqlite!.open(file);
  // Fixtures issue many autocommit inserts; synchronous=OFF skips per-statement NTFS FlushFileBuffers on Windows CI.
  db.exec("PRAGMA synchronous = OFF");
  return db;
}

async function setup() {
  const root = await mkdtemp(posix.join(tmpdir(), "goose-storage-"));
  directories.push(root);
  const platform = createNodePlatform({ home: root, env: {} });
  const path = `${root}/sessions.db`;
  const db = openWritable(platform, path);
  createGooseFixture(db);
  db.close();
  return { platform, path, root, ref: { agent: "goose", path, sessionId: "s1" } };
}

it("excludes assistant-only annotations and hidden context from human prompts, preserving attachments", async () => {
  const { platform, path, ref } = await setup();
  const db = openWritable(platform, path);
  db.prepare(
    "INSERT INTO messages (session_id, role, content_json, created_timestamp) VALUES ('s1', 'user', ?, ?)"
  ).run(
    JSON.stringify([
      { type: "text", text: "Internal context", annotations: { audience: ["assistant"] } },
      { type: "text", text: "Actual user request", annotations: { audience: ["user", "assistant"] } },
      { type: "document", mimeType: "application/pdf", name: "notes.pdf" }
    ]),
    1795651300
  );
  db.close();
  const loaded = await gooseSessionAdapter.load(platform, ref);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) {
    return;
  }
  expect(foldTranscript(loaded.value).turns).toBe(2);
  expect(sessionPrompts(loaded.value, { limit: 5, maxChars: 100 }).at(-1)).toEqual({ text: "Actual user request" });
  const summary = await gooseSessionAdapter.summarize!(platform, ref, { prompts: { limit: 5, maxChars: 100 } });
  expect(summary.ok && summary.value.turns).toBe(2);
  expect(summary.ok && summary.value.prompts?.at(-1)).toEqual({ text: "Actual user request" });
});

it("counts ledger entries once, includes child spend and keeps copied sessions independent", async () => {
  const { platform, ref } = await setup();
  const loaded = await gooseSessionAdapter.load(platform, ref);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) {
    return;
  }
  const transcript = loaded.value;
  expect(transcript.agents.map(({ id }) => id)).toEqual(["s1", "child"]);
  expect(foldTranscript(transcript)).toMatchObject({
    turns: 1,
    requests: 4,
    inputTokens: 157,
    outputTokens: 30,
    compactions: 1,
    subagents: 1,
    failedTools: 1
  });
  expect(sessionPrompts(transcript, { limit: 5, maxChars: 100 })).toEqual([
    { text: "Inspect the repository\n\nReport findings." }
  ]);
  const summary = await gooseSessionAdapter.summarize!(platform, ref, { prompts: { limit: 5, maxChars: 100 } });
  expect(summary).toEqual({
    ok: true,
    value: {
      ...foldTranscript(transcript),
      prompts: sessionPrompts(transcript, { limit: 5, maxChars: 100 }),
      requestUsage: sessionRequestUsage(transcript)
    }
  });
  expect(transcript.events.filter((event) => event.kind === "request").map((event) => event.payload.model)).toEqual([
    "first-model",
    "compact-model",
    undefined,
    "child-model"
  ]);
  const fork = await gooseSessionAdapter.load(platform, { ...ref, sessionId: "fork" });
  expect(fork.ok && fork.value.events.some((event) => event.kind === "request")).toBe(false);
});

it("resumes after partial consumption and new inserts without recounting metadata or cumulative totals", async () => {
  const { platform, path } = await setup();
  const first = gooseUsageDecoder.decode(platform, { path });
  const records: UsageRecord[] = [];
  for await (const item of first) {
    expect(item).toHaveProperty("usage");
    records.push(item as UsageRecord);
    break;
  }
  const restored = JSON.parse(JSON.stringify(first.cursor));
  const resumed = gooseUsageDecoder.decode(platform, { path }, { from: restored });
  for await (const item of resumed) {
    records.push(item as UsageRecord);
  }
  expect(records).toHaveLength(4);
  expect(new Set(records.map((record) => record.requestId)).size).toBe(4);
  const db = openWritable(platform, path);
  db.prepare(
    "INSERT INTO usage_ledger (session_id, created_timestamp, model, input_tokens, output_tokens) VALUES ('s1', ?, 'next', 3, 1)"
  ).run(1795651210);
  db.close();
  const next = await collect(gooseUsageDecoder.decode(platform, { path }, { from: resumed.cursor }));
  expect(next).toHaveLength(1);
  expect(next[0]).toMatchObject({
    requestId: "ledger:5",
    timestamp: 1795651210000,
    usage: { inputTokens: 3, outputTokens: 1 }
  });
  const since = await collect(gooseUsageDecoder.decode(platform, { path }, { since: 1795651205000 }));
  expect(since.map((item) => ("requestId" in item ? item.requestId : "error"))).toEqual(["ledger:4", "ledger:5"]);
});

it("reports absent SQLite, malformed databases, missing sessions, and cancellation", async () => {
  const { platform, path, ref, root } = await setup();
  const unavailable = await collect(gooseUsageDecoder.decode({ fs: platform.fs }, { path }));
  expect(unavailable[0]).toMatchObject({ error: { _tag: "SqliteUnavailable" } });
  expect(await gooseSessionAdapter.load(platform, { ...ref, sessionId: "missing" })).toMatchObject({
    ok: false,
    error: { _tag: "SessionNotFound" }
  });
  const broken = `${root}/broken.db`;
  const db = openWritable(platform, broken);
  db.exec("CREATE TABLE wrong (id TEXT)");
  db.close();
  expect(await gooseSessionAdapter.load(platform, { ...ref, path: broken })).toMatchObject({
    ok: false,
    error: { _tag: "ReadFailed" }
  });
  const abort = new AbortController();
  abort.abort(new Error("cancelled"));
  await expect(gooseSessionAdapter.load(platform, ref, { signal: abort.signal })).rejects.toThrow("cancelled");
});

it("keeps source row order, reads millisecond messages and follows WAL activity", async () => {
  const { platform, ref, path, root } = await setup();
  const db = openWritable(platform, path);
  db.exec("PRAGMA journal_mode=WAL");
  db.prepare(
    "INSERT INTO messages (session_id, role, content_json, created_timestamp) VALUES ('s1', 'user', ?, ?)"
  ).run('[{"type":"image","mimeType":"image/png"}]', 1795651500123);
  db.prepare(
    "INSERT INTO messages (session_id, role, content_json, created_timestamp) VALUES ('s1', 'assistant', ?, ?)"
  ).run('[{"type":"text","text":"Newer seconds timestamp"}]', 1795651600);
  const heads = await collect(gooseSessionAdapter.discover(platform, root));
  expect(heads.find((head) => head.ref.sessionId === "s1")).toMatchObject({ lastActiveAt: 1795651600000 });
  const loaded = await gooseSessionAdapter.load(platform, ref);
  expect(loaded.ok && foldTranscript(loaded.value).turns).toBe(2);
  db.close();
});

it("does not infer per-message replacement from snapshot visibility flags", async () => {
  const { platform, path, ref } = await setup();
  const db = openWritable(platform, path);
  db.prepare(
    "INSERT INTO messages (session_id, role, content_json, created_timestamp, metadata_json) VALUES ('s1', 'assistant', ?, ?, ?)"
  ).run(
    '[{"type":"text","text":"Session banner"}]',
    1795651200,
    '{"userVisible":true,"agentVisible":false,"operations":{"entry_hook":{"session_start":true}}}'
  );
  db.close();
  const loaded = await gooseSessionAdapter.load(platform, ref);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) {
    return;
  }
  expect(loaded.value.events.filter((event) => event.kind === "compaction")).toHaveLength(1);
  expect(loaded.value.events.every((event) => event.shadowedBy === undefined)).toBe(true);
});
