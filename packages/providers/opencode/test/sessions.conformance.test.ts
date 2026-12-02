import { chmod, copyFile, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
// The kit joins with `/`, also onto a Windows temp root, so expected paths are joined the same way.
import { posix } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { createNodePlatform } from "@rivus/agent-kit-platform-node/public";
import {
  foldTranscript,
  isSessionHead,
  sessionPrompts,
  sessionRequestUsage,
  type SessionPlatform
} from "@rivus/agent-kit-sessions/public";
import { sessionAdapterConformance, type ConformanceSession } from "@rivus/agent-kit-testing/public";
import { opencodeSessionAdapter } from "../src/sessions.js";

const tempRoot = await mkdtemp(posix.join(tmpdir(), "agent-kit-opencode-"));
afterAll(() => rm(tempRoot, { recursive: true, force: true }));

const dbPath = posix.join(tempRoot, "opencode.db");

function createDatabase(): { sessions: ConformanceSession[]; ghostPartRowid: number } {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    create table session (
      rowid integer primary key,
      id text not null,
      title text not null,
      directory text not null,
      time_created integer not null,
      time_updated integer not null,
      version text not null
    );
    create table message (
      rowid integer primary key,
      id text not null,
      session_id text not null,
      time_created integer not null,
      data text not null
    );
    create table part (
      rowid integer primary key,
      id text not null,
      message_id text not null,
      session_id text not null,
      time_created integer not null,
      data text not null
    );
  `);
  const session = db.prepare(
    "insert into session (id, title, directory, time_created, time_updated, version) values (?, ?, ?, ?, ?, ?)"
  );
  const message = db.prepare("insert into message (id, session_id, time_created, data) values (?, ?, ?, ?)");
  const part = db.prepare("insert into part (id, message_id, session_id, time_created, data) values (?, ?, ?, ?, ?)");

  session.run("ses_plain", "Plain session", "/u/me/work", 1000, 3000, "1.18.5");
  message.run("msg_u1", "ses_plain", 1000, JSON.stringify({ role: "user", time: { created: 1000 } }));
  part.run("prt_t1", "msg_u1", "ses_plain", 1000, JSON.stringify({ type: "text", text: "hello" }));
  message.run(
    "msg_a1",
    "ses_plain",
    2000,
    JSON.stringify({
      role: "assistant",
      tokens: { input: 10, output: 5, reasoning: 2, total: 17, cache: { read: 0, write: 0 } },
      modelID: "test-model",
      providerID: "test",
      finish: "tool-calls",
      time: { created: 2000, completed: 3000 }
    })
  );
  part.run("prt_r1", "msg_a1", "ses_plain", 2100, JSON.stringify({ type: "reasoning", text: "think" }));
  part.run("prt_x1", "msg_a1", "ses_plain", 2200, JSON.stringify({ type: "text", text: "hi" }));
  part.run(
    "prt_c1",
    "msg_a1",
    "ses_plain",
    2300,
    JSON.stringify({
      type: "tool",
      tool: "read",
      callID: "call-1",
      state: { status: "completed", input: { path: "/a" }, output: "ok" }
    })
  );
  part.run("prt_s1", "msg_a1", "ses_plain", 2400, JSON.stringify({ type: "step-start" }));
  // A part whose message row does not exist: the loader counts it as skipped instead of dropping it.
  const ghost = part.run("prt_o1", "msg_ghost", "ses_plain", 2500, JSON.stringify({ type: "text", text: "ghost" }));
  const ghostPartRowid = Number(ghost.lastInsertRowid);

  session.run("ses_unknown", "Unknown part", "/u/me/work", 4000, 5000, "1.18.5");
  message.run("msg_u2", "ses_unknown", 4000, JSON.stringify({ role: "user", time: { created: 4000 } }));
  part.run("prt_t2", "msg_u2", "ses_unknown", 4000, JSON.stringify({ type: "text", text: "again" }));
  message.run(
    "msg_a2",
    "ses_unknown",
    5000,
    JSON.stringify({
      role: "assistant",
      tokens: { input: 1, output: 1, total: 2, cache: { read: 0, write: 0 } },
      modelID: "test-model",
      providerID: "test",
      finish: "stop",
      time: { created: 5000, completed: 5100 }
    })
  );
  part.run("prt_z1", "msg_a2", "ses_unknown", 5100, JSON.stringify({ type: "mystery" }));
  db.exec("ALTER TABLE session ADD COLUMN parent_id TEXT");
  db.prepare(
    "INSERT INTO session (id, parent_id, title, directory, time_created, time_updated, version) VALUES (?, ?, '', '', 10000, 10000, '')"
  ).run("ses_features", null);
  db.prepare(
    "INSERT INTO session (id, parent_id, title, directory, time_created, time_updated, version) VALUES (?, ?, '', '', 10000, 10000, '')"
  ).run("ses_child", "ses_features");
  db.prepare("INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)").run(
    "msg_features",
    "ses_features",
    10000,
    JSON.stringify({ role: "user" })
  );
  // The shared SQLite capability set also accepts explicit boundary token metadata.
  db.prepare("INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)").run(
    "part_features",
    "msg_features",
    "ses_features",
    10000,
    JSON.stringify({ type: "compaction", auto: true, preCompactTokenCount: 100 })
  );
  db.close();

  const rows = new DatabaseSync(dbPath, { readOnly: true });
  const keysFor = (sessionId: string): string[] => {
    const out: string[] = [`${dbPath}\0${1}`];
    let line = 2;
    const messages = rows
      .prepare("select id from message where session_id = ? order by time_created, id")
      .all(sessionId);
    for (const message of messages) {
      out.push(`${dbPath}\0${line++}`);
      const parts = rows
        .prepare("select id from part where message_id = ? order by time_created, id")
        .all(String(message.id));
      for (let index = 0; index < parts.length; index++) {
        out.push(`${dbPath}\0${line++}`);
      }
    }
    // Parts no message row owns: the loader counts them as skipped after the messages, in part order.
    const orphaned = rows
      .prepare(
        "select id from part where session_id = ? and message_id not in (select id from message where session_id = ?) order by time_created, id"
      )
      .all(sessionId, sessionId);
    for (let index = 0; index < orphaned.length; index++) {
      out.push(`${dbPath}\0${line++}`);
    }
    return out;
  };
  const sessions: ConformanceSession[] = [
    {
      path: dbPath,
      sessionId: "ses_features",
      records: 4,
      recordKeys: [1, 2, 3, 4].map((line) => `${dbPath}\0${line}`),
      capabilities: ["compaction", "compactionTokens", "subagents"],
      compactionShadowing: false
    },
    {
      path: dbPath,
      sessionId: "ses_plain",
      records: 8,
      recordKeys: keysFor("ses_plain"),
      capabilities: ["requests", "usage", "durations", "reasoning"]
    },
    {
      path: dbPath,
      sessionId: "ses_unknown",
      records: 5,
      recordKeys: keysFor("ses_unknown"),
      capabilities: ["requests", "usage", "durations"]
    }
  ];
  rows.close();
  return { sessions, ghostPartRowid };
}

const { sessions, ghostPartRowid } = createDatabase();

describe("opencode conformance (sqlite)", () => {
  const platform = createNodePlatform({ home: tempRoot });
  const checks = sessionAdapterConformance(opencodeSessionAdapter, {
    platform,
    root: tempRoot,
    sessions,
    listsRoot: false
  });
  for (const { name, run } of checks) {
    it(`${name}`, async () => {
      await expect(run()).resolves.toBeUndefined();
    });
  }
});

describe("opencode adapter", () => {
  const platform = createNodePlatform({ home: tempRoot });

  it("reads automatic/manual compactions and nested sessions using upstream parent_id and completion times", async () => {
    const treePath = posix.join(tempRoot, "tree.db");
    await copyFile(dbPath, treePath);
    const db = new DatabaseSync(treePath);
    const session = db.prepare(
      "INSERT INTO session (id, parent_id, title, directory, time_created, time_updated, version) VALUES (?, ?, ?, '', 1, 6000, '')"
    );
    session.run("child", "ses_plain", "Investigate");
    session.run("nested", "child", "Verify");
    session.run("orphan", "missing", "Orphan");
    const message = db.prepare("INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)");
    const part = db.prepare("INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)");
    part.run("compact-auto", "msg_u1", "ses_plain", 1000, JSON.stringify({ type: "compaction", auto: true }));
    part.run("compact-manual", "msg_u1", "ses_plain", 1100, JSON.stringify({ type: "compaction", auto: false }));
    for (const [id, at] of [
      ["child", 1500],
      ["nested", 2500]
    ] as const) {
      message.run(`${id}-user`, id, at, JSON.stringify({ role: "user", time: { created: at } }));
      part.run(`${id}-text`, `${id}-user`, id, at, JSON.stringify({ type: "text", text: "child prompt" }));
      message.run(
        `${id}-request`,
        id,
        at,
        JSON.stringify({
          role: "assistant",
          time: { created: at, completed: at + 100 },
          tokens: { input: 1, output: 2, reasoning: 1, cache: { read: 3, write: 4 } }
        })
      );
    }
    db.close();
    const ref = { agent: "opencode", path: treePath, sessionId: "ses_plain" };
    const loaded = await opencodeSessionAdapter.load(platform, ref);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      return;
    }
    const transcript = loaded.value;
    expect(transcript.agents).toEqual([
      { id: "main" },
      { id: "child", parentId: "main", title: "Investigate" },
      { id: "nested", parentId: "child", title: "Verify" }
    ]);
    expect(transcript.events.filter((event) => event.kind === "compaction").map((event) => event.payload)).toEqual([
      { trigger: "auto" },
      { trigger: "manual" }
    ]);
    expect(transcript.capabilities).toEqual(["requests", "usage", "durations", "reasoning", "compaction", "subagents"]);
    const prompts = { limit: 10, maxChars: 100 };
    expect(await opencodeSessionAdapter.summarize!(platform, ref, { prompts })).toEqual({
      ok: true,
      value: {
        ...foldTranscript(transcript),
        requestUsage: sessionRequestUsage(transcript),
        prompts: sessionPrompts(transcript, prompts)
      }
    });
    expect(foldTranscript(transcript)).toEqual({
      turns: 1,
      requests: 3,
      inputTokens: 26,
      outputTokens: 13,
      durationMs: 1200,
      // Every request pairs its output tokens (reasoning included) with its duration: 13 over 1200 ms.
      tokensPerSecond: (13 * 1000) / 1200,
      compactions: 2,
      subagents: 2,
      failedTools: 0,
      contextShape: [8, 10, 8]
    });
  });

  it("keeps the version and pairs a tool call with its result", async () => {
    const result = await opencodeSessionAdapter.load(platform, {
      agent: "opencode",
      path: dbPath,
      sessionId: "ses_plain"
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.agentVersion).toBe("1.18.5");
    const call = result.value.events.find((event) => event.kind === "tool_call");
    const out = result.value.events.find((event) => event.kind === "tool_result");
    expect(call?.kind === "tool_call" ? call.payload.callId : undefined).toBe("call-1");
    expect(out?.kind === "tool_result" ? out.payload.callId : undefined).toBe("call-1");
    expect(call?.source.sqlite?.table).toBe("part");
  });

  it("counts a part whose message row is missing as skipped", async () => {
    const result = await opencodeSessionAdapter.load(platform, {
      agent: "opencode",
      path: dbPath,
      sessionId: "ses_plain"
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const orphaned = result.value.skipped.filter((skip) => skip.reason === "orphaned-part");
    expect(orphaned).toHaveLength(1);
    expect(orphaned[0]).toMatchObject({ source: { sqlite: { table: "part", rowid: ghostPartRowid } } });
  });

  it("summarizes without materializing the transcript", async () => {
    const ref = { agent: "opencode", path: dbPath, sessionId: "ses_plain" };
    const loaded = await opencodeSessionAdapter.load(platform, ref);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      return;
    }
    const base = platform.sqlite;
    // The bounded summarize fetches each message's data by rowid through `get`; an `all` that selects the message
    // table with its `data` column materializes the whole transcript.
    const guarded: SessionPlatform = {
      ...platform,
      sqlite: {
        open: (path, options) => {
          const db = base!.open(path, options);
          const prepare = db.prepare.bind(db);
          return {
            exec: (sql) => db.exec(sql),
            prepare: (sql) => {
              const statement = prepare(sql);
              const guard = (): void => {
                if (/from\s+message(?:\s|$)/i.test(sql) && /\bdata\b/.test(sql)) {
                  throw new Error(`materialized message data: ${sql}`);
                }
              };
              return {
                run: (...params: Parameters<typeof statement.run>) => statement.run(...params),
                get: (...params: Parameters<typeof statement.get>) => statement.get(...params),
                all: (...params: Parameters<typeof statement.all>) => {
                  guard();
                  return statement.all(...params);
                }
              };
            },
            close: () => db.close()
          };
        }
      }
    };
    const summary = await opencodeSessionAdapter.summarize!(guarded, ref);
    expect(summary.ok).toBe(true);
    if (!summary.ok) {
      return;
    }
    expect(summary.value).toStrictEqual({
      ...foldTranscript(loaded.value),
      requestUsage: sessionRequestUsage(loaded.value)
    });
  });

  it("rejects with signal.reason when summarize is aborted before or during the pass", async () => {
    const ref = { agent: "opencode", path: dbPath, sessionId: "ses_plain" };
    const reason = new Error("stop-opencode");
    const preAborted = new AbortController();
    preAborted.abort(reason);
    await expect(opencodeSessionAdapter.summarize!(platform, ref, { signal: preAborted.signal })).rejects.toBe(reason);

    const midController = new AbortController();
    const midReason = new Error("mid-opencode");
    const base = platform.sqlite!;
    let messageReads = 0;
    const abortingPlatform: SessionPlatform = {
      ...platform,
      sqlite: {
        open: (path, options) => {
          const db = base.open(path, options);
          const prepare = db.prepare.bind(db);
          return {
            exec: (sql) => db.exec(sql),
            prepare: (sql) => {
              const statement = prepare(sql);
              return {
                run: (...params: Parameters<typeof statement.run>) => statement.run(...params),
                get: (...params: Parameters<typeof statement.get>) => {
                  const row = statement.get(...params);
                  if (/from\s+message(?:\s|$)/i.test(sql) && ++messageReads === 1) {
                    midController.abort(midReason);
                  }
                  return row;
                },
                all: (...params: Parameters<typeof statement.all>) => statement.all(...params)
              };
            },
            close: () => db.close()
          };
        }
      }
    };
    await expect(
      opencodeSessionAdapter.summarize!(abortingPlatform, ref, { signal: midController.signal })
    ).rejects.toBe(midReason);
  });

  // The conformance suite injects these failures, since Windows cannot make a directory unreadable with chmod and
  // root bypasses permission checks; here the file system itself denies the root.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "lists the sessions of a root it cannot list, and reports a root it cannot enter as the root's own failure",
    async () => {
      const root = await mkdtemp(posix.join(tmpdir(), "agent-kit-opencode-root-"));
      try {
        await copyFile(dbPath, posix.join(root, "opencode.db"));
        // Execute without read: the directory cannot be listed, but the database below it opens.
        await chmod(root, 0o111);
        const listed = [];
        for await (const item of opencodeSessionAdapter.discover(platform, root)) {
          listed.push(item);
        }
        expect(listed.every(isSessionHead)).toBe(true);
        const sessionIds = (refs: readonly { readonly sessionId?: string }[]): string[] =>
          refs.flatMap((ref) => (ref.sessionId === undefined ? [] : [ref.sessionId]));
        expect(sessionIds(listed.filter(isSessionHead).map((head) => head.ref)).toSorted()).toEqual(
          sessionIds(sessions).toSorted()
        );
        await chmod(root, 0o000);
        const denied = [];
        for await (const item of opencodeSessionAdapter.discover(platform, root)) {
          denied.push(item);
        }
        expect(denied).toEqual([
          {
            ref: { agent: "opencode", path: root },
            error: {
              _tag: "ReadFailed",
              path: root,
              message: `EACCES: permission denied, stat '${posix.join(root, "opencode.db")}'`,
              cause: expect.any(Error)
            }
          }
        ]);
      } finally {
        await chmod(root, 0o700).catch(() => undefined);
        await rm(root, { recursive: true, force: true });
      }
    }
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "names the database, not the root, when the root can be entered and only the database is out of reach",
    async () => {
      const root = await mkdtemp(posix.join(tmpdir(), "agent-kit-opencode-db-"));
      const locked = await mkdtemp(posix.join(tmpdir(), "agent-kit-opencode-locked-"));
      const file = posix.join(root, "opencode.db");
      const discoverOn = async (): Promise<unknown[]> => {
        const items: unknown[] = [];
        for await (const item of opencodeSessionAdapter.discover(platform, root)) {
          items.push(item);
        }
        return items;
      };
      try {
        await copyFile(dbPath, file);
        // The database can be stat'ed but not opened.
        await chmod(file, 0o000);
        expect(await discoverOn()).toEqual([
          {
            ref: { agent: "opencode", path: file },
            error: {
              _tag: "ReadFailed",
              path: file,
              message: "unable to open database file",
              cause: expect.any(Error)
            }
          }
        ]);
        // One that links into a directory the user cannot enter cannot even be stat'ed, while the link itself
        // can, so the root is not the one to fix.
        await rm(file);
        await symlink(posix.join(locked, "opencode.db"), file);
        await chmod(locked, 0o000);
        expect(await discoverOn()).toEqual([
          {
            ref: { agent: "opencode", path: file },
            error: {
              _tag: "ReadFailed",
              path: file,
              message: `EACCES: permission denied, stat '${file}'`,
              cause: expect.any(Error)
            }
          }
        ]);
      } finally {
        await chmod(locked, 0o700).catch(() => undefined);
        await rm(locked, { recursive: true, force: true });
        await rm(root, { recursive: true, force: true });
      }
    }
  );
});
