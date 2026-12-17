import { chmod, copyFile, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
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

const v2Root = posix.join(tempRoot, "v2");
await mkdir(v2Root, { recursive: true });
const v2DbPath = posix.join(v2Root, "opencode.db");

function createV2Database(): { sessions: ConformanceSession[] } {
  const db = new DatabaseSync(v2DbPath);
  db.exec(`
    create table session (
      id text primary key,
      title text not null,
      directory text not null,
      time_created integer not null,
      time_updated integer not null,
      version text not null
    );
    create table message (
      id text primary key,
      session_id text not null,
      time_created integer not null,
      data text not null
    );
    create table part (
      id text primary key,
      message_id text not null,
      session_id text not null,
      time_created integer not null,
      data text not null
    );
    create table session_v2 (
      id text primary key,
      parent_id text,
      title text,
      directory text not null,
      time_created integer not null,
      time_updated integer not null,
      version text not null
    );
    create table session_message (
      id text primary key,
      session_id text not null,
      type text not null,
      seq integer not null,
      time_created integer not null,
      time_updated integer not null,
      data text not null
    );
    create table session_part (
      message_id text not null,
      session_id text not null,
      ordinal integer not null,
      type text not null,
      call_id text,
      time_created integer not null,
      time_updated integer not null,
      data text not null,
      primary key (message_id, ordinal)
    );
  `);
  // Legacy row that must be ignored once session_v2 / session_message / session_part exist.
  db.prepare(
    "insert into session (id, title, directory, time_created, time_updated, version) values (?, ?, ?, ?, ?, ?)"
  ).run("ses_stale_v1", "Stale", "/u/me/work", 100, 100, "1.18.5");

  const session = db.prepare(
    "insert into session_v2 (id, parent_id, title, directory, time_created, time_updated, version) values (?, ?, ?, ?, ?, ?, ?)"
  );
  const message = db.prepare(
    "insert into session_message (id, session_id, type, seq, time_created, time_updated, data) values (?, ?, ?, ?, ?, ?, ?)"
  );
  const part = db.prepare(
    "insert into session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) values (?, ?, ?, ?, ?, ?, ?, ?)"
  );

  // Native v2 session with session_part rows, tool completion + error, compaction with tokens, control rows and a child lane.
  session.run("ses_v2_native", null, "Native v2 session", "/u/me/work", 1000, 6000, "2.5.1");
  message.run(
    "msg_u1",
    "ses_v2_native",
    "user",
    1,
    1000,
    1000,
    JSON.stringify({ text: "hello v2", time: { created: 1000 } })
  );
  message.run(
    "msg_a1",
    "ses_v2_native",
    "assistant",
    2,
    2000,
    3000,
    JSON.stringify({
      model: { id: "gemini-4-neon", providerID: "google-ai-plan", variant: "xhigh" },
      finish: "tool-calls",
      content: [],
      time: { created: 2000, completed: 3000 },
      tokens: { input: 20, output: 10, reasoning: 5, cache: { read: 80, write: 0 } }
    })
  );
  part.run(
    "msg_a1",
    "ses_v2_native",
    0,
    "reasoning",
    null,
    2100,
    2200,
    JSON.stringify({ type: "reasoning", text: "plan", time: { created: 2100, completed: 2200 } })
  );
  part.run(
    "msg_a1",
    "ses_v2_native",
    1,
    "tool",
    "call_ok",
    2300,
    2400,
    JSON.stringify({
      type: "tool",
      id: "call_ok",
      name: "shell",
      time: { created: 2300, completed: 2400 },
      state: { status: "completed", input: { command: "pwd" }, content: [{ type: "text", text: "/u/me/work" }] }
    })
  );
  part.run(
    "msg_a1",
    "ses_v2_native",
    2,
    "tool",
    "call_err",
    2500,
    2600,
    JSON.stringify({
      type: "tool",
      id: "call_err",
      name: "read",
      time: { created: 2500, completed: 2600 },
      state: { status: "error", input: { path: "/missing" }, error: { type: "tool.execution", message: "not found" } }
    })
  );
  part.run("msg_a1", "ses_v2_native", 3, "text", null, 2700, 2800, JSON.stringify({ type: "text", text: "done" }));
  message.run(
    "msg_cmp1",
    "ses_v2_native",
    "compaction",
    3,
    4000,
    4005,
    JSON.stringify({
      status: "completed",
      reason: "auto",
      preCompactTokenCount: 500,
      model: { id: "gemini-4-neon", providerID: "google-ai-plan" },
      time: { created: 4000 },
      tokens: { input: 5, output: 3, reasoning: 2, cache: { read: 45, write: 0 } }
    })
  );
  message.run(
    "msg_idle1",
    "ses_v2_native",
    "idle",
    4,
    4100,
    4100,
    JSON.stringify({ outcome: "succeeded", time: { created: 4100 } })
  );

  session.run("ses_v2_child", "ses_v2_native", "Review", "/u/me/work", 3100, 3500, "2.5.1");
  message.run(
    "msg_cu1",
    "ses_v2_child",
    "user",
    1,
    3100,
    3100,
    JSON.stringify({ text: "subagent prompt", time: { created: 3100 } })
  );
  message.run(
    "msg_ca1",
    "ses_v2_child",
    "assistant",
    2,
    3200,
    3500,
    JSON.stringify({
      model: { id: "gemini-4-hydrogen", providerID: "google-ai-plan" },
      finish: "stop",
      content: [],
      time: { created: 3200, completed: 3500 },
      tokens: { input: 10, output: 4, reasoning: 1, cache: { read: 20, write: 0 } }
    })
  );
  part.run(
    "msg_ca1",
    "ses_v2_child",
    0,
    "text",
    null,
    3400,
    3500,
    JSON.stringify({ type: "text", text: "subagent ok" })
  );

  // Migrated v1->v2 session: parts live inline in session_message.data.content with no session_part rows.
  session.run("ses_v2_migrated", null, "Migrated session", "/u/me/work", 7000, 8000, "1.18.5");
  message.run(
    "msg_mu1",
    "ses_v2_migrated",
    "user",
    1,
    7000,
    7000,
    JSON.stringify({ text: "migrated prompt", time: { created: 7000 } })
  );
  message.run(
    "msg_ma1",
    "ses_v2_migrated",
    "assistant",
    2,
    7100,
    7500,
    JSON.stringify({
      model: { id: "deepseek-v4-pro", providerID: "deepseek" },
      finish: "stop",
      time: { created: 7100, completed: 7500 },
      tokens: { input: 12, output: 6, reasoning: 2, cache: { read: 88, write: 0 } },
      content: [
        { type: "reasoning", text: "inline thought", time: { created: 7200, completed: 7250 } },
        {
          type: "tool",
          id: "call_inline",
          name: "read",
          time: { created: 7300, completed: 7350 },
          state: { status: "completed", input: { filePath: "/a" }, content: [{ type: "text", text: "file body" }] }
        },
        { type: "text", text: "inline answer" }
      ]
    })
  );
  message.run(
    "msg_mcmp",
    "ses_v2_migrated",
    "compaction",
    3,
    7600,
    7600,
    JSON.stringify({ status: "completed", reason: "manual", time: { created: 7600 } })
  );
  db.close();

  const keys = (count: number): string[] => Array.from({ length: count }, (_, index) => `${v2DbPath}\0${index + 1}`);
  return {
    sessions: [
      {
        path: v2DbPath,
        sessionId: "ses_v2_native",
        // root: 1 session + 4 messages + 4 parts = 9; child: 1 session + 2 messages + 1 part = 4; total = 13
        records: 13,
        recordKeys: keys(13),
        capabilities: ["requests", "usage", "durations", "reasoning", "compaction", "compactionTokens", "subagents"],
        compactionShadowing: false
      },
      {
        path: v2DbPath,
        sessionId: "ses_v2_migrated",
        // 1 session + 3 messages + 0 parts = 4
        records: 4,
        recordKeys: keys(4),
        capabilities: ["requests", "usage", "durations", "reasoning", "compaction"],
        compactionShadowing: false
      }
    ]
  };
}

const { sessions: v2Sessions } = createV2Database();

describe("opencode conformance (sqlite v2)", () => {
  const platform = createNodePlatform({ home: v2Root });
  const checks = sessionAdapterConformance(opencodeSessionAdapter, {
    platform,
    root: v2Root,
    sessions: v2Sessions,
    listsRoot: false
  });
  for (const { name, run } of checks) {
    it(`${name}`, async () => {
      await expect(run()).resolves.toBeUndefined();
    });
  }
});

describe("opencode adapter (v2)", () => {
  const platform = createNodePlatform({ home: v2Root });

  it("extracts v2 tool content/error output, compaction usage, migrated inline parts and subagent lanes", async () => {
    const native = await opencodeSessionAdapter.load(platform, {
      agent: "opencode",
      path: v2DbPath,
      sessionId: "ses_v2_native"
    });
    expect(native.ok).toBe(true);
    if (!native.ok) {
      return;
    }
    expect(native.value.agentVersion).toBe("2.5.1");
    expect(native.value.agents).toEqual([{ id: "main" }, { id: "ses_v2_child", parentId: "main", title: "Review" }]);
    const toolResults = native.value.events.filter((event) => event.kind === "tool_result");
    expect(toolResults.map((event) => event.payload)).toEqual([
      { callId: "call_ok", output: "/u/me/work" },
      { callId: "call_err", output: "not found", isError: true }
    ]);
    expect(toolResults[0]?.source.sqlite?.table).toBe("session_part");
    expect(foldTranscript(native.value)).toEqual({
      turns: 1,
      requests: 3,
      inputTokens: 180,
      outputTokens: 25,
      durationMs: 1300,
      tokensPerSecond: (20 * 1000) / 1300,
      compactions: 1,
      subagents: 1,
      failedTools: 1,
      contextShape: [100, 30, 50]
    });

    const migrated = await opencodeSessionAdapter.load(platform, {
      agent: "opencode",
      path: v2DbPath,
      sessionId: "ses_v2_migrated"
    });
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) {
      return;
    }
    expect(migrated.value.events.map((event) => event.kind)).toEqual([
      "user",
      "request",
      "reasoning",
      "tool_call",
      "tool_result",
      "assistant",
      "compaction"
    ]);
    const inlineResult = migrated.value.events.find((event) => event.kind === "tool_result");
    expect(inlineResult?.kind === "tool_result" ? inlineResult.payload : undefined).toEqual({
      callId: "call_inline",
      output: "file body"
    });
    expect(migrated.value.events.find((event) => event.kind === "compaction")?.payload).toEqual({ trigger: "manual" });
  });

  it("summarizes v2 sessions without materializing session_message data", async () => {
    const ref = { agent: "opencode", path: v2DbPath, sessionId: "ses_v2_native" };
    const loaded = await opencodeSessionAdapter.load(platform, ref);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      return;
    }
    const base = platform.sqlite!;
    const guarded: SessionPlatform = {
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
                get: (...params: Parameters<typeof statement.get>) => statement.get(...params),
                all: (...params: Parameters<typeof statement.all>) => {
                  if (/from\s+session_message(?:\s|$)/i.test(sql) && /\bdata\b/.test(sql)) {
                    throw new Error(`materialized session_message data: ${sql}`);
                  }
                  return statement.all(...params);
                }
              };
            },
            close: () => db.close()
          };
        }
      }
    };
    const summary = await opencodeSessionAdapter.summarize!(guarded, ref, { prompts: { limit: 5, maxChars: 50 } });
    expect(summary).toStrictEqual({
      ok: true,
      value: {
        ...foldTranscript(loaded.value),
        requestUsage: sessionRequestUsage(loaded.value),
        prompts: sessionPrompts(loaded.value, { limit: 5, maxChars: 50 })
      }
    });
  });
});
