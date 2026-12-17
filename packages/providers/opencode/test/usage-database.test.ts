import { usageDecoderConformance } from "@rivus/agent-kit-testing/public";
import { homeFromRule } from "@rivus/agent-kit-catalog/spi";
import { opencodeUsageDecoder } from "../src/usage.js";
import { opencode } from "../src/identity.js";
const testUsage = { opencode: opencodeUsageDecoder };
const testIdentity = { opencode };
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
// The kit joins with `/`, also onto a Windows temp root, so expected paths are joined the same way.
import { posix } from "node:path";

type PlatformSqlite = NonNullable<UsagePlatform["sqlite"]>;
import {
  decodeUsage,
  type DecodeUsageOptions,
  isUsageRecord,
  isUsageSource,
  listUsageSources,
  scanUsage,
  type UsageCursor,
  type UsagePlatform,
  type UsageRecord
} from "@rivus/agent-kit-sessions/public";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { createNodePlatform } from "@rivus/agent-kit-platform-node/public";
import { createV1MessageTable, createV2MessageTable, insertV2Messages, type V2MessageSeed } from "./fixtures/sqlite.js";

interface MessageRow {
  id: string;
  session_id: string;
  time_created: number;
  time_updated?: number;
  data: Record<string, unknown>;
}

const rows = JSON.parse(await readFile(new URL("fixtures/messages.json", import.meta.url), "utf8")) as MessageRow[];
const work = await mkdtemp(posix.join(tmpdir(), "agent-kit-opencode-"));
afterAll(() => rm(work, { recursive: true, force: true }));
const node = createNodePlatform({ home: work, env: {} });
const sqlite = node.sqlite!;
let databases = 0;

/** A database as opencode 1.2 creates it, under a data home of its own, holding `seed`. */
async function database(seed: readonly MessageRow[] = rows): Promise<{ dataHome: string; path: string }> {
  const dataHome = posix.join(work, `data-${databases++}`);
  await mkdir(posix.join(dataHome, "opencode"), { recursive: true });
  const path = posix.join(dataHome, "opencode", "opencode.db");
  const db = sqlite.open(path);
  createV1MessageTable(db);
  // One connection and one transaction: a commit per row made the 1,200-row seed exceed the CI test timeout.
  const statement = db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)");
  db.exec("BEGIN");
  for (const row of seed) {
    statement.run(
      row.id,
      row.session_id,
      row.time_created,
      row.time_updated ?? row.time_created,
      JSON.stringify(row.data)
    );
  }
  db.exec("COMMIT");
  db.close();
  return { dataHome, path };
}

function insert(path: string, row: MessageRow): void {
  const db = sqlite.open(path);
  db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(
    row.id,
    row.session_id,
    row.time_created,
    row.time_created,
    JSON.stringify(row.data)
  );
  db.close();
}

function update(path: string, id: string, data: Record<string, unknown>, updated: number): void {
  const db = sqlite.open(path);
  db.prepare("UPDATE message SET data = ?, time_updated = ? WHERE id = ?").run(JSON.stringify(data), updated, id);
  db.close();
}

/** msg_5 of the fixture, finished with 7 input tokens. */
const finished = {
  ...rows[4]!.data,
  tokens: { input: 7, output: 1, reasoning: 0, cache: { read: 0, write: 0 }, total: 8 },
  time: { created: 1767225606000, completed: 1767225607000 }
};

const platform: UsagePlatform = { fs: node.fs, sqlite };

async function decode(
  path: string,
  options: DecodeUsageOptions = {},
  on: UsagePlatform = platform
): Promise<{ records: UsageRecord[]; failures: string[]; cursor: UsageCursor | undefined }> {
  const stream = decodeUsage(
    on,
    "opencode",
    { path },
    { ...options, providers: { usage: testUsage, identity: testIdentity } }
  );
  const records: UsageRecord[] = [];
  const failures: string[] = [];
  for await (const item of stream) {
    if (isUsageRecord(item)) {
      records.push(item);
    } else {
      failures.push(item.error._tag);
    }
  }
  const cursor = stream.cursor === undefined ? undefined : (JSON.parse(JSON.stringify(stream.cursor)) as UsageCursor);
  return { records, failures, cursor };
}

