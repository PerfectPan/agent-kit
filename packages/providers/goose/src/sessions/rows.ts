import * as z from "zod/mini";
import { lenient, type SqliteDatabase } from "@rivus/agent-kit-sessions/spi";

const Session = z.object({
  id: z.string(),
  name: z.string(),
  working_dir: z.string(),
  created_at: lenient(z.string()),
  updated_at: lenient(z.string()),
  parent_session_id: lenient(z.string()),
  session_type: z.string(),
  latest_message: lenient(z.number()),
  latest_usage: lenient(z.number())
});

export interface GooseSession {
  readonly id: string;
  readonly name: string;
  readonly working_dir: string;
  readonly created_at: string | undefined;
  readonly updated_at: string | undefined;
  readonly parent_session_id: string | undefined;
  readonly session_type: string;
  readonly latest_message: number | undefined;
  readonly latest_usage: number | undefined;
}

function sessionOf(raw: unknown): GooseSession | undefined {
  const row = z.safeParse(Session, raw).data;
  return row === undefined
    ? undefined
    : {
        ...row,
        created_at: row.created_at,
        updated_at: row.updated_at,
        parent_session_id: row.parent_session_id,
        latest_message: row.latest_message,
        latest_usage: row.latest_usage
      };
}

const SESSION_SELECT =
  "SELECT s.id, s.name, s.working_dir, s.created_at, s.updated_at, s.parent_session_id, s.session_type, " +
  "(SELECT MAX(CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) FROM messages WHERE session_id = s.id) AS latest_message, " +
  "(SELECT MAX(created_timestamp) FROM usage_ledger WHERE session_id = s.id) AS latest_usage FROM sessions s";

export function gooseSessions(database: SqliteDatabase): GooseSession[] {
  return database
    .prepare(`${SESSION_SELECT} ORDER BY s.created_at, s.id`)
    .all()
    .flatMap((row) => {
      const parsed = sessionOf(row);
      return parsed === undefined ? [] : [parsed];
    });
}

export function gooseSession(database: SqliteDatabase, id: string): GooseSession | undefined {
  return sessionOf(database.prepare(`${SESSION_SELECT} WHERE s.id = ?`).get(id));
}

/** Why: only spawned children are lanes; copied sessions are independent and have no parent link upstream. */
export function gooseSessionTree(database: SqliteDatabase, root: GooseSession): GooseSession[] {
  const result = [root];
  const seen = new Set([root.id]);
  for (let at = 0; at < result.length; at++) {
    for (const row of database
      .prepare(
        `${SESSION_SELECT} WHERE s.parent_session_id = ? AND s.session_type = 'sub_agent' ORDER BY s.created_at, s.id`
      )
      .all(result[at]!.id)) {
      const child = sessionOf(row);
      if (child !== undefined && !seen.has(child.id)) {
        seen.add(child.id);
        result.push(child);
      }
    }
  }
  return result;
}

export function gooseDate(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  // Why: SQLite datetime('now') is UTC, although its text has no timezone suffix.
  const date = Date.parse(
    /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value) ? `${value.replace(" ", "T")}Z` : value
  );
  return Number.isFinite(date) ? date : undefined;
}

export function* gooseMessageRows(database: SqliteDatabase, sessionId: string): Generator<unknown> {
  for (let offset = 0; ; offset += 100) {
    const page = database
      .prepare(
        "SELECT id, message_id, role, content_json, metadata_json, created_timestamp FROM messages WHERE session_id = ? ORDER BY created_timestamp, id LIMIT 100 OFFSET ?"
      )
      .all(sessionId, offset);
    yield* page;
    if (page.length < 100) {
      return;
    }
  }
}
