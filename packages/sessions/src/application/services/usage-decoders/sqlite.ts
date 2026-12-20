import { type CodingAgentId, definedFields } from "@rivus/agent-kit-catalog/public";
import * as z from "zod/mini";

import { decodeIsFinal } from "../../../domain/usage/services/quiet.js";
import { type UsageRecord } from "../../../domain/usage/value-objects/usage-record.js";
import { lenient } from "../../../lib/lenient.js";
import { rememberKey } from "../../../lib/remember-key.js";
import type { DecodeUsageOptions, UsagePlatform, UsageStream } from "../../spi.js";
import { drain } from "./files.js";
import type { SqliteMessageRow } from "./sqlite-messages.js";
import {
  parseSavedSettlement,
  quoteIdentifier,
  SQLITE_PAGE_ROWS,
  sqliteUsageStream,
  type SqliteValue
} from "./sqlite-stream.js";

/** One row of an agent's message table, as the settlement rules read it. */
export interface SqliteTableRow {
  readonly id: string;
  /** The row's position in the table, which a record's source line keeps. */
  readonly row: number;
  /** When the row was last updated, which the pages of a continuing scan follow. */
  readonly updated: number;
  /** The row's `time_created` as a number; a final decode reports an unfinished message at it. */
  readonly created: number;
  readonly sessionId?: string;
  /** Row-level message type when the table stores one beside `data`. */
  readonly type?: string;
  /** The row's `data` column; a message whose data is not JSON is skipped. */
  readonly data: string;
}

/** The usage of one stored message's JSON, which the provider's own rules read. */
export type SqliteMessageDecode = (value: unknown, row: SqliteMessageRow) => UsageRecord | "running" | undefined;

/** Where a decode of the database stopped, as plain JSON data for the cursor to carry. */
export interface SqliteSettlementState {
  /** The latest row read: when it was last updated, and its id. Later decodes read the rows changed after it. */
  updated: number;
  id: string;
  /** While the first read goes by row id: the last row id read. */
  row?: number;
  /** Non-default message table this cursor belongs to, so a table upgrade does not reuse an incompatible rowid. */
  table?: string;
  /** Assistant messages that were running when read; a final decode reports those that never finished. */
  running: string[];
  /** Messages reported last, newest last: a message that changes after it finished is read again. */
  reported: string[];
}

const DEFAULT_MESSAGE_TABLE = "message";

const activeMessageTable = (table: string | undefined): string | undefined =>
  table !== undefined && table !== DEFAULT_MESSAGE_TABLE ? table : undefined;

/** Restores the settlement state a cursor carries, reading only the fields it understands. */
function restoreSqliteSettlement(saved: unknown, table: string | undefined): SqliteSettlementState {
  const state = parseSavedSettlement(saved);
  const ids = (value: readonly (string | undefined)[] | undefined): string[] =>
    value?.filter((id): id is string => id !== undefined) ?? [];
  const activeTable = activeMessageTable(table);
  // A rowid only indexes the table that issued it, and a mid-initial-pass `(updated, id)` is only a partial maximum
  // over rows seen so far; switching tables mid-pass restarts from row 0 rather than skipping older rows.
  const switchedMidPass = state !== undefined && state.row !== undefined && state.table !== activeTable;
  return definedFields({
    updated: switchedMidPass ? 0 : (state?.updated ?? 0),
    id: switchedMidPass ? "" : (state?.id ?? ""),
    row: switchedMidPass ? 0 : state?.row,
    table: activeTable,
    running: ids(state?.running),
    reported: ids(state?.reported)
  });
}

/** When an agent's messages count as usage, over the rows the queries feed it. */
export interface SqliteSettlement {
  /** Where the next page starts: by row id during the first pass (`row`), else from the newest change seen. */
  position(): { readonly row?: number; readonly updated: number; readonly id: string };
  /** Ends the first pass by row id; the pages that follow go by the newest change. */
  endByRow(): void;
  /**
   * Settles one page of rows in order and returns the messages it reports. A running message is only remembered (its
   * counts may still grow); a finished one reports once, the newest ones remembered first.
   */
  push(rows: readonly SqliteTableRow[]): UsageRecord[];
  /** The messages that were running when the pages were read, for the final look at them. */
  runningIds(): readonly string[];
  /**
   * The final look: a running message whose row is gone was deleted; the rest report at their creation time. The rows
   * it re-fetches by id do not move the position: the pages that follow still go by the newest change the page reads
   * saw.
   */
  end(rows: readonly SqliteTableRow[]): UsageRecord[];
  /** The state as the cursor keeps it. */
  save(): SqliteSettlementState;
}

