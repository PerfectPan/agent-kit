import type { SessionPlatform } from "@rivus/agent-kit-sessions/public";

type SqliteParam = string | number | null;

export interface SqliteWriter {
  exec(sql: string): unknown;
  prepare(sql: string): { run(...params: SqliteParam[]): unknown };
}

export interface V2SessionSeed {
  readonly id: string;
  readonly parent_id?: string | null;
  readonly title?: string | null;
  readonly directory?: string;
  readonly time_created: number;
  readonly time_updated?: number;
  readonly version?: string;
}

export interface V2MessageSeed {
  readonly id: string;
  readonly session_id: string;
  readonly type: string;
  readonly seq?: number;
  readonly time_created: number;
  readonly time_updated?: number;
  readonly data: Record<string, unknown>;
}

export interface V2PartSeed {
  readonly message_id: string;
  readonly session_id: string;
  readonly ordinal: number;
  readonly type: string;
  readonly call_id?: string | null;
  readonly time_created: number;
  readonly time_updated?: number;
  readonly data: Record<string, unknown>;
}

const V1_MESSAGE_DDL =
  "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, " +
  "time_updated INTEGER NOT NULL, data TEXT NOT NULL)";

const V2_MESSAGE_DDL =
  "CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, " +
  "seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL)";

export function createV1MessageTable(db: SqliteWriter): void {
  db.exec(V1_MESSAGE_DDL);
}

export function createV2MessageTable(db: SqliteWriter): void {
  db.exec(V2_MESSAGE_DDL);
}

export function createV2SessionTables(db: SqliteWriter, options: { readonly legacy?: boolean } = {}): void {
  if (options.legacy) {
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, directory TEXT NOT NULL,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, version TEXT NOT NULL
      );
      ${V1_MESSAGE_DDL};
      CREATE TABLE part (
        id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL, data TEXT NOT NULL
      );
    `);
  }
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, version TEXT NOT NULL
    );
    ${V2_MESSAGE_DDL};
    CREATE TABLE session_part (
      message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
      type TEXT NOT NULL, call_id TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
      data TEXT NOT NULL, PRIMARY KEY (message_id, ordinal)
    );
  `);
}

export function insertV2Sessions(db: SqliteWriter, rows: readonly V2SessionSeed[]): void {
  const statement = db.prepare(
    "INSERT INTO session_v2 (id, parent_id, title, directory, time_created, time_updated, version) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  for (const row of rows) {
    statement.run(
      row.id,
      row.parent_id ?? null,
      row.title ?? "",
      row.directory ?? "/u/me/work",
      row.time_created,
      row.time_updated ?? row.time_created,
      row.version ?? "2.5.1"
    );
  }
}

export function insertV2Messages(db: SqliteWriter, rows: readonly V2MessageSeed[]): void {
  if (rows.length === 0) {
    return;
  }
  const statement = db.prepare(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  db.exec("BEGIN");
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    statement.run(
      row.id,
      row.session_id,
      row.type,
      row.seq ?? index + 1,
      row.time_created,
      row.time_updated ?? row.time_created,
      JSON.stringify(row.data)
    );
  }
  db.exec("COMMIT");
}

export function insertV2Parts(db: SqliteWriter, rows: readonly V2PartSeed[]): void {
  const statement = db.prepare(
    "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  for (const row of rows) {
    statement.run(
      row.message_id,
      row.session_id,
      row.ordinal,
      row.type,
      row.call_id ?? null,
      row.time_created,
      row.time_updated ?? row.time_created,
      JSON.stringify(row.data)
    );
  }
}

/**
 * Wraps `platform.sqlite` so a bounded `summarize` pass cannot materialize message `data` in bulk (`all`) or load
 * every part of a session in one query without scoping by `message_id`.
 */
export function guardBoundedSummarize(
  platform: SessionPlatform,
  tables: { readonly message: string; readonly part: string }
): SessionPlatform {
  const base = platform.sqlite!;
  const fromTable = (sql: string, table: string): boolean =>
    new RegExp(`\\bfrom\\s+"?${table}"?(?:\\s|$)`, "i").test(sql);
  return {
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
              run: (...params) => statement.run(...params),
              get: (...params) => statement.get(...params),
              all: (...params) => {
                if (fromTable(sql, tables.message) && (/\bdata\b/i.test(sql) || /\bselect\s+\*/i.test(sql))) {
                  throw new Error(`materialized ${tables.message} data: ${sql}`);
                }
                if (fromTable(sql, tables.part) && !/\bmessage_id\s*=\s*\?/i.test(sql)) {
                  throw new Error(`loaded all ${tables.part} rows at once: ${sql}`);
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
}
