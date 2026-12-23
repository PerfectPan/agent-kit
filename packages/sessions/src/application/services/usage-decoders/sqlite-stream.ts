import { type CodingAgentId, definedFields } from "@rivus/agent-kit-catalog/public";
import * as z from "zod/mini";

import { type ReadFailed } from "../../../domain/session/errors/session-read-error.js";
import { type SourcePointer } from "../../../domain/transcript/value-objects/source-pointer.js";
import { type UsageRecord } from "../../../domain/usage/value-objects/usage-record.js";
import { lenient } from "../../../lib/lenient.js";
import { basenamePath } from "../../../lib/paths.js";
import type {
  DecodeUsageOptions,
  UsageDecodeError,
  UsageDecodeFailure,
  UsagePlatform,
  UsageSource,
  UsageSourceFailure,
  UsageSourceOptions,
  UsageStream
} from "../../spi.js";
import { guardIo } from "../files/io-failure.js";
import { drain, usageStreamOf } from "./files.js";

type SqliteDatabase = ReturnType<NonNullable<UsagePlatform["sqlite"]>["open"]>;
export type SqliteValue = Parameters<ReturnType<SqliteDatabase["prepare"]>["all"]>[number];

/** Rows read per query, so a large database is not loaded whole. */
export const SQLITE_PAGE_ROWS = 500;

export const quoteIdentifier = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** The state a cursor carries back, reading only the fields it understands; a wrong-typed id in a list is dropped. */
const SqliteSavedSettlement = z.looseObject({
  updated: lenient(z.number()),
  id: lenient(z.string()),
  row: lenient(z.number()),
  table: lenient(z.string()),
  running: lenient(z.array(lenient(z.string()))),
  reported: lenient(z.array(lenient(z.string())))
});

export interface ParsedSavedSettlement {
  readonly updated?: number;
  readonly id?: string;
  readonly row?: number;
  readonly table?: string;
  readonly running?: readonly (string | undefined)[];
  readonly reported?: readonly (string | undefined)[];
}

export function parseSavedSettlement(saved: unknown): ParsedSavedSettlement | undefined {
  return z.safeParse(SqliteSavedSettlement, saved).data;
}

/**
 * The database's source when the file exists: the newer of the database's and its WAL's mtimes, so a change in either
 * is seen, with the database's size. `undefined` when there is no database file. Only `fs` is read, so a caller may
 * pass the guarded view whose stat errors it can turn into failures.
 */
export async function sqliteMessageSource(
  platform: Pick<UsagePlatform, "fs">,
  agent: CodingAgentId,
  path: string,
  walSuffix: string
): Promise<UsageSource | undefined> {
  const info = await platform.fs.stat(path, { followSymlinks: true });
  if (info?.kind !== "file") {
    return undefined;
  }
  const wal = await platform.fs.stat(`${path}${walSuffix}`, { followSymlinks: true });
  return {
    agent,
    id: basenamePath(path),
    path,
    mtimeMs: Math.max(info.mtimeMs, wal?.kind === "file" ? wal.mtimeMs : 0),
    sizeBytes: info.size
  };
}

/** The database's source when present; otherwise `[]` if `homePath` exists, or a `RootMissing` failure. */
export async function sqliteHomeSources(
  platform: Pick<UsagePlatform, "fs">,
  agent: CodingAgentId,
  homePath: string,
  dbPath: string,
  walSuffix: string
): Promise<(UsageSource | UsageSourceFailure)[]> {
  const source = await sqliteMessageSource(platform, agent, dbPath, walSuffix);
  if (source !== undefined) {
    return [source];
  }
  const present = (await platform.fs.stat(homePath, { followSymlinks: true })) !== undefined;
  return present ? [] : [{ agent, path: homePath, error: { _tag: "RootMissing", path: homePath } }];
}

/** The `ReadFailed` a decode yields for a SQLite error the platform did not classify: the thrown value's message, kept for the report. */
function readFailed(path: string, cause: unknown): ReadFailed {
  return { _tag: "ReadFailed", path, message: cause instanceof Error ? cause.message : String(cause), cause };
}

/** Lists usage sources, converting unclassified errors to `ReadFailed` and filtering non-failures by `options.since`. */
export async function* yieldUsageSources(
  agent: CodingAgentId,
  homePath: string,
  list: () => Promise<(UsageSource | UsageSourceFailure)[]>,
  options: UsageSourceOptions = {}
): AsyncGenerator<UsageSource | UsageSourceFailure, void, void> {
  const { since, signal } = options;
  signal?.throwIfAborted();
  let found: (UsageSource | UsageSourceFailure)[];
  try {
    found = await list();
  } catch (error) {
    signal?.throwIfAborted();
    found = [{ agent, path: homePath, error: readFailed(homePath, error) }];
  }
  for (const item of found) {
    if ("error" in item || since === undefined || item.mtimeMs >= since) {
      yield item;
    }
  }
}