/** A message runs far shorter than this, so a row created this long before `since` holds no record to keep. */
export const SQLITE_LONGEST_MESSAGE_MS: number = 24 * 60 * 60 * 1000;

/** How many running messages a cursor remembers; one that never finishes is dropped once newer ones push it out. */
export const SQLITE_RUNNING_IDS: number = 64;

/** How many reported message ids the cursor remembers; a message that changes again after more than this counts again. */
const REPORTED_IDS = 256;

/** The `time_created` a query may start at: a day before `since`, since a message created before it can still end inside the window. */
export function sqliteQueryFloor(since: number | undefined): number {
  return since === undefined ? 0 : since - SQLITE_LONGEST_MESSAGE_MS;
}

/**
 * The settlement of one decode of an agent's message database, from the state a previous decode saved. The first read
 * of a database goes by row id, one pass over the table; a continuing one reads the rows changed after the newest
 * change the previous read saw. Each row's JSON goes to `decode`, with where it came from and, on a final decode, the
 * time an unfinished message counts at.
 */
export function createSqliteSettlement(
  decode: SqliteMessageDecode,
  options: { readonly path: string; readonly state?: unknown; readonly final: boolean; readonly table?: string }
): SqliteSettlement {
  const state = restoreSqliteSettlement(options.state, options.table);
  if (state.updated === 0 && state.id === "") {
    state.row ??= 0;
  }
  const messageOf = (row: SqliteTableRow): UsageRecord | "running" | undefined => {
    let value: unknown;
    try {
      value = JSON.parse(row.data) as unknown;
    } catch {
      return undefined;
    }
    return decode(
      value,
      definedFields({
        id: row.id,
        sessionId: row.sessionId,
        type: row.type,
        created: row.created,
        source: { file: options.path, offset: 0, length: 0, line: row.row },
        settledAt: options.final ? row.created : undefined
      })
    );
  };
  const settle = (row: SqliteTableRow, out: UsageRecord[]): void => {
    const message = messageOf(row);
    if (message === "running") {
      if (!state.running.includes(row.id)) {
        rememberKey(state.running, row.id, SQLITE_RUNNING_IDS);
      }
      return;
    }
    state.running = state.running.filter((running) => running !== row.id);
    if (message && !state.reported.includes(row.id)) {
      rememberKey(state.reported, row.id, REPORTED_IDS);
      out.push(message);
    }
  };
  const push = (rows: readonly SqliteTableRow[]): UsageRecord[] => {
    const out: UsageRecord[] = [];
    for (const row of rows) {
      if (state.row !== undefined) {
        state.row = row.row;
        if (row.updated > state.updated || (row.updated === state.updated && row.id > state.id)) {
          state.updated = row.updated;
          state.id = row.id;
        }
      } else {
        state.updated = row.updated;
        state.id = row.id;
      }
      settle(row, out);
    }
    return out;
  };
  return {
    position: () => definedFields({ row: state.row, updated: state.updated, id: state.id }),
    endByRow: () => {
      delete state.row;
    },
    push,
    runningIds: () => [...state.running],
    end(rows) {
      // Only once the query has answered: a running message whose row is gone was deleted.
      const present = new Set(rows.map((row) => row.id));
      state.running = state.running.filter((id) => present.has(id));
      const out: UsageRecord[] = [];
      for (const row of rows) {
        settle(row, out);
      }
      return out;
    },
    save: () => structuredClone(state)
  };
}

/**
 * Queries for one message table: by rowid for the first pass, by `(time_updated, id)` for continuing scans, and by
 * id list to settle messages that were still running when a decode stopped.
 */
function sqliteMessageQueries(table: { readonly name: string; readonly typeColumn?: string }) {
  const tableName = table.name === DEFAULT_MESSAGE_TABLE ? DEFAULT_MESSAGE_TABLE : quoteIdentifier(table.name);
  const typeSelect = table.typeColumn === undefined ? "" : `, ${quoteIdentifier(table.typeColumn)} AS type`;
  const columns = `rowid AS row, id, session_id, time_created, time_updated${typeSelect}, data`;
  return {
    byRow: `SELECT ${columns} FROM ${tableName} WHERE rowid > ? AND time_created >= ? ORDER BY rowid LIMIT ?`,
    page:
      `SELECT ${columns} FROM ${tableName} ` +
      "WHERE (time_updated > ? OR (time_updated = ? AND id > ?)) AND time_created >= ? " +
      "ORDER BY time_updated, id LIMIT ?",
    byId: (count: number): string =>
      `SELECT ${columns} FROM ${tableName} WHERE id IN (${Array.from({ length: count }, () => "?").join(", ")})`
  };
}

