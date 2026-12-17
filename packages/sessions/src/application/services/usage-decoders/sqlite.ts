import { type CodingAgentId, definedFields } from "@rivus/agent-kit-catalog/public";
import * as z from "zod/mini";

import { basenamePath } from "../../../lib/paths.js";
import { lenient } from "../../../lib/lenient.js";
import { rememberKey } from "../../../lib/remember-key.js";
import { decodeIsFinal } from "../../../domain/usage/services/quiet.js";
import { type ReadFailed } from "../../../domain/session/errors/session-read-error.js";
import { type UsageRecord } from "../../../domain/usage/value-objects/usage-record.js";
import { type Usage } from "../../../domain/usage/value-objects/usage.js";
import { type CompactionPayload } from "../../../domain/transcript/value-objects/transcript-event.js";
import { type SourcePointer } from "../../../domain/transcript/value-objects/source-pointer.js";
import { guardIo } from "../files/io-failure.js";
import { drain, usageStreamOf } from "./files.js";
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

type SqliteDatabase = ReturnType<NonNullable<UsagePlatform["sqlite"]>["open"]>;
type SqliteValue = Parameters<ReturnType<SqliteDatabase["prepare"]>["all"]>[number];

/** Where a stored message comes from, besides its JSON. */
export interface SqliteMessageRow {
  /** The message id, which becomes the record's request id. */
  readonly id?: string;
  readonly sessionId?: string;
  /** Row-level message type when stored beside `data`, such as OpenCode v2's `session_message.type`. */
  readonly type?: string;
  /** The row's `time_created` as a number when read from SQLite. */
  readonly created?: number;
  readonly source: SourcePointer;
  /**
   * Set when the message cannot run any more: the store is complete. An assistant message without a completion time
   * then stopped unfinished and counts at its creation time, else at its completion time.
   */
  readonly settledAt?: number;
}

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

/** The state a cursor carries back, reading only the fields it understands; a wrong-typed id in a list is dropped. */
const SqliteSavedSettlement = z.looseObject({
  updated: lenient(z.number()),
  id: lenient(z.string()),
  row: lenient(z.number()),
  table: lenient(z.string()),
  running: lenient(z.array(lenient(z.string()))),
  reported: lenient(z.array(lenient(z.string())))
});

const DEFAULT_MESSAGE_TABLE = "message";

const activeMessageTable = (table: string | undefined): string | undefined =>
  table !== undefined && table !== DEFAULT_MESSAGE_TABLE ? table : undefined;

