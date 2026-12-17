import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/public";
import * as z from "zod/mini";

import { lenient } from "../../../lib/lenient.js";
import { type ReadFailed, type SessionNotFound } from "../../../domain/session/errors/session-read-error.js";
import { type CompactionPayload } from "../../../domain/transcript/value-objects/transcript-event.js";
import { type Capability } from "../../../domain/transcript/value-objects/transcript.js";
import type { SessionPlatform } from "../../spi.js";
import { readFailed, thrown } from "../files/io-failure.js";
import type { SqliteSessionLayout, SqliteSessionMessage } from "./sqlite.js";
import { type Compaction } from "./sqlite-parts.js";

/** An open SQLite database of the platform. */
export type SqliteDatabase = ReturnType<NonNullable<SessionPlatform["sqlite"]>["open"]>;

/** Everything a session of this layout can show; each transcript lists the subset its rows show. */
const CAPABILITIES: readonly Capability[] = [
  "requests",
  "usage",
  "durations",
  "reasoning",
  "compaction",
  "compactionTokens",
  "subagents"
];

/** `systemPrompt` joins the list only when the layout reads prompt snapshot entries. */
export function adapterCapabilities(layout: SqliteSessionLayout): readonly Capability[] {
  return layout.promptSnapshots === undefined ? CAPABILITIES : [...CAPABILITIES, "systemPrompt"];
}

/** SQLite hands back `null | number | bigint | string | Uint8Array`; a column of another type reads as 0 or "". */
const IntegerColumn = z.catch(
  z.union([
    z.number(),
    z.pipe(
      z.bigint(),
      z.transform((value) => Number(value))
    )
  ]),
  0
);
const TextColumn = z.catch(z.string(), "");

const SessionRowSchema = z.object({
  rowid: IntegerColumn,
  id: TextColumn,
  parent_id: TextColumn,
  task_type: lenient(z.string()),
  title: TextColumn,
  directory: TextColumn,
  time_created: IntegerColumn,
  time_updated: IntegerColumn,
  version: TextColumn
});

export interface SessionRow {
  rowid: number;
  id: string;
  parent_id: string;
  task_type?: string | undefined;
  title: string;
  directory: string;
  time_created: number;
  time_updated: number;
  version: string;
}

const MessageRowSchema = z.object({
  rowid: IntegerColumn,
  id: TextColumn,
  type: lenient(z.string()),
  time_created: IntegerColumn,
  data: TextColumn
});

interface MessageRow {
  rowid: number;
  id: string;
  type?: string | undefined;
  time_created: number;
  data: string;
}

const PartRowSchema = z.object({
  rowid: IntegerColumn,
  id: TextColumn,
  message_id: TextColumn,
  call_id: lenient(z.string()),
  time_created: IntegerColumn,
  data: TextColumn
});

export interface PartRow {
  rowid: number;
  id: string;
  message_id: string;
  call_id?: string | undefined;
  time_created: number;
  data: string;
}

const EntryRowSchema = z.object({
  rowid: IntegerColumn,
  id: TextColumn,
  time_created: IntegerColumn,
  data: TextColumn
});

interface EntryRow {
  rowid: number;
  id: string;
  time_created: number;
  data: string;
}

const MessageKeySchema = z.object({
  rowid: IntegerColumn,
  id: TextColumn,
  type: lenient(z.string()),
  time_created: IntegerColumn
});

export interface MessageKey {
  rowid: number;
  id: string;
  type?: string | undefined;
  time_created: number;
}

export interface SessionRows {
  session: SessionRow;
  messages: MessageRow[];
  parts: PartRow[];
  entries: EntryRow[];
}

export interface TableNames {
  readonly session: "session" | "session_v2";
  readonly message: "message" | "session_message";
  readonly part: "part" | "session_part";
}

export interface Queries {
  readonly tables: TableNames;
  readonly sessions: string;
  readonly session: string;
  readonly children: string | undefined;
  readonly sessionPresent: string;
  readonly messages: string;
  readonly messageKeys: string;
  readonly messageData: string;
  readonly parts: string;
  readonly partsOfMessage: string;
  readonly entries: string | undefined;
}

export function parseIntegerColumn(value: unknown): number {
  return z.parse(IntegerColumn, value);
}

export function parseTextColumn(value: unknown): string {
  return z.parse(TextColumn, value);
}

export function parseSessionRow(value: unknown): SessionRow {
  return z.parse(SessionRowSchema, value);
}

