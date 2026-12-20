import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  assignSeq,
  catchSessionRead,
  createTranscript,
  detectEventCapabilities,
  emptyPrompts,
  emptyTotals,
  finalizeTranscriptEvents,
  finishPass,
  isPrompt,
  joinPath,
  openDatabase,
  sessionHead,
  statBelowRoot,
  tallyTranscriptPart,
  thrown,
  type Capability,
  type SessionAdapter,
  type SessionPlatform,
  type SessionReadError,
  type SessionRef,
  type SqliteDatabase,
  type TranscriptEvent,
  type SkippedRecord
} from "@rivus/agent-kit-sessions/spi";
import { GOOSE_DATABASE, GOOSE_DISPLAY_NAME, GOOSE_HOME, GOOSE_ID } from "./facts.js";
import { gooseSessionRoot } from "./layout.js";
import { gooseTime } from "./records.js";
import { GOOSE_CAPABILITIES, gooseLaneRecords } from "./sessions/events.js";
import { gooseDate, gooseSession, gooseSessions, gooseSessionTree, type GooseSession } from "./sessions/rows.js";

function withSession<T>(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined,
  read: (db: SqliteDatabase, session: GooseSession) => T
): Promise<Result<T, SessionReadError>> {
  return catchSessionRead<T, SessionReadError>(platform, ref.path, signal, async (guarded) => {
    const info = await guarded.fs.stat(ref.path, { followSymlinks: true });
    if (info?.kind !== "file" || ref.sessionId === undefined) {
      return err({ _tag: "SessionNotFound", path: ref.path });
    }
    const opened = openDatabase(guarded, ref.path);
    if (!opened.ok) {
      return opened;
    }
    try {
      opened.value.exec("BEGIN");
      const session = gooseSession(opened.value, ref.sessionId);
      return session === undefined ? err({ _tag: "SessionNotFound", path: ref.path }) : ok(read(opened.value, session));
    } catch (error) {
      signal?.throwIfAborted();
      return err(thrown(ref.path, error));
    } finally {
      opened.value.close();
    }
  });
}

export const gooseSessionAdapter: SessionAdapter = {
  specificationVersion: "sessions-v1",
  agent: GOOSE_ID,
  displayName: GOOSE_DISPLAY_NAME,
  capabilities: GOOSE_CAPABILITIES,
  home: GOOSE_HOME,
  roots: (home) => [gooseSessionRoot(home)],
  async *discover(platform, root, options = {}) {
    const path = joinPath(root, GOOSE_DATABASE);
    const stated = await statBelowRoot(platform, GOOSE_ID, root, path, options.signal);
    if (!stated.ok) {
      yield stated.error;
      return;
    }
    const opened = openDatabase(platform, path);
    if (!opened.ok) {
      yield { ref: { agent: GOOSE_ID, path }, error: opened.error };
      return;
    }
    try {
      const rows = gooseSessions(opened.value);
      const ids = new Set(rows.map((row) => row.id));
      const roots = rows.filter(
        (row) =>
          row.session_type !== "sub_agent" ||
          row.parent_session_id === undefined ||
          row.parent_session_id === row.id ||
          !ids.has(row.parent_session_id)
      );
      options.onTotal?.(roots.length);
      for (const row of roots) {
        options.signal?.throwIfAborted();
        const last = Math.max(
          gooseDate(row.updated_at) ?? 0,
          row.latest_message ?? 0,
          gooseTime(row.latest_usage ?? 0)
        );
        yield sessionHead(
          { agent: GOOSE_ID, path, sessionId: row.id },
          definedFields({
            title: row.name || undefined,
            cwd: row.working_dir || undefined,
            startedAt: gooseDate(row.created_at),
            lastAt: last > 0 ? last : undefined
          }),
          { sizeBytes: stated.value.size, mtimeMs: stated.value.mtimeMs }
        );
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      yield { ref: { agent: GOOSE_ID, path }, error: thrown(path, error) };
    } finally {
      opened.value.close();
    }
  },
  async detect(platform, ref) {
    if (!ref.path.replaceAll("\\", "/").endsWith(`/${GOOSE_DATABASE}`) || ref.sessionId === undefined) {
      return false;
    }
    const result = await withSession(platform, ref, undefined, () => true);
    return result.ok;
  },
  load: (platform, ref, options = {}) =>
    withSession(platform, ref, options.signal, (database, session) => {
      const tree = gooseSessionTree(database, session);
      const events: TranscriptEvent[] = [];
      const skipped: SkippedRecord[] = [];
      for (const row of tree) {
        const lane: TranscriptEvent[] = [];
        for (const record of gooseLaneRecords(
          database,
          ref.path,
          row.id,
          row.id === session.id ? undefined : row.id,
          options.signal
        )) {
          lane.push(...record.events);
          skipped.push(...record.skipped);
        }
        finalizeTranscriptEvents(lane);
        events.push(...lane);
      }
      assignSeq(events);
      const seen = new Set(detectEventCapabilities(events));
      if (tree.length > 1) {
        seen.add("subagents");
      }
      return createTranscript(
        GOOSE_ID,
        GOOSE_CAPABILITIES.filter((capability) => seen.has(capability)),
        {
          session: definedFields({
            id: session.id,
            title: session.name || undefined,
            cwd: session.working_dir || undefined,
            startedAt: gooseDate(session.created_at),
            endedAt: gooseDate(session.updated_at)
          }),
          agents: tree.map((row) =>
            definedFields({
              id: row.id,
              parentId: row.id === session.id ? undefined : row.parent_session_id,
              title: row.name || undefined
            })
          ),
          events,
          skipped
        }
      );
    }),
  summarize: (platform, ref, options = {}) =>
    withSession(platform, ref, options.signal, (database, session) => {
      const tree = gooseSessionTree(database, session);
      const totals = emptyTotals();
      const prompts = emptyPrompts(options.prompts);
      const seen = new Set<Capability>();
      for (const row of tree) {
        const isMain = row.id === session.id;
        for (const record of gooseLaneRecords(database, ref.path, row.id, undefined, options.signal)) {
          const texts: string[] = [];
          let starts = false;
          for (const event of record.events) {
            if (event.kind !== "user") {
              tallyTranscriptPart(event, totals, prompts, seen);
              continue;
            }
            if (!isMain || !isPrompt(event)) {
              continue;
            }
            starts = true;
            const text = event.payload.text?.trim();
            if (text) {
              texts.push(text);
            }
          }
          if (starts) {
            totals.turns++;
          }
          if (texts.length > 0) {
            prompts.add(texts.join("\n\n"));
          }
        }
      }
      if (tree.length > 1) {
        seen.add("subagents");
      }
      return finishPass(
        totals,
        GOOSE_CAPABILITIES.filter((capability) => seen.has(capability)),
        tree.length - 1,
        prompts.list
      );
    })
};
