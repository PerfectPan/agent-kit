import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  isUsageRecord,
  scanUsage,
  type DecodeUsageOptions,
  type UsageRecord,
  type UsageCursor
} from "@rivus/agent-kit-sessions/public";
import { kiloUsageDecoder } from "../src/usage.js";
import { kilo } from "../src/identity.js";
import { collect, fixture } from "./support.js";
import { message, part, step, T0 } from "./fixtures/database.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});
async function setup() {
  const f = await fixture();
  cleanups.push(f.cleanup);
  return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function decode(f: Fixture, options: DecodeUsageOptions = {}, take = Infinity) {
  const stream = kiloUsageDecoder.decode(f.platform, { path: f.path }, options);
  const records: UsageRecord[] = [];
  const errors: string[] = [];
  for await (const item of stream) {
    if (isUsageRecord(item)) {
      records.push(item);
      if (records.length >= take) {
        break;
      }
    } else {
      errors.push(item.error._tag);
    }
  }
  return { records, errors, cursor: JSON.parse(JSON.stringify(stream.cursor)) as UsageCursor };
}

describe("Kilo step usage", () => {
  it("reads each step once instead of message/session counters or mirrored events", async () => {
    const f = await setup();
    const db = f.open();
    db.prepare("INSERT INTO event VALUES ('ev1', 's1', 'message.part.updated', ?)").run(
      JSON.stringify({ part: { id: "p04", tokens: { input: 9999 } } })
    );
    db.prepare("INSERT INTO session_message VALUES ('mirror', 's1', 'compaction', 1, ?, ?, '{}')").run(T0, T0);
    db.close();
    const first = await decode(f);
    expect(first.errors).toEqual([]);
    expect(first.records.map((r) => r.requestId)).toEqual(["p04", "p06", "p10"]);
    expect(first.records.map((r) => r.usage.totalTokens)).toEqual([21, 10, 5]);
    expect(first.records.map((r) => r.costUsd)).toEqual([0.01, 0.002, 0]);
    expect(first.records.map((r) => r.durationMs)).toEqual([1000, 1000, 1000]);
    expect(first.records.every((r) => r.model === "test-model" && r.source.sqlite?.table === "part")).toBe(true);
    expect((await decode(f, { from: first.cursor })).records).toEqual([]);
    expect((await decode(f, { since: T0 + 3001 })).records.map((r) => r.requestId)).toEqual(["p10"]);
  });

  it("resumes mid-page, sees newly completed steps and suppresses mutations of reported steps", async () => {
    const f = await setup();
    const first = await decode(f, {}, 1);
    const resumed = await decode(f, { from: first.cursor });
    expect(resumed.records.map((r) => r.requestId)).toEqual(["p06", "p10"]);
    const db = f.open();
    message(db, "late", "s1", T0 + 7000, {
      role: "assistant",
      modelID: "test-model",
      time: { created: T0 + 7000 }
    });
    db.prepare("UPDATE part SET time_updated = ? WHERE id = 'p04'").run(T0 + 8000);
    db.close();
    const running = await decode(f, { from: resumed.cursor });
    expect(running.records).toEqual([]);
    const writer = f.open();
    part(
      writer,
      "p11",
      "late",
      "s1",
      T0 + 9000,
      step({ start: T0 + 7000, end: T0 + 9000 }, { input: 1, output: 2 }, 0)
    );
    writer.close();
    const finished = await decode(f, { from: running.cursor });
    expect(finished.records.map((r) => r.requestId)).toEqual(["p11"]);
    expect((await decode(f, { from: finished.cursor })).records).toEqual([]);
  });

  it("pages over more than 500 steps and resumes after row reuse and tied update times", async () => {
    const f = await setup();
    const db = f.open();
    db.exec("BEGIN");
    for (let i = 0; i < 505; i++) {
      part(
        db,
        `page-${String(i).padStart(4, "0")}`,
        "a1",
        "s1",
        T0 + 10000,
        step({ start: T0 + 9000, end: T0 + 10000 }, { input: i, output: 1 }, 0.001)
      );
    }
    db.exec("COMMIT");
    db.close();
    const first = await decode(f, {}, 502);
    const second = await decode(f, { from: first.cursor });
    expect(first.records.length + second.records.length).toBe(508);
    const writer = f.open();
    writer.prepare("DELETE FROM part WHERE id = 'page-0504'").run();
    part(
      writer,
      "page-0505",
      "a1",
      "s1",
      T0 + 11000,
      step({ start: T0 + 10000, end: T0 + 11000 }, { input: 1 }, 0.001)
    );
    writer.close();
    const third = await decode(f, { from: second.cursor });
    expect(third.records.map((r) => r.requestId)).toEqual(["page-0505"]);
  });

  it("does not charge copied fork steps or malformed rows and keeps new free requests", async () => {
    const f = await setup();
    const db = f.open();
    db.prepare("INSERT INTO session VALUES ('fork', NULL, 'Fork', '/work/project', '7.8.40', ?, ?, 0, 0)").run(
      T0 + 7000,
      T0 + 9000
    );
    message(db, "copy", "fork", T0 + 1000, { role: "assistant", time: { created: T0 + 1000 } });
    part(
      db,
      "copy-step",
      "copy",
      "fork",
      T0 + 7001,
      step({ start: T0 + 1000, end: T0 + 2000 }, { input: 10, output: 5 }, 0)
    );
    message(db, "free", "fork", T0 + 8000, { role: "assistant", time: { created: T0 + 8000 } });
    part(
      db,
      "free-step",
      "free",
      "fork",
      T0 + 9000,
      step({ start: T0 + 8000, end: T0 + 9000 }, { input: 1, output: 1 }, 0)
    );
    part(db, "orphan-step", "missing", "s1", T0 + 9000, step({ start: T0, end: T0 }, { input: 99 }, 0.1));
    db.prepare("INSERT INTO part VALUES ('broken', 'a1', 's1', ?, ?, '{')").run(T0 + 9000, T0 + 9000);
    db.close();
    expect((await decode(f)).records.map((r) => r.requestId)).toEqual(["p04", "p06", "p10", "free-step"]);
  });

  it("reports unsupported modern histories without double counting legacy mirrors", async () => {
    const f = await setup();
    const db = f.open();
    db.prepare("INSERT INTO session_message VALUES ('next', 's1', 'assistant', 1, ?, ?, '{}')").run(T0, T0);
    db.close();
    const read = await decode(f);
    expect(read.errors).toEqual(["UnknownFormatGeneration"]);
    expect(read.records).toHaveLength(3);
  });

  it("tracks WAL changes through the public scan and reports missing SQLite, missing roots and cancellation", async () => {
    const f = await setup();
    const sources = () =>
      collect(
        kiloUsageDecoder.sources(f.platform, {
          agent: "kilo",
          path: f.root,
          source: { kind: "default" }
        })
      );
    const listed = await sources();
    expect(listed[0]).toMatchObject({ path: f.path, id: "kilo.db" });
    const db = f.open();
    db.exec("PRAGMA journal_mode = WAL");
    message(db, "wal", "s1", T0 + 10000, { role: "assistant", time: { created: T0 + 10000 } });
    part(
      db,
      "wal-step",
      "wal",
      "s1",
      T0 + 11000,
      step({ start: T0 + 10000, end: T0 + 11000 }, { input: 1, output: 2 }, 0)
    );
    const wal = await f.platform.fs.stat(`${f.path}-wal`);
    const main = await f.platform.fs.stat(f.path);
    expect(wal?.kind).toBe("file");
    expect((await sources())[0]).toMatchObject({ mtimeMs: Math.max(wal!.mtimeMs, main!.mtimeMs) });
    expect((await decode(f)).records.map((record) => record.requestId)).toContain("wal-step");
    const options = {
      agents: ["kilo"],
      since: T0,
      providers: { usage: { kilo: kiloUsageDecoder }, identity: { kilo } }
    };
    // The public scan discovers the copied database in an isolated default home.
    const home = `${f.root}/home/.local/share/kilo`;
    await f.platform.fs.mkdir(home);
    db.close();
    await f.platform.fs.writeAtomic(`${home}/kilo.db`, await (await import("node:fs/promises")).readFile(f.path));
    const platform = { ...f.platform, home: `${f.root}/home` };
    const first = scanUsage(platform, { ...options });
    expect((await collect(first)).filter(isUsageRecord)).toHaveLength(4);
    expect((await collect(scanUsage(platform, { ...options, state: first.state }))).filter(isUsageRecord)).toHaveLength(
      0
    );
    const absent = await collect(kiloUsageDecoder.decode({ fs: f.platform.fs }, { path: f.path }));
    expect(absent).toMatchObject([{ error: { _tag: "SqliteUnavailable" } }]);
    expect(await collect(kiloUsageDecoder.decode(f.platform, { path: `${f.root}/missing.db` }))).toMatchObject([
      { error: { _tag: "SessionNotFound" } }
    ]);
    expect(
      await collect(
        kiloUsageDecoder.sources(f.platform, {
          agent: "kilo",
          path: `${f.root}/missing`,
          source: { kind: "default" }
        })
      )
    ).toMatchObject([{ error: { _tag: "RootMissing" } }]);
    const controller = new AbortController();
    controller.abort("stop");
    await expect(decode(f, { signal: controller.signal })).rejects.toBe("stop");
  });
});