/** Decodes `path` the way a caller that leaves the loop after `take` records does, with the cursor read there. */
async function decodePart(
  path: string,
  take: number,
  options: DecodeUsageOptions = {},
  on: UsagePlatform = platform
): Promise<{ records: UsageRecord[]; cursor: UsageCursor | undefined }> {
  const stream = decodeUsage(
    on,
    "opencode",
    { path },
    { ...options, providers: { usage: testUsage, identity: testIdentity } }
  );
  const records: UsageRecord[] = [];
  for await (const item of stream) {
    if (!isUsageRecord(item)) {
      continue;
    }
    records.push(item);
    if (records.length >= take) {
      break;
    }
  }
  const cursor = stream.cursor === undefined ? undefined : (JSON.parse(JSON.stringify(stream.cursor)) as UsageCursor);
  return { records, cursor };
}

/** Resumes from the cursor of a decode the caller left, until the source gives nothing more. */
async function decodeRest(
  path: string,
  cursor: UsageCursor | undefined,
  options: DecodeUsageOptions = {}
): Promise<UsageRecord[]> {
  const records: UsageRecord[] = [];
  let from = cursor;
  while (from) {
    const next = await decode(path, { ...options, from });
    records.push(...next.records);
    from = next.records.length > 0 ? next.cursor : undefined;
  }
  return records;
}

/** The request ids of `records`, what the stop-and-resume comparisons assert about. */
const ids = (records: readonly UsageRecord[]): (string | undefined)[] => records.map((record) => record.requestId);