/** Restores the settlement state a cursor carries, reading only the fields it understands. */
function restoreSqliteSettlement(saved: unknown, table: string | undefined): SqliteSettlementState {
  const state = z.safeParse(SqliteSavedSettlement, saved).data;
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

const quoteIdentifier = (name: string): string => `"${name.replaceAll('"', '""')}"`;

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

/** Rows read per query, so a large database is not loaded whole. */
const SQLITE_PAGE_ROWS = 500;

/** A message page row; only optional string columns are read by type, the others are coerced in `toRows`. */
const messageRow = z.looseObject({ session_id: lenient(z.string()), type: lenient(z.string()) });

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

/** Attaches optional model, provider, and agent-reported cost fields to a `UsageRecord`. */
export function applyUsageRecordMeta(
  record: UsageRecord,
  meta: { readonly model?: string; readonly provider?: string; readonly cost?: number }
): UsageRecord {
  if (meta.model) {
    record.model = meta.model;
  }
  if (meta.provider) {
    record.provider = meta.provider;
  }
  if (meta.cost !== undefined) {
    record.costUsd = meta.cost;
    record.costSource = "agent";
  }
  return record;
}

const SqliteTokens = z.looseObject({
  input: lenient(z.number()),
  output: lenient(z.number()),
  reasoning: lenient(z.number()),
  total: lenient(z.number()),
  cache: lenient(z.looseObject({ read: lenient(z.number()), write: lenient(z.number()) }))
});

/** The `tokens` object the opencode-family stores (opencode, ZCode), as the schema reads it. */
export interface SqliteMessageTokens {
  input?: number;
  output?: number;
  reasoning?: number;
  total?: number;
  cache?: { read?: number; write?: number };
}

/** The parsed `tokens` of a stored message, or undefined when the field is absent or malformed. */
export function sqliteMessageTokensOf(value: unknown): SqliteMessageTokens | undefined {
  return z.safeParse(SqliteTokens, value).data;
}

const SqliteNestedModel = z.looseObject({
  id: lenient(z.string()),
  providerID: lenient(z.string()),
  providerId: lenient(z.string())
});

const NonNegativeTokens = z.number().check(z.nonnegative());

const SqliteStoredMessage = z.looseObject({
  id: lenient(z.string()),
  role: lenient(z.string()),
  sessionID: lenient(z.string()),
  modelId: lenient(z.string()),
  modelID: lenient(z.string()),
  providerId: lenient(z.string()),
  providerID: lenient(z.string()),
  model: lenient(SqliteNestedModel),
  finish: lenient(z.string()),
  text: lenient(z.string()),
  content: lenient(z.array(z.unknown())),
  status: lenient(z.string()),
  reason: lenient(z.string()),
  preCompactTokenCount: lenient(NonNegativeTokens),
  cost: lenient(z.number()),
  time: lenient(z.looseObject({ created: lenient(z.number()), completed: lenient(z.number()) })),
  tokens: lenient(z.unknown())
});

/**
 * A stored `message` row's JSON as the shared reader uses it. Each agent parses its own message JSON into this,
 * since the model field's spelling and the meaning of the token counts differ between agents.
 */
export interface SqliteSessionMessage {
  readonly role: string;
  readonly model: string | undefined;
  readonly finish: string | undefined;
  /** The message's own creation time; the row's `time_created` stands in when it is absent. */
  readonly created: number | undefined;
  readonly completed?: number | undefined;
  readonly usage: Usage | undefined;
  /** True when this message was copied from a parent session (e.g. fork/side-chat/workflow seed) and must be skipped when attached as a child lane. */
  readonly inherited?: boolean | undefined;
  /** Inline prompt text when a user message stores its text directly on the message row (OpenCode v2). */
  readonly text?: string | undefined;
  /** Inline content blocks stored inside the message JSON (OpenCode v2 rows migrated from v1). */
  readonly content?: readonly unknown[] | undefined;
  /** Compaction boundary metadata when a message row itself represents a compaction (OpenCode v2). */
  readonly compaction?:
    | {
        readonly status?: string | undefined;
        readonly trigger?: CompactionPayload["trigger"] | undefined;
        readonly preTokens?: number | undefined;
      }
    | undefined;
}

/**
 * How long a stored assistant message's model request took: `completed − created` when both are finite and the
 * completion does not precede the creation, else absent. The session reader emits it as the request's `durationMs`
 * and the usage decoder as the record's.
 */
export function requestDuration(message: Pick<SqliteSessionMessage, "created" | "completed">): number | undefined {
  const { created, completed } = message;
  if (
    created === undefined ||
    completed === undefined ||
    !Number.isFinite(created) ||
    !Number.isFinite(completed) ||
    completed < created
  ) {
    return undefined;
  }
  const duration = completed - created;
  return Number.isFinite(duration) ? duration : undefined;
}

function compactionTriggerOf(reason: string | undefined): CompactionPayload["trigger"] {
  if (reason === "auto" || reason === "reactive") {
    return "auto";
  }
  if (reason === "manual") {
    return "manual";
  }
  return undefined;
}

/** A stored message row's JSON as the shared SQLite session reader reads it. */
export function sqliteSessionMessageOf(
  value: unknown,
  usageOf: (tokens: SqliteMessageTokens | undefined) => Usage | undefined,
  rowType?: string
): SqliteSessionMessage | undefined {
  const message = z.safeParse(SqliteStoredMessage, value).data;
  const role = rowType ?? message?.role;
  if (message === undefined || role === undefined) {
    return undefined;
  }
  const isV2 = rowType !== undefined;
  return {
    role,
    model: message.modelId || message.modelID || (isV2 ? message.model?.id : undefined) || undefined,
    finish: message.finish,
    created: message.time?.created,
    completed: message.time?.completed,
    usage: usageOf(sqliteMessageTokensOf(message.tokens)),
    ...definedFields({
      text: isV2 ? message.text : undefined,
      content: isV2 ? message.content : undefined,
      compaction:
        isV2 && role === "compaction"
          ? {
              status: message.status,
              trigger: compactionTriggerOf(message.reason),
              preTokens: message.preCompactTokenCount
            }
          : undefined
    })
  };
}

/**
 * The usage of one stored message of the opencode family: `undefined` for a message that is neither an assistant nor a
 * compaction message or has no token counts, and `running` for an unfinished message while the store is not settled.
 * A settled one counts at its creation time. `usageOf` turns the parsed `tokens` into the kit's counts; with
 * `messageIds` the message's own `id` and `sessionID` win over the row's columns. The record's `durationMs` is the
 * request's own time, `completed − created` when the message records a sound span (`requestDuration`).
 */
export function sqliteStoredMessageUsage(
  agent: CodingAgentId,
  value: unknown,
  row: SqliteMessageRow,
  options: {
    readonly usageOf: (tokens: SqliteMessageTokens | undefined) => Usage | undefined;
    readonly messageIds: boolean;
  }
): UsageRecord | "running" | undefined {
  const message = z.safeParse(SqliteStoredMessage, value).data;
  if (message === undefined) {
    return undefined;
  }
  const isV2 = row.type !== undefined;
  const role = row.type ?? message.role;
  const isCompaction = isV2 && role === "compaction";
  if (role !== "assistant" && !isCompaction) {
    return undefined;
  }
  // OpenCode v2 compaction rows mark completion via `status` without setting `time.completed`; an explicitly
  // in-progress status must not settle early even when a completion time is also present.
  const terminalCompaction =
    isCompaction && (message.status === "completed" || message.status === "error" || message.status === "failed");
  const inProgressCompaction = isCompaction && message.status !== undefined && !terminalCompaction;
  const timestamp = inProgressCompaction
    ? row.settledAt === undefined
      ? undefined
      : (message.time?.created ?? row.created ?? row.settledAt)
    : (message.time?.completed ??
      (terminalCompaction
        ? (message.time?.created ?? row.created ?? row.settledAt)
        : row.settledAt === undefined
          ? undefined
          : (message.time?.created ?? row.settledAt)));
  if (timestamp === undefined) {
    return "running";
  }
  const usage = options.usageOf(sqliteMessageTokensOf(message.tokens));
  if (!usage) {
    return undefined;
  }
  const id = (options.messageIds ? message.id : undefined) ?? row.id;
  const sessionId = (options.messageIds ? message.sessionID : undefined) ?? row.sessionId ?? "unknown";
  const durationMs = inProgressCompaction
    ? undefined
    : requestDuration({ created: message.time?.created, completed: message.time?.completed });
  const record: UsageRecord = {
    agent,
    sessionId,
    granularity: "request",
    ...(id ? { requestId: id } : {}),
    timestamp,
    usage,
    ...(durationMs === undefined ? {} : { durationMs }),
    source: row.source
  };
  return applyUsageRecordMeta(record, {
    model: message.modelId || message.modelID || (isV2 ? message.model?.id : undefined) || undefined,
    provider:
      message.providerId ||
      message.providerID ||
      (isV2 ? message.model?.providerID || message.model?.providerId : undefined),
    cost: message.cost
  });
}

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

interface SqliteStreamContext {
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
    const saved = z.safeParse(SqliteSavedSettlement, from?.state).data;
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
    const saved = z.safeParse(SqliteSavedSettlement, from?.state).data;
    let lastRow = typeof saved?.row === "number" ? saved.row : undefined;
    let lastId = typeof saved?.row === "number" ? (saved.id ?? "") : "";
    setSaveState(() => definedFields({ updated: 0, id: lastId, row: lastRow }));
    yield* drain(queue);
    const page = sqliteAppendPage(columns, SQLITE_PAGE_ROWS);
    for (;;) {
      signal?.throwIfAborted();
      const rows = query(page, lastRow ?? 0);
      for (const raw of rows) {
        const row: SqliteAppendRow = {
          id: String(raw.id),
          row: Number(raw.row),
          sessionId: z.safeParse(appendRow, raw).data?.session_id,
          created: appendCreated(raw.created),
          data: String(raw.data),
          raw,
          source: { file: path, offset: 0, length: 0, line: Number(raw.row) }
        };
        lastRow = row.row;
        lastId = row.id;
        // A row of a table with no creation column must reach decode: its records carry their own timestamps.
        if (since !== undefined && columns.created !== undefined && row.created > 0 && row.created < since) {
          continue;
        }
        let value: unknown;
        try {
          value = columns.data === undefined ? raw : (JSON.parse(row.data) as unknown);
        } catch {
          continue;
        }
        const record = decode(value, row);
        if (record && (since === undefined || record.timestamp >= since)) {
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