export function parseMessageKey(value: unknown): MessageKey {
  return z.parse(MessageKeySchema, value);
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

export function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

export function compactionSourceKey(table: string, rowid: number): string {
  return `${table}:${rowid}`;
}

export function recordMessageCompaction(
  compactions: Map<string, Compaction>,
  table: string,
  rowid: number,
  compaction: SqliteSessionMessage["compaction"]
): { readonly sourceKey: string; readonly payload: CompactionPayload } {
  const sourceKey = compactionSourceKey(table, rowid);
  const payload: CompactionPayload = definedFields({
    trigger: compaction?.trigger,
    preTokens: compaction?.preTokens
  });
  compactions.set(`row:${sourceKey}`, { sourceKey, priority: 3, payload });
  return { sourceKey, payload };
}

/** Opens the database read-only, or a `ReadFailed` when the platform has no SQLite or the open throws. */
export function openDatabase(platform: SessionPlatform, path: string): Result<SqliteDatabase, ReadFailed> {
  const sqlite = platform.sqlite;
  if (sqlite === undefined) {
    return err(readFailed(path, "SQLite is not available on this platform"));
  }
  try {
    return ok(sqlite.open(path, { readonly: true }));
  } catch (error) {
    return err(thrown(path, error));
  }
}

const TableInfoRow = z.looseObject({ name: z.string() });

function hasColumn(
  database: SqliteDatabase,
  table: "session" | "message" | "session_v2" | "session_message",
  column: string
): boolean {
  const rows = database.prepare(`PRAGMA table_info(${table})`).all();
  return rows.some((row) => z.safeParse(TableInfoRow, row).data?.name === column);
}

function hasTable(database: SqliteDatabase, table: string | undefined): boolean {
  if (table === undefined) {
    return false;
  }
  return (
    database.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
    undefined
  );
}

/** Queries adapted to the table generation and optional columns this database actually has. */
function queriesOf(options: {
  readonly tables: TableNames;
  readonly softDeletes: boolean;
  readonly messageOrder: string;
  readonly messageType: boolean;
  readonly parentIds: boolean;
  readonly taskTypes: boolean;
  readonly entryTable: string | undefined;
  readonly partOrder: "id" | undefined;
}): Queries {
  const { tables, softDeletes, messageOrder, messageType, parentIds, taskTypes, entryTable, partOrder } = options;
  const live = softDeletes ? "time_deleted IS NULL" : undefined;
  const byId = live === undefined ? "id = ?" : `id = ? AND ${live}`;
  const sessionColumns = `rowid, id, title, directory, time_created, time_updated, version${parentIds ? ", parent_id" : ""}${taskTypes ? ", task_type" : ""}`;
  const typeColumn = messageType ? ", type" : "";
  const v2Parts = tables.part === "session_part";
  const v1PartsOrder = partOrder ?? "time_created, id";
  return {
    tables,
    sessions: `SELECT ${sessionColumns} FROM ${tables.session} ${live === undefined ? "" : `WHERE ${live} `}ORDER BY time_updated DESC, id`,
    session: `SELECT ${sessionColumns} FROM ${tables.session} WHERE ${byId}`,
    children: parentIds
      ? `SELECT ${sessionColumns} FROM ${tables.session} WHERE parent_id = ?${live === undefined ? "" : ` AND ${live}`} ORDER BY time_created, id`
      : undefined,
    sessionPresent: `SELECT 1 AS present FROM ${tables.session} WHERE ${byId}`,
    messages: `SELECT rowid, id${typeColumn}, time_created, data FROM ${tables.message} WHERE session_id = ? ORDER BY ${messageOrder}`,
    messageKeys: `SELECT rowid, id${typeColumn}, time_created FROM ${tables.message} WHERE session_id = ? ORDER BY ${messageOrder}`,
    messageData: `SELECT data FROM ${tables.message} WHERE rowid = ?`,
    parts: v2Parts
      ? "SELECT rowid, (message_id || ':' || ordinal) AS id, message_id, call_id, time_created, data FROM session_part WHERE session_id = ? ORDER BY ordinal, rowid"
      : `SELECT rowid, id, message_id, time_created, data FROM part WHERE session_id = ? ORDER BY ${v1PartsOrder}`,
    partsOfMessage: v2Parts
      ? "SELECT rowid, call_id, time_created, data FROM session_part WHERE session_id = ? AND message_id = ? ORDER BY ordinal, rowid"
      : `SELECT rowid, time_created, data FROM part WHERE session_id = ? AND message_id = ? ORDER BY ${v1PartsOrder}`,
    entries:
      entryTable === undefined
        ? undefined
        : `SELECT rowid, id, time_created, data FROM ${entryTable} WHERE session_id = ? AND type = ? ORDER BY time_created, id`
  };
}

export function queriesForDatabase(layout: SqliteSessionLayout, database: SqliteDatabase): Queries {
  const useV2 =
    layout.v2Tables === true &&
    hasTable(database, "session_v2") &&
    hasTable(database, "session_message") &&
    hasTable(database, "session_part");
  const tables: TableNames = useV2
    ? { session: "session_v2", message: "session_message", part: "session_part" }
    : { session: "session", message: "message", part: "part" };
  const softDeletes = layout.softDeletes && hasColumn(database, tables.session, "time_deleted");
  const messageOrder = useV2
    ? hasColumn(database, "session_message", "seq")
      ? "seq, time_created, id"
      : "time_created, id"
    : layout.messageSequence && hasColumn(database, "message", "sequence")
      ? "sequence, time_created, id"
      : "time_created, id";
  const messageType = useV2 && hasColumn(database, "session_message", "type");
  const entryTable = hasTable(database, layout.promptSnapshots?.table) ? layout.promptSnapshots?.table : undefined;
  return queriesOf({
    tables,
    softDeletes,
    messageOrder,
    messageType,
    parentIds: hasColumn(database, tables.session, "parent_id"),
    taskTypes: hasColumn(database, tables.session, "task_type"),
    entryTable,
    partOrder: layout.partOrder
  });
}

function isSubagent(layout: SqliteSessionLayout, row: SessionRow): boolean {
  return layout.isSubagent?.({ taskType: row.task_type }) ?? true;
}

/** Parent edges are classified before cycle detection, so a standalone fork breaks the chain too. */
export function discoverableSessions(layout: SqliteSessionLayout, rows: SessionRow[]): SessionRow[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const parents = new Map(
    rows.map((row) => [
      row.id,
      row.parent_id && byId.has(row.parent_id) && isSubagent(layout, row) ? row.parent_id : undefined
    ])
  );
  const roots = new Set(rows.filter((row) => parents.get(row.id) === undefined).map((row) => row.id));
  const visited = new Set<string>();
  for (const row of rows) {
    const path: string[] = [];
    const positions = new Map<string, number>();
    let at: string | undefined = row.id;
    while (at !== undefined && !visited.has(at) && !positions.has(at)) {
      positions.set(at, path.length);
      path.push(at);
      at = parents.get(at);
    }
    const cycleStart = at === undefined ? undefined : positions.get(at);
    if (cycleStart !== undefined) {
      const cycle = path.slice(cycleStart);
      roots.add(cycle.reduce((smallest, id) => (id < smallest ? id : smallest)));
    }
    for (const id of path) {
      visited.add(id);
    }
  }
  return rows.filter((row) => roots.has(row.id));
}

/** Iterative traversal also handles corrupt parent cycles without overflowing the call stack. */
export function sessionTree(
  layout: SqliteSessionLayout,
  database: SqliteDatabase,
  queries: Queries,
  root: SessionRow,
  signal: AbortSignal | undefined
): SessionRow[] {
  const sessions = [root];
  const visited = new Set([root.id]);
  if (queries.children === undefined) {
    return sessions;
  }
  const children = database.prepare(queries.children);
  for (let index = 0; index < sessions.length; index++) {
    signal?.throwIfAborted();
    for (const row of children.all(sessions[index]!.id)) {
      const child = parseSessionRow(row);
      if (!visited.has(child.id) && isSubagent(layout, child)) {
        visited.add(child.id);
        sessions.push(child);
      }
    }
  }
  return sessions;
}

export function readRows(
  layout: SqliteSessionLayout,
  database: SqliteDatabase,
  queries: Queries,
  path: string,
  sessionId: string
): Result<SessionRows, SessionNotFound | ReadFailed> {
  try {
    const session = database.prepare(queries.session).get(sessionId);
    if (session === undefined) {
      return err({ _tag: "SessionNotFound", path });
    }
    const messages = database.prepare(queries.messages).all(sessionId);
    const parts = database.prepare(queries.parts).all(sessionId);
    const promptSnapshots = layout.promptSnapshots;
    const entries =
      queries.entries === undefined || promptSnapshots === undefined
        ? []
        : database
            .prepare(queries.entries)
            .all(sessionId, promptSnapshots.entryType)
            .map((row) => z.parse(EntryRowSchema, row));
    return ok({
      session: parseSessionRow(session),
      messages: messages.map((row) => z.parse(MessageRowSchema, row)),
      parts: parts.map((row) => z.parse(PartRowSchema, row)),
      entries
    });
  } catch (error) {
    return err(thrown(path, error));
  }
}
