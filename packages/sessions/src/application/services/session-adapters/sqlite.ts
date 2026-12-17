import { type CodingAgentId, definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/public";

import { joinPath } from "../../../lib/paths.js";
import { SESSION_TITLE_MAX } from "../../../domain/session/factories/session-head.js";
import {
  type SessionHead,
  type SessionListError,
  type SessionListFailure
} from "../../../domain/session/value-objects/session-head.js";
import { type SessionRef } from "../../../domain/session/value-objects/session-ref.js";
import {
  type ParsedTranscript,
  baseEvent,
  createTranscript
} from "../../../domain/transcript/factories/transcript-event.js";
import { assignSeq } from "../../../domain/transcript/services/event-ordering.js";
import { detectEventCapabilities } from "../../../domain/transcript/services/fold-transcript.js";
import { markOrphanToolResults } from "../../../domain/transcript/services/tool-result-pairing.js";
import { promptSnapshot, snapshotHasSystemPrompt } from "../../../domain/transcript/services/prompt-snapshot.js";
import { MAIN_LANE_ID } from "../../../domain/transcript/services/turns.js";
import { type SkippedRecord, type SourcePointer } from "../../../domain/transcript/value-objects/source-pointer.js";
import {
  type CompactionPayload,
  type TranscriptEvent
} from "../../../domain/transcript/value-objects/transcript-event.js";
import {
  type Capability,
  type Transcript,
  type TranscriptSession
} from "../../../domain/transcript/value-objects/transcript.js";
import { type Usage } from "../../../domain/usage/value-objects/usage.js";
import type { LoadOptions, SessionAdapter, SessionPlatform, SessionReadError } from "../../spi.js";
import { readFailed, thrown } from "../files/io-failure.js";
import { statBelowRoot } from "../files/walk.js";
import { mergeLanes } from "./lane-merge.js";
import {
  type Compaction,
  partOf,
  partStartTime,
  rememberCompaction,
  type SqliteSessionPart,
  toolEndTime,
  toolOutputOf
} from "./sqlite-parts.js";
import {
  adapterCapabilities,
  compactionSourceKey,
  discoverableSessions,
  openDatabase,
  parseJson,
  parseSessionRow,
  type PartRow,
  type Queries,
  queriesForDatabase,
  readRows,
  recordMessageCompaction,
  requestDuration,
  type SessionRow,
  type SessionRows,
  sessionTree,
  type SqliteDatabase,
  type TableNames
} from "./sqlite-queries.js";
import { summarizeSqliteSession } from "./sqlite-summarize.js";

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
 * The agent's entry rows (`session_entry` in ZCode) that snapshot the conversation's opening prompt. The adapter
 * reads only the rows of `entryType`, so the other entry types stay unread records; each read row becomes a
 * `prompt_snapshot` event or a skipped record.
 */
interface SqliteSessionPromptSnapshots {
  /** The table the entries live in, such as `session_entry`. */
  readonly table: string;
  /** The entry `type` the snapshots are stored under, such as `runtime/prompt_snapshot`. */
  readonly entryType: string;
  /** The agent's reading of an entry's JSON; `undefined` skips the row as an invalid entry. */
  parse(value: unknown): { systemPrompt?: string } | undefined;
}

/** What differs between the agents that keep sessions in the `session`/`message`/`part` table layout. */
export interface SqliteSessionLayout {
  readonly agent: CodingAgentId;
  /** The database file below a session root, such as `opencode.db`; a ref is detected by its extension. */
  readonly databaseFile: string;
  /** The session as an error message names it, such as `an OpenCode session`. */
  readonly sessionNoun: string;
  /** The `session` table soft-deletes rows by setting `time_deleted`; such a session no longer exists. */
  readonly softDeletes: boolean;
  /** The `message` table orders a session's rows by its `sequence` column before their creation time. */
  readonly messageSequence: boolean;
  /** Some writers order parts by their sortable IDs even when stored clocks go backwards. */
  readonly partOrder?: "id";
  /** Also read the OpenCode v2 table layout (`session_v2`, `session_message`, `session_part`) when present. */
  readonly v2Tables?: boolean;
  /** Whether a linked session is a subagent; standalone branches must not contribute copied history to their parent. */
  isSubagent?(session: { readonly taskType: string | undefined }): boolean;
  /** The agent's reading of a message row's JSON (and row-level `type` column when present); `undefined` skips the row as an invalid message. */
  message(value: unknown, type?: string): SqliteSessionMessage | undefined;
  /** The entry rows that snapshot the conversation's opening prompt, when the agent records them. */
  readonly promptSnapshots?: SqliteSessionPromptSnapshots;
}

function capabilitiesOf(
  events: readonly TranscriptEvent[],
  subagents: number,
  capabilities: readonly Capability[]
): Capability[] {
  const seen = new Set(detectEventCapabilities(events));
  if (events.some((event) => event.kind === "request" && event.payload.durationMs !== undefined)) {
    seen.add("durations");
  }
  if (subagents > 0) {
    seen.add("subagents");
  }
  if (events.some((event) => snapshotHasSystemPrompt(promptSnapshot(event)))) {
    seen.add("systemPrompt");
  }
  return capabilities.filter((capability) => seen.has(capability));
}

/** A `SourcePointer` for one SQLite row and column. */
export function sqliteSource(file: string, table: string, column: string, rowid: number, line: number): SourcePointer {
  return { file, offset: 0, length: 0, line, sqlite: { table, column, rowid } };
}

function source(
  file: string,
  table: TableNames[keyof TableNames],
  column: string,
  rowid: number,
  line: number
): SourcePointer {
  return sqliteSource(file, table, column, rowid, line);
}

function headOf(
  agent: CodingAgentId,
  path: string,
  row: SessionRow,
  file: { size: number; mtimeMs: number }
): SessionHead {
  return definedFields({
    ref: { agent, path, sessionId: row.id },
    lastActiveAt: row.time_updated || row.time_created || file.mtimeMs,
    sizeBytes: file.size,
    title: row.title === "" ? undefined : row.title.slice(0, SESSION_TITLE_MAX),
    cwd: row.directory === "" ? undefined : row.directory,
    startedAt: row.time_created === 0 ? undefined : row.time_created
  });
}

function translate(
  layout: SqliteSessionLayout,
  tables: TableNames,
  rows: SessionRows,
  dbPath: string,
  firstLine: number,
  skipInherited = false
): Transcript {
  let events: TranscriptEvent[] = [];
  const skipped: SkippedRecord[] = [];
  const compactions = new Map<string, Compaction>();
  const partsByMessage = new Map<string, PartRow[]>();
  for (const part of rows.parts) {
    const list = partsByMessage.get(part.message_id);
    if (list === undefined) {
      partsByMessage.set(part.message_id, [part]);
    } else {
      list.push(part);
    }
  }

  function skip(pointer: SourcePointer, reason: string): void {
    skipped.push({ reason, source: pointer });
  }

  skipped.push({
    reason: "session-header",
    source: source(dbPath, tables.session, "title", rows.session.rowid, firstLine)
  });
  let line = firstLine + 1;

  // Prompt snapshot entries precede the message walk: a snapshot records the conversation's opening prompt, and
  // ZCode writes the entry when the session opens. The last readable entry's prompt is the session's, the way a
  // later snapshot replaces an earlier one.
  let systemPrompt: string | undefined;
  for (const entryRow of rows.entries) {
    const entrySource = sqliteSource(
      dbPath,
      layout.promptSnapshots?.table ?? "session_entry",
      "data",
      entryRow.rowid,
      line++
    );
    const entryJson = parseJson(entryRow.data);
    if (!entryJson.ok) {
      skip(entrySource, "invalid-entry");
      continue;
    }
    const snapshot = layout.promptSnapshots?.parse(entryJson.value);
    if (snapshot === undefined) {
      skip(entrySource, "invalid-entry");
      continue;
    }
    if (snapshot.systemPrompt === undefined) {
      skip(entrySource, "empty-prompt-snapshot");
      continue;
    }
    systemPrompt = snapshot.systemPrompt;
    events.push(
      baseEvent(
        { ...entrySource, value: entryJson.value },
        "system",
        { type: "prompt_snapshot", systemPrompt: snapshot.systemPrompt },
        { id: entryRow.id, ts: entryRow.time_created }
      )
    );
  }

  function decodePart(
    partRow: PartRow
  ): { source: SourcePointer; value: unknown; part: SqliteSessionPart | undefined } | undefined {
    const partSource = source(dbPath, tables.part, "data", partRow.rowid, line++);
    const partJson = parseJson(partRow.data);
    if (!partJson.ok) {
      skip(partSource, "invalid-json");
      return undefined;
    }
    return { source: partSource, value: partJson.value, part: partOf(partJson.value) };
  }

  function emitAssistantPart(options: {
    readonly part: SqliteSessionPart | undefined;
    readonly partValue: unknown;
    readonly partSource: SourcePointer;
    readonly partId: string;
    readonly fallbackCallId: string;
    readonly fallbackTs: number;
    readonly requestKey: string;
    readonly role: string;
    readonly inline: boolean;
  }): void {
    const { part, partValue, partSource, partId, fallbackCallId, fallbackTs, requestKey, role, inline } = options;
    if (part === undefined) {
      if (!inline) {
        skip(partSource, "invalid-part");
      }
      return;
    }
    const ts = partStartTime(part, fallbackTs);
    if (part.type === "text") {
      events.push(
        baseEvent(
          { ...partSource, value: partValue },
          "assistant",
          { text: part.text ?? "" },
          definedFields({ id: inline ? partId : undefined, ts, requestId: requestKey })
        )
      );
    } else if (part.type === "reasoning") {
      events.push(
        baseEvent(
          { ...partSource, value: partValue },
          "reasoning",
          { text: part.text ?? "" },
          definedFields({ id: inline ? partId : undefined, ts, requestId: requestKey })
        )
      );
    } else if (part.type === "compaction") {
      const sourceKey = compactionSourceKey(partSource.sqlite!.table, partSource.sqlite!.rowid);
      const payload = rememberCompaction(compactions, part, role, sourceKey);
      if (payload === undefined) {
        if (!inline) {
          skip(partSource, `compaction:${part.timelineStatus}`);
        }
      } else {
        events.push(
          baseEvent(
            { ...partSource, value: partValue },
            "compaction",
            payload,
            definedFields({ id: inline ? partId : undefined, ts, requestId: requestKey })
          )
        );
      }
    } else if (part.type === "tool") {
      const callId = part.callID ?? part.id ?? fallbackCallId;
      const state = part.state;
      events.push(
        baseEvent(
          { ...partSource, value: partValue },
          "tool_call",
          definedFields({ callId, name: part.tool ?? part.name ?? "tool", args: state?.input }),
          { id: partId, ts, requestId: requestKey }
        )
      );
      if (state?.status === "completed" || state?.status === "error") {
        events.push(
          baseEvent(
            { ...partSource, value: partValue },
            "tool_result",
            definedFields({
              callId,
              output: toolOutputOf(state),
              isError: state.status === "error" || state.error !== undefined ? true : undefined
            }),
            { id: `${partId}:result`, ts: toolEndTime(part, ts), requestId: requestKey }
          )
        );
      }
    } else if (!inline) {
      skip(partSource, `part:${part.type}`);
    }
  }

  function emitRequest(
    messageSource: SourcePointer,
    messageValue: unknown,
    messageId: string,
    ts: number,
    requestKey: string,
    message: SqliteSessionMessage
  ): void {
    events.push(
      baseEvent(
        { ...messageSource, value: messageValue },
        "request",
        definedFields({
          granularity: "request" as const,
          model: message.model,
          responseId: messageId,
          finishReason: message.finish,
          durationMs: requestDuration(message),
          usage: message.usage
        }),
        { id: messageId, ts, requestId: requestKey }
      )
    );
  }

  for (const messageRow of rows.messages) {
    const messageSource = source(dbPath, tables.message, "data", messageRow.rowid, line++);
    const parts = partsByMessage.get(messageRow.id) ?? [];
    const messageJson = parseJson(messageRow.data);
    if (!messageJson.ok) {
      skip(messageSource, "invalid-json");
      continue;
    }
    const messageValue = messageJson.value;
    const message = layout.message(messageValue, messageRow.type);
    if (message === undefined) {
      skip(messageSource, "invalid-message");
      continue;
    }
    if (
      message.role === "user" ||
      message.role === "assistant" ||
      message.role === "compaction" ||
      (skipInherited && message.inherited)
    ) {
      partsByMessage.delete(messageRow.id);
    }
    if (skipInherited && message.inherited) {
      skip(messageSource, "inherited-message");
      for (const partRow of parts) {
        skip(source(dbPath, tables.part, "data", partRow.rowid, line++), "inherited-message-part");
      }
      continue;
    }
    const created = message.created ?? messageRow.time_created;

    if (message.role === "user") {
      if (message.text) {
        events.push(
          baseEvent({ ...messageSource, value: messageValue }, "user", { text: message.text }, { ts: created })
        );
      } else {
        skip(messageSource, "user-message-envelope");
      }
      for (const partRow of parts) {
        const decoded = decodePart(partRow);
        if (decoded === undefined) {
          continue;
        }
        if (decoded.part?.type === "text" && decoded.part.text) {
          events.push(
            baseEvent({ ...decoded.source, value: decoded.value }, "user", { text: decoded.part.text }, { ts: created })
          );
        } else if (decoded.part?.type === "compaction") {
          const sourceKey = compactionSourceKey(tables.part, partRow.rowid);
          const payload = rememberCompaction(compactions, decoded.part, message.role, sourceKey);
          if (payload === undefined) {
            skip(decoded.source, `compaction:${decoded.part.timelineStatus}`);
          } else {
            events.push(
              baseEvent({ ...decoded.source, value: decoded.value }, "compaction", payload, {
                ts: partStartTime(decoded.part, partRow.time_created)
              })
            );
          }
        } else {
          skip(decoded.source, `part:${decoded.part?.type ?? "unreadable"}`);
        }
      }
      continue;
    }

    if (message.role === "compaction") {
      const status = message.compaction?.status;
      if (status !== undefined && status !== "completed") {
        skip(messageSource, `compaction:${status}`);
      } else {
        const requestKey = message.usage !== undefined ? `request:${messageRow.id}` : undefined;
        if (requestKey !== undefined) {
          emitRequest(messageSource, messageValue, messageRow.id, created, requestKey, message);
        }
        const { payload } = recordMessageCompaction(compactions, tables.message, messageRow.rowid, message.compaction);
        events.push(
          baseEvent(
            { ...messageSource, value: messageValue },
            "compaction",
            payload,
            definedFields({
              id: requestKey === undefined ? undefined : `${messageRow.id}:compaction`,
              ts: created,
              requestId: requestKey
            })
          )
        );
      }
      for (const partRow of parts) {
        skip(source(dbPath, tables.part, "data", partRow.rowid, line++), "compaction-message-part");
      }
      continue;
    }

    if (message.role !== "assistant") {
      skip(messageSource, `message-role:${message.role}`);
      continue;
    }

    const requestKey = `request:${messageRow.id}`;
    emitRequest(messageSource, messageValue, messageRow.id, created, requestKey, message);

    if (message.content !== undefined) {
      for (let index = 0; index < message.content.length; index++) {
        const block = message.content[index];
        const partId = `${messageRow.id}:content:${index}`;
        emitAssistantPart({
          part: partOf(block),
          // Inline blocks live inside the message row, so `original` matches what `readOriginal(messageSource)` returns.
          partValue: messageValue,
          partSource: messageSource,
          partId,
          fallbackCallId: partId,
          fallbackTs: created,
          requestKey,
          role: message.role,
          inline: true
        });
      }
    }

    for (const partRow of parts) {
      const decoded = decodePart(partRow);
      if (decoded === undefined) {
        continue;
      }
      emitAssistantPart({
        part: decoded.part,
        partValue: decoded.value,
        partSource: decoded.source,
        partId: partRow.id,
        fallbackCallId: partRow.call_id ?? partRow.id,
        fallbackTs: partRow.time_created,
        requestKey,
        role: message.role,
        inline: false
      });
    }
  }

  // A part no message consumed — its message row is missing, or the row was skipped before its parts (invalid
  // JSON, an unknown shape, a role nothing translates) — is a skipped record, not a silent drop, so the record
  // accounting sees every input row.
  for (const parts of partsByMessage.values()) {
    for (const partRow of parts) {
      skip(source(dbPath, tables.part, "data", partRow.rowid, line++), "orphaned-part");
    }
  }

  const selectedCompactions = new Set(Array.from(compactions.values(), (compaction) => compaction.sourceKey));
  events = events.filter((event) => {
    if (
      event.kind !== "compaction" ||
      selectedCompactions.has(compactionSourceKey(event.source.sqlite!.table, event.source.sqlite!.rowid))
    ) {
      return true;
    }
    skip(event.source, "duplicate-compaction");
    return false;
  });
  assignSeq(events);
  const session: TranscriptSession = definedFields({
    id: rows.session.id,
    title: rows.session.title === "" ? undefined : rows.session.title,
    cwd: rows.session.directory === "" ? undefined : rows.session.directory,
    startedAt: rows.session.time_created === 0 ? undefined : rows.session.time_created,
    endedAt: rows.session.time_updated === 0 ? undefined : rows.session.time_updated,
    ...(systemPrompt === undefined ? {} : { systemPrompt })
  });
  const capabilities = capabilitiesOf(events, 0, adapterCapabilities(layout));
  const parsed: ParsedTranscript = definedFields({
    events,
    skipped,
    session,
    agentVersion: rows.session.version === "" ? undefined : rows.session.version,
    agents: [{ id: MAIN_LANE_ID }]
  });
  return createTranscript(layout.agent, capabilities, parsed);
}

/**
 * The session adapter of an agent that keeps every session in one SQLite database: one `session` row, `message` rows
 * with the message as JSON in the `data` column, and `part` rows for each message's text, reasoning, tool calls and
 * step boundaries (or the OpenCode v2 `session_v2`/`session_message`/`session_part` tables). A session id selects the
 * rows; the database path is the ref's path for every session in it.
 */
export function createSqliteSessionAdapter(layout: SqliteSessionLayout): SessionAdapter {
  const { agent } = layout;
  const extension = layout.databaseFile.slice(layout.databaseFile.lastIndexOf("."));
  const failure = (path: string, error: SessionListError): SessionListFailure => ({ ref: { agent, path }, error });

  /** Opens the ref's database for one session, closing it after `read`. */
  async function withSession<T>(
    platform: SessionPlatform,
    ref: SessionRef,
    signal: AbortSignal | undefined,
    read: (database: SqliteDatabase, queries: Queries, sessionId: string) => Result<T, SessionReadError>
  ): Promise<Result<T, SessionReadError>> {
    signal?.throwIfAborted();
    if (ref.sessionId === undefined) {
      return err(readFailed(ref.path, `${layout.sessionNoun} needs its session id`));
    }
    const database = openDatabase(platform, ref.path);
    if (!database.ok) {
      return database;
    }
    let queries: Queries;
    try {
      queries = queriesForDatabase(layout, database.value);
    } catch (error) {
      database.value.close();
      return err(thrown(ref.path, error));
    }
    try {
      return read(database.value, queries, ref.sessionId);
    } finally {
      database.value.close();
    }
  }

  return {
    specificationVersion: "sessions-v1",
    agent,
    displayName: agent,
    capabilities: adapterCapabilities(layout),
    roots: (home) => [home.path],
    async *discover(platform, root, options = {}) {
      const path = joinPath(root, layout.databaseFile);
      const stated = await statBelowRoot(platform, agent, root, path, options.signal);
      if (!stated.ok) {
        yield stated.error;
        return;
      }
      const info = stated.value;
      const database = openDatabase(platform, path);
      if (!database.ok) {
        yield failure(path, database.error);
        return;
      }
      try {
        const queries = queriesForDatabase(layout, database.value);
        const rows = discoverableSessions(
          layout,
          database.value
            .prepare(queries.sessions)
            .all()
            .map((row) => parseSessionRow(row))
        );
        options.onTotal?.(rows.length);
        for (const row of rows) {
          yield headOf(agent, path, row, info);
        }
      } catch (error) {
        options.signal?.throwIfAborted();
        yield failure(path, readFailed(path, String(error), error));
      } finally {
        database.value.close();
      }
    },
    async detect(platform, ref) {
      if (!ref.path.endsWith(extension) || ref.sessionId === undefined) {
        return false;
      }
      const database = openDatabase(platform, ref.path);
      if (!database.ok) {
        return false;
      }
      try {
        const queries = queriesForDatabase(layout, database.value);
        return database.value.prepare(queries.sessionPresent).get(ref.sessionId) !== undefined;
      } catch {
        return false;
      } finally {
        database.value.close();
      }
    },
    load: (platform, ref, options: LoadOptions = {}) =>
      withSession(platform, ref, options.signal, (database, queries, sessionId) => {
        try {
          options.signal?.throwIfAborted();
          const rows = readRows(layout, database, queries, ref.path, sessionId);
          if (!rows.ok) {
            return rows;
          }
          const sessions = sessionTree(layout, database, queries, rows.value.session, options.signal);
          const transcript = translate(layout, queries.tables, rows.value, ref.path, 1);
          const lanes = [transcript.events];
          // Line-based event ids and record accounting must stay unique across lanes sharing one database path.
          let nextLine = 2 + rows.value.entries.length + rows.value.messages.length + rows.value.parts.length;
          for (const child of sessions.slice(1)) {
            options.signal?.throwIfAborted();
            const childRows = readRows(layout, database, queries, ref.path, child.id);
            if (!childRows.ok) {
              return childRows;
            }
            const childTranscript = translate(layout, queries.tables, childRows.value, ref.path, nextLine, true);
            nextLine +=
              1 + childRows.value.entries.length + childRows.value.messages.length + childRows.value.parts.length;
            transcript.agents.push(
              definedFields({
                id: child.id,
                parentId: child.parent_id === sessionId ? MAIN_LANE_ID : child.parent_id,
                title: child.title || undefined,
                ...(childTranscript.session.systemPrompt === undefined
                  ? {}
                  : { systemPrompt: childTranscript.session.systemPrompt })
              })
            );
            for (const event of childTranscript.events) {
              event.agentId = child.id;
            }
            lanes.push(childTranscript.events);
            for (const skipped of childTranscript.skipped) {
              transcript.skipped.push(skipped);
            }
          }
          transcript.events = mergeLanes(lanes);
          markOrphanToolResults(transcript.events);
          assignSeq(transcript.events);
          transcript.capabilities = capabilitiesOf(transcript.events, sessions.length - 1, adapterCapabilities(layout));
          return ok(transcript);
        } catch (error) {
          options.signal?.throwIfAborted();
          return err(thrown(ref.path, error));
        }
      }),
    summarize: (platform, ref, options = {}) =>
      withSession(platform, ref, options.signal, (database, queries, sessionId) => {
        try {
          options.signal?.throwIfAborted();
          return summarizeSqliteSession(layout, queries, database, ref.path, sessionId, options);
        } catch (error) {
          options.signal?.throwIfAborted();
          return err(thrown(ref.path, error));
        }
      })
  };
}