export interface SqliteStreamContext {
  readonly source: UsageSource;
  readonly queue: UsageRecord[];
  readonly query: (sql: string, ...params: SqliteValue[]) => Record<string, SqliteValue>[];
  readonly setSaveState: (save: () => unknown) => void;
  readonly clearCursor: () => void;
}

/** Runs a provider's paged SQLite queries with shared source, cursor, queue and read-failure handling. */
export function sqliteUsageStream(
  request: {
    readonly agent: CodingAgentId;
    readonly platform: UsagePlatform;
    readonly path: string;
    readonly walSuffix: string;
    readonly options: DecodeUsageOptions;
  },
  body: (ctx: SqliteStreamContext) => AsyncGenerator<UsageRecord | UsageDecodeFailure, void, void>
): UsageStream {
  const { agent, platform, path, walSuffix, options } = request;
  const { from, signal } = options;
  const fail = (error: UsageDecodeError): UsageDecodeFailure => ({ agent, path, error });
  return usageStreamOf(async function* (position) {
    const sqlite = platform.sqlite;
    if (!sqlite) {
      yield fail({ _tag: "SqliteUnavailable", path });
      return;
    }
    const io = guardIo(platform);
    let source: UsageSource | undefined;
    try {
      // The guarded view: a stat errno is marked, so the catch maps it to a failure instead of rethrowing it.
      source = await sqliteMessageSource(io.platform, agent, path, walSuffix);
    } catch (error) {
      signal?.throwIfAborted();
      const failure = io.failure(error, path);
      if (!failure) {
        throw error;
      }
      yield fail(failure);
      return;
    }
    if (source === undefined) {
      yield fail({ _tag: "SessionNotFound", path });
      return;
    }
    const queue: UsageRecord[] = [...(from?.queue ?? [])];
    let saveState: () => unknown = () => from?.state;
    position.cursor = () =>
      definedFields({
        agent,
        offset: 0,
        line: 0,
        state: saveState(),
        queue: queue.length > 0 ? [...queue] : undefined
      });
    const sqliteErrors = new WeakSet<object>();
    let db: SqliteDatabase | undefined;
    const query = (sql: string, ...params: SqliteValue[]): Record<string, SqliteValue>[] => {
      try {
        db ??= sqlite.open(path, { readonly: true });
        return db.prepare(sql).all(...params);
      } catch (error) {
        // WeakSet bookkeeping only; the thrown value is not parsed or changed.
        if (typeof error === "object" && error !== null) {
          sqliteErrors.add(error);
        }
        throw error;
      }
    };
    try {
      yield* body({
        source,
        queue,
        query,
        setSaveState: (save) => {
          saveState = save;
        },
        clearCursor: () => {
          position.cursor = () => undefined;
        }
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (typeof error !== "object" || error === null || !sqliteErrors.has(error)) {
        throw error;
      }
      yield fail(readFailed(path, error));
    } finally {
      db?.close();
    }
  }, from);
}

/** One row of an append-only usage log, as the ledger rules read it. */
export interface SqliteAppendRow {
  /** The row's id column, which becomes the record's request id when the decode has no better one. */
  readonly id: string;
  /** The row's position in the table, which a record's source line keeps. */
  readonly row: number;
  readonly sessionId?: string;
  /** When the row was written, as epoch ms; a row whose column does not parse counts at 0. */
  readonly created: number;
  /** The row's JSON payload column; a row whose payload is not JSON is skipped. */
  readonly data: string;
  /** The row's other columns as the driver returned them, for the ids and numbers beside the JSON. */
  readonly raw: Readonly<Record<string, SqliteValue>>;
  /** Where the row came from. */
  readonly source: SourcePointer;
}

/** The usage of one appended log row's parsed JSON, with where it came from. */
export type SqliteAppendDecode = (value: unknown, row: SqliteAppendRow) => UsageRecord | undefined;

/** The columns of an append-only usage log, as the queries name them. */
export interface SqliteAppendColumns {
  readonly table: string;
  readonly id: string;
  readonly sessionId?: string;
  /** A creation timestamp column; epoch ms or an ISO text, filtered in JavaScript to accept both. */
  readonly created?: string;
  /** A JSON payload column. Without one, the decoder receives the selected columns as its value. */
  readonly data?: string;
  /** The row's other columns the decode reads beside the JSON, carried on the row's `raw` as named. */
  readonly extras?: readonly string[];
}

export interface SqliteAppendLogRequest {
  readonly agent: CodingAgentId;
  readonly platform: UsagePlatform;
  /** The database file's path; its WAL file is it plus `walSuffix`. */
  readonly path: string;
  readonly walSuffix: string;
  readonly columns: SqliteAppendColumns;
  readonly options: DecodeUsageOptions;
}

/** The `SELECT` list of one ledger page, from the columns the agent declares. */
function sqliteAppendPage(columns: SqliteAppendColumns, count: number): string {
  const list = [`${quoteIdentifier(columns.id)} AS id`, "rowid AS row"];
  if (columns.sessionId !== undefined) {
    list.push(`${quoteIdentifier(columns.sessionId)} AS session_id`);
  }
  if (columns.created !== undefined) {
    list.push(`${quoteIdentifier(columns.created)} AS created`);
  }
  const reserved = new Set(["row", "id", "session_id", "created", "data", columns.id]);
  for (const extra of columns.extras ?? []) {
    if (!reserved.has(extra)) {
      list.push(quoteIdentifier(extra));
    }
  }
  if (columns.data !== undefined) {
    list.push(`${quoteIdentifier(columns.data)} AS data`);
  }
  return `SELECT ${list.join(", ")} FROM ${quoteIdentifier(columns.table)} WHERE rowid > ? ORDER BY rowid LIMIT ${count}`;
}

/** A ledger page row; only `session_id` is read by type, the other columns are coerced in the loop. */
const appendRow = z.looseObject({ session_id: lenient(z.optional(z.string())) });

/** The creation time of an appended row: an epoch ms number, an ISO text, or 0 when neither parses. */
function appendCreated(value: SqliteValue | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return 0;
}

function parseAppendRow(raw: Record<string, SqliteValue>, path: string): SqliteAppendRow {
  const rowNumber = Number(raw.row);
  return {
    id: String(raw.id),
    row: rowNumber,
    sessionId: z.safeParse(appendRow, raw).data?.session_id,
    created: appendCreated(raw.created),
    data: String(raw.data),
    raw,
    source: { file: path, offset: 0, length: 0, line: rowNumber }
  };
}

function decodeAppendRowRecord(
  row: SqliteAppendRow,
  columns: SqliteAppendColumns,
  decode: SqliteAppendDecode,
  since: number | undefined
): UsageRecord | undefined {
  // A row of a table with no creation column must reach decode: its records carry their own timestamps.
  if (since !== undefined && columns.created !== undefined && row.created > 0 && row.created < since) {
    return undefined;
  }
  let value: unknown;
  try {
    value = columns.data === undefined ? row.raw : (JSON.parse(row.data) as unknown);
  } catch {
    return undefined;
  }
  const record = decode(value, row);
  return record && (since === undefined || record.timestamp >= since) ? record : undefined;
}

/**
 * The appended rows of an agent's usage ledger, in insert order, through the rowid cursor a previous decode saved:
 * the table only grows, so a continuing decode reads the rows appended after the last one it saw, and `since` filters
 * the cold scan's rows by their creation time in JavaScript. The records go through `queue`, so the ones a caller
 * left early keeps are saved with the cursor.
 */
export function decodeSqliteAppendLog(decode: SqliteAppendDecode, request: SqliteAppendLogRequest): UsageStream {
  const { path, columns, options } = request;
  const { from, since, signal } = options;
  return sqliteUsageStream(request, async function* ({ queue, query, setSaveState }) {
    // The ledger cursor is the row id it last read; an absent or unparsable row rescans the table from the start.
    const saved = parseSavedSettlement(from?.state);
    let lastRow = typeof saved?.row === "number" ? saved.row : undefined;
    let lastId = typeof saved?.row === "number" ? (saved.id ?? "") : "";
    setSaveState(() => definedFields({ updated: 0, id: lastId, row: lastRow }));
    yield* drain(queue);
    const page = sqliteAppendPage(columns, SQLITE_PAGE_ROWS);
    for (;;) {
      signal?.throwIfAborted();
      const rows = query(page, lastRow ?? 0);
      for (const raw of rows) {
        const row = parseAppendRow(raw, path);
        lastRow = row.row;
        lastId = row.id;
        const record = decodeAppendRowRecord(row, columns, decode, since);
        if (record) {
          queue.push(record);
        }
      }
      yield* drain(queue);
      if (rows.length < SQLITE_PAGE_ROWS) {
        break;
      }
    }
  });
}
