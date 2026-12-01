import { afterEach, describe, expect, it } from "vite-plus/test";
import { foldTranscript, isSessionHead, readOriginal, summarizeSession } from "@rivus/agent-kit-sessions/public";
import { kiloSessionAdapter } from "../src/sessions.js";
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

describe("Kilo SQLite sessions", () => {
  it("lists root sessions and preserves child lanes, step usage, request links and source pointers", async () => {
    const f = await setup();
    const heads = await collect(kiloSessionAdapter.discover(f.platform, f.root));
    expect(heads).toHaveLength(1);
    expect(heads[0]).toMatchObject({
      title: "Inspect the project",
      cwd: "/work/project",
      startedAt: T0
    });
    expect(heads.every(isSessionHead)).toBe(true);
    expect(
      kiloSessionAdapter.roots({
        agent: "kilo",
        path: "/data/kilo",
        source: { kind: "env", variable: "XDG_DATA_HOME" }
      })
    ).toEqual(["/data/kilo"]);
    expect(await kiloSessionAdapter.detect(f.platform, f.ref)).toBe(true);
    expect(await kiloSessionAdapter.detect(f.platform, { ...f.ref, sessionId: "missing" })).toBe(false);
    const loaded = await kiloSessionAdapter.load(f.platform, f.ref);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      return;
    }
    const transcript = loaded.value;
    expect(transcript.agents).toEqual([
      { id: "main" },
      { id: "child", parentId: "main", title: "Inspect a dependency" }
    ]);
    expect(transcript.events.filter((e) => e.kind === "request").map((e) => e.payload.usage?.totalTokens)).toEqual([
      21, 10, 5
    ]);
    expect(transcript.events.find((e) => e.kind === "reasoning")?.requestId).toBe("request:p04");
    expect(transcript.events.find((e) => e.kind === "assistant")?.requestId).toBe("request:p06");
    expect(foldTranscript(transcript)).toMatchObject({
      requests: 3,
      turns: 1,
      inputTokens: 26,
      outputTokens: 10,
      failedTools: 1,
      subagents: 1
    });
    expect(transcript.capabilities).toEqual(kiloSessionAdapter.capabilities);
    expect(transcript.events.find((event) => event.kind === "tool_result")?.payload.output).toBe("not found");
    for (const event of transcript.events) {
      expect(await readOriginal(f.platform, event.source)).toEqual({
        ok: true,
        value: event.original
      });
    }
    const summary = await summarizeSession(f.platform, f.ref, {
      providers: { sessions: { kilo: kiloSessionAdapter }, identity: { kilo } }
    });
    expect(summary).toEqual({ ok: true, value: foldTranscript(transcript) });
  });

  it("reads text and step usage from one SQLite snapshot during concurrent WAL writes", async () => {
    const f = await setup();
    const writer = f.open();
    writer.exec("PRAGMA journal_mode = WAL");
    let changed = false;
    let opens = 0;
    const platform = {
      ...f.platform,
      sqlite: {
        open: (...args: Parameters<NonNullable<typeof f.platform.sqlite>["open"]>) => {
          opens++;
          const db = f.platform.sqlite!.open(...args);
          return {
            exec: (sql: string) => db.exec(sql),
            close: () => db.close(),
            prepare(sql: string) {
              if (sql.startsWith("SELECT p.rowid") && !changed) {
                changed = true;
                writer.prepare("UPDATE part SET data = json_set(data, '$.tokens.input', 999) WHERE id = 'p04'").run();
              }
              return db.prepare(sql);
            }
          };
        }
      }
    };
    try {
      const loaded = await kiloSessionAdapter.load(platform, f.ref);
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) {
        return;
      }
      expect(opens).toBe(1);
      expect(changed).toBe(true);
      expect(loaded.value.events.find((event) => event.id === "p04")?.payload.usage).toMatchObject({ inputTokens: 14 });
    } finally {
      writer.close();
    }
  });

  it("orders parts by ID despite backwards stored clocks and prefers active elapsed duration", async () => {
    const f = await setup();
    const db = f.open();
    db.prepare("UPDATE part SET time_created = ? WHERE id = 'p02'").run(T0 + 99999);
    db.prepare("UPDATE part SET data = json_set(data, '$.time.elapsed', 0) WHERE id = 'p04'").run();
    db.close();
    const loaded = await kiloSessionAdapter.load(f.platform, f.ref);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      return;
    }
    const events = loaded.value.events;
    expect(events.findIndex((event) => event.kind === "reasoning")).toBeLessThan(
      events.findIndex((event) => event.kind === "tool_call")
    );
    expect(events.find((event) => event.id === "p04")?.payload.durationMs).toBe(0);
  });

  it("retains fork text but excludes copied requests, including zero-cost child history", async () => {
    const f = await setup();
    const db = f.open();
    db.prepare("UPDATE session SET time_created = ? WHERE id = 's1'").run(T0 + 4000);
    db.prepare("UPDATE part SET data = json_set(data, '$.cost', 0) WHERE id IN ('p04', 'p06')").run();
    message(db, "new", "s1", T0 + 7000, { role: "assistant", time: { created: T0 + 7000 } });
    part(db, "p11", "new", "s1", T0 + 7100, { type: "text", text: "New free answer" });
    part(db, "p12", "new", "s1", T0 + 8000, step({ start: T0 + 7000, end: T0 + 8000 }, { input: 2, output: 1 }, 0));
    db.close();
    const loaded = await kiloSessionAdapter.load(f.platform, f.ref);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      return;
    }
    expect(loaded.value.events.filter((e) => e.kind === "request").map((e) => e.id)).toEqual(["p10", "p12"]);
    expect(loaded.value.events.filter((e) => e.kind === "assistant").map((e) => e.payload.text)).toEqual([
      "The entry point is absent",
      "No dependency issue",
      "New free answer"
    ]);
  });

  it("keeps an unfinished next step's text without attributing it to a completed request", async () => {
    const f = await setup();
    const db = f.open();
    db.prepare("UPDATE message SET data = json_remove(data, '$.time.completed') WHERE id = 'a1'").run();
    part(db, "p06a", "a1", "s1", T0 + 3100, { type: "step-start" });
    part(db, "p06b", "a1", "s1", T0 + 3200, { type: "text", text: "Still working" });
    db.close();
    const loaded = await kiloSessionAdapter.load(f.platform, f.ref);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      return;
    }
    expect(
      loaded.value.events.find((event) => event.kind === "assistant" && event.payload.text === "Still working")
    ).not.toHaveProperty("requestId");
    expect(foldTranscript(loaded.value).inputTokens).toBe(26);
  });

  it("skips malformed/orphan parts and unknown messages without losing valid records", async () => {
    const f = await setup();
    const db = f.open();
    db.prepare("INSERT INTO message VALUES ('broken', 's1', ?, ?, '{')").run(T0 + 1, T0 + 1);
    part(db, "orphan", "missing", "s1", T0, { type: "text", text: "orphan" });
    part(db, "broken-child", "broken", "s1", T0, { type: "text", text: "unreadable parent" });
    db.prepare("INSERT INTO part VALUES ('bad', 'a1', 's1', ?, ?, '{')").run(T0 + 1, T0 + 1);
    part(db, "unknown", "a1", "s1", T0 + 1, { type: "future-part" });
    part(db, "synthetic", "u1", "s1", T0, {
      type: "text",
      text: "Continue internally",
      synthetic: true
    });
    part(db, "ignored", "u1", "s1", T0, { type: "text", text: "Not a prompt", ignored: true });
    db.close();
    const loaded = await kiloSessionAdapter.load(f.platform, f.ref);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      return;
    }
    expect(foldTranscript(loaded.value).turns).toBe(1);
    expect(loaded.value.skipped.map((r) => r.reason)).toEqual(
      expect.arrayContaining(["invalid-json", "orphaned-part", "part:future-part"])
    );
    expect(loaded.value.skipped.filter((row) => row.reason === "orphaned-part")).toHaveLength(2);
    expect(foldTranscript(loaded.value).inputTokens).toBe(26);
  });

  it("accepts dual-written mirrors but rejects next-generation histories and queued-only inputs", async () => {
    const f = await setup();
    const db = f.open();
    const insert = db.prepare("INSERT INTO session_message VALUES (?, 's1', ?, ?, ?, ?, '{}')");
    insert.run("mirror", "compaction", 1, T0, T0);
    insert.run("stale", "assistant", null, T0, T0);
    expect((await kiloSessionAdapter.load(f.platform, f.ref)).ok).toBe(true);
    insert.run("modern", "assistant", 2, T0, T0);
    expect(await kiloSessionAdapter.load(f.platform, f.ref)).toMatchObject({
      ok: false,
      error: { _tag: "UnknownFormatGeneration" }
    });
    db.exec("DELETE FROM session_message; DELETE FROM part; DELETE FROM message");
    db.prepare("INSERT INTO session_input VALUES ('input', 's1', '{}', 'follow-up', 1, NULL, ?)").run(T0);
    expect(await kiloSessionAdapter.load(f.platform, f.ref)).toMatchObject({
      ok: false,
      error: { _tag: "UnknownFormatGeneration" }
    });
    db.close();
  });

  it("keeps orphans and parent cycles discoverable and propagates cancellation", async () => {
    const f = await setup();
    const db = f.open();
    db.exec("UPDATE session SET parent_id = 'child' WHERE id = 's1'");
    db.close();
    expect(
      (await collect(kiloSessionAdapter.discover(f.platform, f.root)))
        .filter(isSessionHead)
        .map((head) => head.ref.sessionId)
    ).toEqual(["child"]);
    const loaded = await kiloSessionAdapter.load(f.platform, f.ref);
    expect(loaded.ok && loaded.value.agents.length).toBe(2);
    const controller = new AbortController();
    const reason = new Error("cancelled");
    controller.abort(reason);
    await expect(kiloSessionAdapter.load(f.platform, f.ref, { signal: controller.signal })).rejects.toBe(reason);
    expect(await kiloSessionAdapter.load(f.platform, { ...f.ref, sessionId: "absent" })).toMatchObject({
      ok: false,
      error: { _tag: "SessionNotFound" }
    });
    expect(await kiloSessionAdapter.load({ fs: f.platform.fs }, f.ref)).toMatchObject({
      ok: false,
      error: { _tag: "ReadFailed" }
    });
  });
});