describe("opencode usage (SQLite)", () => {
  it("reads finished assistant messages with the logged cost, input with cache and output with reasoning", async () => {
    const { path } = await database();
    const { records } = await decode(path);
    expect(records.map((record) => record.requestId)).toEqual(["msg_1", "msg_3", "msg_4"]);
    expect(records[0]).toEqual({
      agent: "opencode",
      sessionId: "ses_1",
      granularity: "request",
      requestId: "msg_1",
      timestamp: 1767225601000,
      model: "model-test",
      provider: "provider-test",
      costUsd: 0.02104008,
      costSource: "agent",
      durationMs: 1000,
      usage: {
        inputTokens: 79968,
        outputTokens: 2494,
        totalTokens: 82462,
        cacheReadTokens: 79488,
        cacheWriteTokens: 0,
        reasoningTokens: 2030
      },
      source: { file: path, offset: 0, length: 0, line: 1 }
    });
    expect(records[1]?.costUsd).toBe(0);
  });

  it("filters by the message's completion time", async () => {
    const { path } = await database();
    const { records } = await decode(path, { since: Date.parse("2026-01-01T00:00:00.000Z") });
    expect(records.map((record) => record.requestId)).toEqual(["msg_1", "msg_3"]);
  });

  it("reports a running message once it has finished, and the rows added after the cursor", async () => {
    const { path } = await database();
    const first = await decode(path);
    expect(first.cursor?.state).toMatchObject({ running: ["msg_5"] });
    update(path, "msg_5", finished, 1767225607000);
    insert(path, { ...rows[2]!, id: "msg_6", time_created: 1767225608000 });
    const next = await decode(path, first.cursor ? { from: first.cursor } : {});
    expect(next.records.map((record) => [record.requestId, record.usage.inputTokens])).toEqual([
      ["msg_5", 7],
      ["msg_6", 10]
    ]);
    expect(next.cursor?.state).toMatchObject({ running: [] });
  });

  it("finds a row inserted after a revert deleted the last ones, though SQLite reuses their row ids", async () => {
    const { path } = await database();
    const first = await decode(path);
    const db = sqlite.open(path);
    db.prepare("DELETE FROM message WHERE id IN ('msg_4', 'msg_5')").run();
    db.close();
    insert(path, { ...rows[2]!, id: "msg_7", time_created: 1767225610000 });
    const next = await decode(path, first.cursor ? { from: first.cursor } : {});
    expect(next.records.map((record) => [record.requestId, record.source.line])).toEqual([["msg_7", 4]]);
  });

  it("counts a message that never finished at its creation time once the database is final", async () => {
    const { path } = await database();
    const first = await decode(path);
    expect(first.records.map((record) => record.requestId)).not.toContain("msg_5");
    const last = await decode(path, { ...(first.cursor ? { from: first.cursor } : {}), final: true });
    expect(last.records.map((record) => [record.requestId, record.timestamp])).toEqual([["msg_5", 1767225606000]]);
    expect((await decode(path, { final: true })).records.map((record) => record.requestId)).toContain("msg_5");
  });

  it("keeps the running messages in the cursor when looking them up fails", async () => {
    const { path } = await database();
    const first = await decode(path);
    const failing: PlatformSqlite = {
      open(target, options) {
        const db = sqlite.open(target, options);
        return {
          exec: (sql) => db.exec(sql),
          close: () => db.close(),
          prepare(sql) {
            if (sql.includes("WHERE id IN")) {
              throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR" });
            }
            return db.prepare(sql);
          }
        };
      }
    };
    const last = await decode(
      path,
      { ...(first.cursor ? { from: first.cursor } : {}), final: true },
      { fs: node.fs, sqlite: failing }
    );
    expect(last.failures).toEqual(["ReadFailed"]);
    expect(last.cursor?.state).toMatchObject({ running: ["msg_5"] });
  });

  it("yields the same records when a decode stops at any record and its cursor resumes", async () => {
    const { path } = await database();
    const full = (await decode(path)).records.map((record) => record.requestId);
    for (const until of (await decode(path)).records.map((record) => record.timestamp)) {
      const head = await decode(path, { until });
      const next = await decode(path, head.cursor ? { from: head.cursor } : {});
      expect([...head.records, ...next.records].map((record) => record.requestId)).toEqual(full);
    }
  });

  it("gives one first read's records when the caller stops after each record and resumes", async () => {
    const { path } = await database();
    const full = ids((await decode(path)).records);
    for (let take = 1; take <= full.length; take++) {
      const head = await decodePart(path, take);
      const rest = await decodeRest(path, head.cursor);
      expect([...ids(head.records), ...ids(rest)]).toEqual(full);
    }
  });

  it("gives one continuing decode's records when the caller stops after each record and resumes", async () => {
    const { path } = await database();
    const first = await decode(path);
    update(path, "msg_5", finished, 1767225607000);
    insert(path, { ...rows[2]!, id: "msg_6", time_created: 1767225608000 });
    const whole = ids((await decode(path, first.cursor ? { from: first.cursor } : {})).records);
    expect(whole).toEqual(["msg_5", "msg_6"]);
    for (let take = 1; take <= whole.length; take++) {
      const head = await decodePart(path, take, first.cursor ? { from: first.cursor } : {});
      const rest = await decodeRest(path, head.cursor);
      expect([...ids(head.records), ...ids(rest)]).toEqual(whole);
    }
  });

  it("gives one final decode's records when the caller stops after each record and resumes", async () => {
    // A final decode that continues from a state with two running messages reports them all in its final look; a
    // fresh final decode reports them through the pages instead, which the by-row stop above already covers.
    const { path } = await database([...rows, { ...rows[4]!, id: "msg_5b", time_created: 1767225609000 }]);
    const first = await decode(path);
    expect(first.cursor?.state).toMatchObject({ running: ["msg_5", "msg_5b"] });
    const whole = ids((await decode(path, { ...(first.cursor ? { from: first.cursor } : {}), final: true })).records);
    expect(whole).toEqual(["msg_5", "msg_5b"]);
    for (let take = 1; take <= whole.length; take++) {
      const head = await decodePart(path, take, { ...(first.cursor ? { from: first.cursor } : {}), final: true });
      const rest = await decodeRest(path, head.cursor, { final: true });
      expect([...ids(head.records), ...ids(rest)]).toEqual(whole);
    }
  });

  it("gives the records of one final decode when decoded as rows are added and finish", async () => {
    const { path } = await database([]);
    const records: UsageRecord[] = [];
    let cursor: UsageCursor | undefined;
    const step = async (final = false) => {
      const next = await decode(path, { ...(cursor ? { from: cursor } : {}), ...(final ? { final } : {}) });
      records.push(...next.records);
      cursor = next.cursor;
    };
    for (const row of rows) {
      insert(path, row);
      await step();
    }
    update(path, "msg_5", finished, 1767225607000);
    await step(true);
    expect(records).toEqual((await decode(path, { final: true })).records);
  });

  it("reads a database the first time in one pass by row id, without sorting the table for every page", async () => {
    const many = Array.from({ length: 1200 }, (_, index) => ({
      ...rows[2]!,
      id: `msg_${String(index).padStart(5, "0")}`,
      time_created: 1767225600000 + index
    }));
    const { path } = await database(many);
    const statements: string[] = [];
    const recording: PlatformSqlite = {
      open(target, options) {
        const db = sqlite.open(target, options);
        return {
          exec: (sql) => db.exec(sql),
          close: () => db.close(),
          prepare(sql) {
            statements.push(sql);
            return db.prepare(sql);
          }
        };
      }
    };
    const { records } = await decode(path, {}, { fs: node.fs, sqlite: recording });
    expect(records).toHaveLength(1200);
    expect(statements.filter((sql) => sql.includes("ORDER BY rowid"))).toHaveLength(3);
    expect(statements.filter((sql) => sql.includes("ORDER BY time_updated")).length).toBeLessThanOrEqual(1);
  });

  it("returns SqliteUnavailable when the platform has no SQLite", async () => {
    const { path } = await database();
    const { records, failures } = await decode(path, {}, { fs: node.fs });
    expect(records).toEqual([]);
    expect(failures).toEqual(["SqliteUnavailable"]);
  });

  it("lists the database under XDG_DATA_HOME", async () => {
    const { dataHome, path } = await database();
    const sources = [];
    for await (const item of listUsageSources(
      { ...platform, env: { XDG_DATA_HOME: dataHome }, home: "/u/me" },
      { agents: ["opencode"], providers: { usage: testUsage, identity: testIdentity } }
    )) {
      sources.push(isUsageSource(item) ? item.path : item.error._tag);
    }
    expect(sources).toEqual([path]);
  });
});

