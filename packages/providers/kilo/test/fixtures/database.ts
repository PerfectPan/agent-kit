import type { SqliteDatabase } from "@rivus/agent-kit-sessions/spi";

export const T0 = 1795651200000;

export function message(
  db: SqliteDatabase,
  id: string,
  sid: string,
  time: number,
  value: unknown,
): void {
  db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(
    id,
    sid,
    time,
    time,
    JSON.stringify(value),
  );
}
export function part(
  db: SqliteDatabase,
  id: string,
  mid: string,
  sid: string,
  time: number,
  value: unknown,
): void {
  db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)").run(
    id,
    mid,
    sid,
    time,
    time,
    JSON.stringify(value),
  );
}
export function step(time: { start: number; end: number }, tokens: unknown, cost: number): object {
  return {
    type: "step-finish",
    reason: "stop",
    tokens,
    cost,
    time,
    model: { modelID: "test-model", providerID: "test" },
  };
}

/** Synthetic subset of Kilo 7.8.40's schema, including empty next-generation tables. */
export function createKiloFixture(db: SqliteDatabase): void {
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT NOT NULL, directory TEXT NOT NULL,
      version TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
      cost REAL DEFAULT 0, tokens_input INTEGER DEFAULT 0);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL,
      seq INTEGER, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE session_input (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, prompt TEXT NOT NULL,
      delivery TEXT NOT NULL, admitted_seq INTEGER NOT NULL, promoted_seq INTEGER, time_created INTEGER NOT NULL);
    CREATE TABLE event (id TEXT PRIMARY KEY, aggregate_id TEXT, type TEXT, data TEXT);
  `);
  const session = db.prepare(
    "INSERT INTO session VALUES (?, ?, ?, '/work/project', '7.8.40', ?, ?, 999, 9999)",
  );
  session.run("s1", null, "Inspect the project", T0, T0 + 6000);
  session.run("child", "s1", "Inspect a dependency", T0 + 4000, T0 + 6000);
  message(db, "u1", "s1", T0, { role: "user", time: { created: T0 } });
  part(db, "p01", "u1", "s1", T0, { type: "text", text: "Inspect the project" });
  message(db, "a1", "s1", T0 + 1000, {
    role: "assistant",
    modelID: "stale-model",
    providerID: "test",
    time: { created: T0 + 1000, completed: T0 + 3000 },
    cost: 999,
    tokens: { input: 8, output: 2 },
  });
  part(db, "p02", "a1", "s1", T0 + 1100, { type: "reasoning", text: "Read the entry point" });
  part(db, "p03", "a1", "s1", T0 + 1200, {
    type: "tool",
    tool: "read",
    callID: "call-1",
    state: {
      status: "error",
      input: { path: "missing.ts" },
      error: "not found",
      time: { start: T0 + 1200, end: T0 + 1300 },
    },
  });
  part(
    db,
    "p04",
    "a1",
    "s1",
    T0 + 2000,
    step(
      { start: T0 + 1000, end: T0 + 2000 },
      { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 1 } },
      0.01,
    ),
  );
  part(db, "p05", "a1", "s1", T0 + 2100, { type: "text", text: "The entry point is absent" });
  part(
    db,
    "p06",
    "a1",
    "s1",
    T0 + 3000,
    step({ start: T0 + 2000, end: T0 + 3000 }, { input: 8, output: 2 }, 0.002),
  );
  message(db, "u2", "s1", T0 + 3500, { role: "user" });
  part(db, "p07", "u2", "s1", T0 + 3500, { type: "compaction", auto: true });
  message(db, "cu", "child", T0 + 4000, { role: "user" });
  part(db, "p08", "cu", "child", T0 + 4000, { type: "text", text: "Inspect this dependency" });
  message(db, "ca", "child", T0 + 5000, {
    role: "assistant",
    modelID: "test-model",
    providerID: "test",
    time: { created: T0 + 5000, completed: T0 + 6000 },
  });
  part(db, "p09", "ca", "child", T0 + 5100, { type: "text", text: "No dependency issue" });
  part(
    db,
    "p10",
    "ca",
    "child",
    T0 + 6000,
    step(
      { start: T0 + 5000, end: T0 + 6000 },
      { input: 4, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      0,
    ),
  );
}
