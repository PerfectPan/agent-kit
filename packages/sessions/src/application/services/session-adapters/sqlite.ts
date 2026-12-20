import { type CodingAgentId, definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/public";

import { SESSION_TITLE_MAX } from "../../../domain/session/factories/session-head.js";
import {
  type SessionHead,
  type SessionListError,
  type SessionListFailure
} from "../../../domain/session/value-objects/session-head.js";
import { type SessionRef } from "../../../domain/session/value-objects/session-ref.js";
import { assignSeq } from "../../../domain/transcript/services/event-ordering.js";
import { markOrphanToolResults } from "../../../domain/transcript/services/tool-result-pairing.js";
import { MAIN_LANE_ID } from "../../../domain/transcript/services/turns.js";
import { joinPath } from "../../../lib/paths.js";
import type { LoadOptions, SessionAdapter, SessionPlatform, SessionReadError } from "../../spi.js";
import { readFailed, thrown } from "../files/io-failure.js";
import { statBelowRoot } from "../files/walk.js";
import { type SqliteSessionMessage } from "../usage-decoders/sqlite-messages.js";
import { mergeLanes } from "./lane-merge.js";
import {
  discoverableSessions,
  openDatabase,
  parseSessionRow,
  type Queries,
  queriesForDatabase,
  readRows,
  type SessionRow,
  sessionTree,
  type SqliteDatabase
} from "./sqlite-queries.js";
import { summarizeSqliteSession } from "./sqlite-summarize.js";
import { adapterCapabilities, capabilitiesOf, sqliteSource, translateSqliteSession } from "./sqlite-translate.js";

export { sqliteSource };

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

  const capabilities = adapterCapabilities(layout);

  return {
    specificationVersion: "sessions-v1",
    agent,
    displayName: agent,
    capabilities,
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
          const transcript = translateSqliteSession(layout, queries.tables, rows.value, ref.path, 1);
          const lanes = [transcript.events];
          // Line-based event ids and record accounting must stay unique across lanes sharing one database path.
          let nextLine = 2 + rows.value.entries.length + rows.value.messages.length + rows.value.parts.length;
          for (const child of sessions.slice(1)) {
            options.signal?.throwIfAborted();
            const childRows = readRows(layout, database, queries, ref.path, child.id);
            if (!childRows.ok) {
              return childRows;
            }
            const childTranscript = translateSqliteSession(
              layout,
              queries.tables,
              childRows.value,
              ref.path,
              nextLine,
              true
            );
            nextLine +=
              1 + childRows.value.entries.length + childRows.value.messages.length + childRows.value.parts.length;
            transcript.agents.push(
              definedFields({
                id: child.id,
                parentId: child.parent_id === sessionId ? MAIN_LANE_ID : child.parent_id,
                title: child.title || undefined,
                systemPrompt: childTranscript.session.systemPrompt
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
          transcript.capabilities = capabilitiesOf(transcript.events, sessions.length - 1, capabilities);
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
          return summarizeSqliteSession(layout, queries, database, ref.path, sessionId, capabilities, options);
        } catch (error) {
          options.signal?.throwIfAborted();
          return err(thrown(ref.path, error));
        }
      })
  };
}