const conformanceDatabase = await database();
describe("opencode SQLite usage conformance", () => {
  for (const { name, run } of usageDecoderConformance(opencodeUsageDecoder, {
    platform,
    home: homeFromRule("opencode", opencode.home, { home: work, env: { XDG_DATA_HOME: conformanceDatabase.dataHome } }),
    sources: [{ path: conformanceDatabase.path, records: 4 }]
  })) {
    it(`${name}`, async () => {
      await expect(run()).resolves.toBeUndefined();
    });
  }
});

const v2Seed: readonly V2MessageSeed[] = [
  {
    id: "msg_v2_u1",
    session_id: "ses_v2",
    type: "user",
    time_created: 1796800000000,
    data: { text: "hello", time: { created: 1796800000000 } }
  },
  {
    id: "msg_v2_a1",
    session_id: "ses_v2",
    type: "assistant",
    time_created: 1796800001000,
    time_updated: 1796800002000,
    data: {
      model: { id: "gemini-4-neon", providerID: "google-ai-plan", variant: "xhigh" },
      cost: 0,
      time: { created: 1796800001000, completed: 1796800002000 },
      tokens: { input: 200, output: 40, reasoning: 60, cache: { read: 800, write: 0 } }
    }
  },
  {
    id: "msg_v2_cmp",
    session_id: "ses_v2",
    type: "compaction",
    time_created: 1796800003000,
    time_updated: 1796800003005,
    data: {
      status: "completed",
      reason: "auto",
      model: { id: "gemini-4-neon", providerID: "google-ai-plan" },
      cost: 0,
      time: { created: 1796800003000 },
      tokens: { input: 10, output: 5, reasoning: 3, cache: { read: 90, write: 0 } }
    }
  },
  {
    id: "msg_v2_cmp_legacy",
    session_id: "ses_v2",
    type: "compaction",
    time_created: 1796800004000,
    data: { status: "completed", reason: "manual", time: { created: 1796800004000 } }
  },
  {
    id: "msg_v2_idle",
    session_id: "ses_v2",
    type: "idle",
    time_created: 1796800005000,
    data: { outcome: "succeeded", time: { created: 1796800005000 } }
  },
  {
    id: "msg_v2_running",
    session_id: "ses_v2",
    type: "assistant",
    time_created: 1796800006000,
    data: {
      model: { id: "gemini-4-hydrogen", providerID: "google-ai-plan" },
      cost: 0,
      time: { created: 1796800006000 },
      tokens: { input: 50, output: 10, reasoning: 5, cache: { read: 100, write: 0 } }
    }
  }
];

async function databaseV2(
  seed: readonly V2MessageSeed[] = v2Seed,
  legacyRows: readonly MessageRow[] = []
): Promise<{ dataHome: string; path: string }> {
  const dataHome = posix.join(work, `data-v2-${databases++}`);
  await mkdir(posix.join(dataHome, "opencode"), { recursive: true });
  const path = posix.join(dataHome, "opencode", "opencode.db");
  const db = sqlite.open(path);
  createV2MessageTable(db);
  insertV2Messages(db, seed);
  if (legacyRows.length > 0) {
    createV1MessageTable(db);
    const insertLegacy = db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)");
    for (const row of legacyRows) {
      insertLegacy.run(
        row.id,
        row.session_id,
        row.time_created,
        row.time_updated ?? row.time_created,
        JSON.stringify(row.data)
      );
    }
  }
  db.close();
  return { dataHome, path };
}