/** A message page row; only optional string columns are read by type, the others are coerced in `toRows`. */
const messageRow = z.looseObject({ session_id: lenient(z.string()), type: lenient(z.string()) });

/** What a decode of an agent's message database reads, besides the provider's own row decoding. */
export interface SqliteMessagesRequest {
  readonly agent: CodingAgentId;
  readonly platform: UsagePlatform;
  /** The database file's path; its WAL file is it plus `walSuffix`. */
  readonly path: string;
  readonly walSuffix: string;
  /**
   * Newer message table to prefer over `message` when present in the database, such as OpenCode v2's
   * `session_message` with its `type` column.
   */
  readonly preferredTable?: {
    readonly name: string;
    readonly typeColumn?: string;
  };
  readonly options: DecodeUsageOptions;
}

/**
 * The finished assistant messages of an agent's `message` table, in the order they last changed, through the
 * settlement rules: this decoder only pages the queries and feeds their rows to `decode`. A running message is not
 * reported yet: it changes again when it finishes and is read then. A decode of a quiet database is final, so a
 * message that never finished counts at its creation time. The first read goes by row id, a single pass over the
 * table; a continuing one reads the rows changed after the newest change the previous decode saw.
 */
export function decodeSqliteMessages(decode: SqliteMessageDecode, request: SqliteMessagesRequest): UsageStream {
  const { agent, path, preferredTable, options } = request;
  const { from, signal } = options;
  return sqliteUsageStream(request, async function* ({ source, queue, query, setSaveState, clearCursor }) {
    const table =
      preferredTable !== undefined &&
      query("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?", preferredTable.name).length > 0
        ? preferredTable
        : { name: DEFAULT_MESSAGE_TABLE };
    const saved = parseSavedSettlement(from?.state);
    if (saved !== undefined && saved.row !== undefined && saved.table !== activeMessageTable(table.name)) {
      // Mid-initial-pass `(updated, id)` only covers rows seen so far; force a clean rescan from row 0.
      clearCursor();
      yield {
        agent,
        path,
        error: { _tag: "SourceChanged", source: { file: path, offset: 0, length: 0, line: saved.row } }
      };
      return;
    }
    const queries = sqliteMessageQueries(table);
    const final = decodeIsFinal(options, source.mtimeMs);
    const settlement = createSqliteSettlement(
      decode,
      definedFields({
        path,
        state: from?.state,
        final,
        table: table.name
      })
    );
    setSaveState(() => settlement.save());
    yield* drain(queue);
    const earliest = sqliteQueryFloor(options.since);
    const toRows = (rows: Record<string, SqliteValue>[]): SqliteTableRow[] =>
      rows.map((row) => {
        const parsed = z.safeParse(messageRow, row).data;
        return definedFields({
          id: String(row.id),
          row: Number(row.row),
          updated: Number(row.time_updated),
          created: Number(row.time_created),
          sessionId: parsed?.session_id,
          type: parsed?.type,
          data: String(row.data)
        });
      });
    // The first read goes by row id, a single pass over the table; the following pages go by the newest change.
    // The settled records go through `queue`, so the ones a loop left early keeps are saved with the cursor.
    while (settlement.position().row !== undefined) {
      signal?.throwIfAborted();
      const at = settlement.position().row!;
      const rows = query(queries.byRow, at, earliest, SQLITE_PAGE_ROWS);
      queue.push(...settlement.push(toRows(rows)));
      yield* drain(queue);
      if (rows.length < SQLITE_PAGE_ROWS) {
        settlement.endByRow();
      }
    }
    for (;;) {
      signal?.throwIfAborted();
      const at = settlement.position();
      const rows = query(queries.page, at.updated, at.updated, at.id, earliest, SQLITE_PAGE_ROWS);
      queue.push(...settlement.push(toRows(rows)));
      yield* drain(queue);
      if (rows.length < SQLITE_PAGE_ROWS) {
        break;
      }
    }
    const running = settlement.runningIds();
    if (final && running.length > 0) {
      const rows = query(queries.byId(running.length), ...running);
      queue.push(...settlement.end(toRows(rows)));
      yield* drain(queue);
    }
  });
}