function migrateV1ToV2(path: string, migrated: readonly MessageRow[], added: readonly V2MessageSeed[] = []): void {
  const db = sqlite.open(path);
  createV2MessageTable(db);
  insertV2Messages(db, [
    ...migrated.map((row, index): V2MessageSeed => ({
      id: row.id,
      session_id: row.session_id,
      type: typeof row.data.role === "string" ? row.data.role : "assistant",
      seq: index + 1,
      time_created: row.time_created,
      time_updated: row.time_updated ?? row.time_created,
      data: {
        model: { id: row.data.modelID, providerID: row.data.providerID },
        cost: row.data.cost,
        time: row.data.time,
        tokens: row.data.tokens
      }
    })),
    ...added.map((row, index): V2MessageSeed => ({ ...row, seq: migrated.length + index + 1 }))
  ]);
  db.close();
}

describe("opencode usage (SQLite v2)", () => {
  it("prefers session_message over legacy message and decodes v2 assistant and compaction rows", async () => {
    const { path } = await databaseV2(v2Seed, rows);
    const first = await decode(path);
    expect(first.records).toEqual([
      {
        agent: "opencode",
        sessionId: "ses_v2",
        granularity: "request",
        requestId: "msg_v2_a1",
        timestamp: 1796800002000,
        model: "gemini-4-neon",
        provider: "google-ai-plan",
        costUsd: 0,
        costSource: "agent",
        durationMs: 1000,
        usage: {
          inputTokens: 1000,
          outputTokens: 100,
          totalTokens: 1100,
          cacheReadTokens: 800,
          cacheWriteTokens: 0,
          reasoningTokens: 60
        },
        source: { file: path, offset: 0, length: 0, line: 2 }
      },
      {
        agent: "opencode",
        sessionId: "ses_v2",
        granularity: "request",
        requestId: "msg_v2_cmp",
        timestamp: 1796800003000,
        model: "gemini-4-neon",
        provider: "google-ai-plan",
        costUsd: 0,
        costSource: "agent",
        usage: {
          inputTokens: 100,
          outputTokens: 8,
          totalTokens: 108,
          cacheReadTokens: 90,
          cacheWriteTokens: 0,
          reasoningTokens: 3
        },
        source: { file: path, offset: 0, length: 0, line: 3 }
      }
    ]);
    expect(first.cursor?.state).toMatchObject({ table: "session_message", running: ["msg_v2_running"] });
    const finalized = await decode(path, { ...(first.cursor ? { from: first.cursor } : {}), final: true });
    expect(finalized.records.map((record) => [record.requestId, record.model, record.timestamp])).toEqual([
      ["msg_v2_running", "gemini-4-hydrogen", 1796800006000]
    ]);
  });

  it("resumes by (time_updated, id) watermark without replaying >500 migrated rows across v1->v2 upgrade", async () => {
    const maxUpdated = 1796800010000;
    // Exceeds both SQLITE_PAGE_ROWS (500) and REPORTED_IDS (256), with out-of-order updates and a tie-break on id.
    const v1Rows: MessageRow[] = Array.from({ length: 520 }, (_, index) => {
      const id = index === 519 ? "msg_tie_a" : `msg_${String(index).padStart(4, "0")}`;
      const created = 1796800000000 + index;
      const updated = index === 519 ? maxUpdated : 1796800000000 + ((index * 37) % 519);
      return {
        id,
        session_id: "ses_upgrade",
        time_created: created,
        time_updated: updated,
        data: {
          role: "assistant",
          modelID: "model-v1",
          providerID: "provider-v1",
          cost: 0,
          time: { created, completed: created + 10 },
          tokens: { input: 5, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }
        }
      };
    });
    const { path } = await database(v1Rows);
    const beforeUpgrade = await decode(path);
    expect(beforeUpgrade.records).toHaveLength(520);

    migrateV1ToV2(path, v1Rows, [
      {
        id: "msg_tie_b",
        session_id: "ses_upgrade",
        type: "assistant",
        time_created: maxUpdated,
        time_updated: maxUpdated,
        data: {
          model: { id: "gemini-4-neon", providerID: "google-ai-plan" },
          cost: 0,
          time: { created: maxUpdated, completed: maxUpdated + 50 },
          tokens: { input: 20, output: 5, reasoning: 0, cache: { read: 0, write: 0 } }
        }
      },
      {
        id: "msg_v2_new",
        session_id: "ses_upgrade",
        type: "assistant",
        time_created: maxUpdated + 1000,
        time_updated: maxUpdated + 2000,
        data: {
          model: { id: "gemini-4-neon", providerID: "google-ai-plan" },
          cost: 0,
          time: { created: maxUpdated + 1000, completed: maxUpdated + 2000 },
          tokens: { input: 30, output: 10, reasoning: 5, cache: { read: 70, write: 0 } }
        }
      }
    ]);

    const afterUpgrade = await decode(path, beforeUpgrade.cursor ? { from: beforeUpgrade.cursor } : {});
    expect(afterUpgrade.failures).toEqual([]);
    expect(afterUpgrade.records.map((record) => [record.requestId, record.usage.inputTokens])).toEqual([
      ["msg_tie_b", 20],
      ["msg_v2_new", 100]
    ]);
    expect(afterUpgrade.cursor?.state).toMatchObject({ table: "session_message" });
    expect((await decode(path, afterUpgrade.cursor ? { from: afterUpgrade.cursor } : {})).records).toEqual([]);
  });

  it("emits SourceChanged and rescans without losing older rows when upgrading mid-initial-pass", async () => {
    // Row 0 has the highest time_updated, while row 500 (on page 2) has an older time_updated: dropping the rowid
    // cursor and continuing on (updated, id) would silently skip row 500.
    const base = 1767225600000;
    const v1Rows: MessageRow[] = Array.from({ length: 501 }, (_, index) => {
      const created = base + index;
      const updated = index === 0 ? base + 10_000 : base + 5_000 + index;
      return {
        id: `msg_${String(index).padStart(4, "0")}`,
        session_id: "ses_mid",
        time_created: created,
        time_updated: updated,
        data: {
          role: "assistant",
          modelID: "model-v1",
          providerID: "provider-v1",
          cost: 0,
          time: { created, completed: created + 10 },
          tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }
        }
      };
    });
    const { dataHome, path } = await database(v1Rows);
    const scanPlatform = createNodePlatform({ home: work, env: { XDG_DATA_HOME: dataHome } });
    const providers = { usage: testUsage, identity: testIdentity };
    const firstScan = scanUsage(scanPlatform, { agents: ["opencode"], providers, since: base });
    const seen = new Set<string>();
    for await (const item of firstScan) {
      if (isUsageRecord(item) && item.requestId) {
        seen.add(item.requestId);
        if (seen.size === 1) {
          break;
        }
      }
    }
    const v1State = firstScan.state;
    const v1Cursor = Object.values(v1State.sources)[0]?.cursor;
    expect(seen).toEqual(new Set(["msg_0000"]));
    expect(v1Cursor?.state).toMatchObject({ row: 500 });

    migrateV1ToV2(path, v1Rows);

    // Direct decode reports SourceChanged and clears the incompatible mid-pass cursor.
    const direct = await decode(path, v1Cursor ? { from: v1Cursor } : {});
    expect(direct.records).toEqual([]);
    expect(direct.failures).toEqual(["SourceChanged"]);
    expect(direct.cursor).toBeUndefined();

    // scanUsage handles SourceChanged by rescanning session_message and deduplicating already-counted records.
    const resumed = scanUsage(scanPlatform, {
      agents: ["opencode"],
      providers,
      since: base,
      state: v1State
    });
    const resumedIds: string[] = [];
    const resumedFailures: string[] = [];
    for await (const item of resumed) {
      if (isUsageRecord(item) && item.requestId) {
        resumedIds.push(item.requestId);
      } else if (!isUsageRecord(item)) {
        resumedFailures.push(item.error._tag);
      }
    }
    expect(resumedFailures).toEqual(["SourceChanged"]);
    expect(resumedIds).toHaveLength(500);
    expect(resumedIds).toContain("msg_0500");
    expect(new Set([...seen, ...resumedIds]).size).toBe(501);
  });
});

const conformanceDatabaseV2 = await databaseV2();
describe("opencode SQLite v2 usage conformance", () => {
  for (const { name, run } of usageDecoderConformance(opencodeUsageDecoder, {
    platform,
    home: homeFromRule("opencode", opencode.home, {
      home: work,
      env: { XDG_DATA_HOME: conformanceDatabaseV2.dataHome }
    }),
    sources: [{ path: conformanceDatabaseV2.path, records: 3 }]
  })) {
    it(`${name}`, async () => {
      await expect(run()).resolves.toBeUndefined();
    });
  }
});
