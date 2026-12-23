import { definedFields } from "@rivus/agent-kit-catalog/public";

import {
  type ParsedTranscript,
  baseEvent,
  createTranscript
} from "../../../domain/transcript/factories/transcript-event.js";
import { assignSeq } from "../../../domain/transcript/services/event-ordering.js";
import { detectEventCapabilities } from "../../../domain/transcript/services/fold-transcript.js";
import { promptSnapshot, snapshotHasSystemPrompt } from "../../../domain/transcript/services/prompt-snapshot.js";
import { MAIN_LANE_ID } from "../../../domain/transcript/services/turns.js";
import { type SourcePointer } from "../../../domain/transcript/value-objects/source-pointer.js";
import { type TranscriptEvent } from "../../../domain/transcript/value-objects/transcript-event.js";
import {
  type Capability,
  type Transcript,
  type TranscriptSession
} from "../../../domain/transcript/value-objects/transcript.js";
import { type SqliteSessionMessage } from "../usage-decoders/sqlite-messages.js";
import {
  decodePartRow,
  emitAssistantPart,
  emitPromptSnapshots,
  emitRequestEvent,
  emitUserMessage,
  skipRow,
  sqliteSource,
  type TranslateState
} from "./sqlite-emit.js";
import { type Compaction, compactionSourceKey, partOf, recordMessageCompaction } from "./sqlite-parts.js";
import { parseJson, type PartRow, type SessionRows, type TableNames } from "./sqlite-queries.js";
import type { SqliteSessionLayout } from "./sqlite.js";

export { sqliteSource };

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

export function capabilitiesOf(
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

function groupPartsByMessage(parts: readonly PartRow[]): Map<string, PartRow[]> {
  const partsByMessage = new Map<string, PartRow[]>();
  for (const part of parts) {
    const list = partsByMessage.get(part.message_id);
    if (list === undefined) {
      partsByMessage.set(part.message_id, [part]);
    } else {
      list.push(part);
    }
  }
  return partsByMessage;
}

function skipParts(state: TranslateState, parts: readonly PartRow[], reason: string): void {
  for (const partRow of parts) {
    skipRow(state, sqliteSource(state.dbPath, state.tables.part, "data", partRow.rowid, state.line++), reason);
  }
}

interface MessageRowContext {
  readonly messageRow: SessionRows["messages"][number];
  readonly messageSource: SourcePointer;
  readonly messageValue: unknown;
  readonly message: SqliteSessionMessage;
  readonly created: number;
  readonly parts: readonly PartRow[];
}

function emitCompactionMessage(state: TranslateState, ctx: MessageRowContext): void {
  const { messageRow, messageSource, messageValue, message, created, parts } = ctx;
  const compaction = message.compaction!;
  if (compaction.status !== "completed") {
    skipRow(state, messageSource, `compaction:${compaction.status ?? "unknown"}`);
  } else {
    const requestKey = message.usage !== undefined ? `request:${messageRow.id}` : undefined;
    if (requestKey !== undefined) {
      emitRequestEvent(state, messageSource, messageValue, messageRow.id, created, requestKey, message);
    }
    const { payload } = recordMessageCompaction(state.compactions, state.tables.message, messageRow.rowid, compaction);
    state.events.push(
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
  skipParts(state, parts, "compaction-message-part");
}

function emitAssistantMessage(state: TranslateState, ctx: MessageRowContext): void {
  const { messageRow, messageSource, messageValue, message, created, parts } = ctx;
  const requestKey = `request:${messageRow.id}`;
  emitRequestEvent(state, messageSource, messageValue, messageRow.id, created, requestKey, message);

  for (let index = 0; index < (message.content?.length ?? 0); index++) {
    const partId = `${messageRow.id}:content:${index}`;
    emitAssistantPart(state, {
      part: partOf(message.content![index]),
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

  for (const partRow of parts) {
    const decoded = decodePartRow(state, partRow);
    if (decoded === undefined) {
      continue;
    }
    emitAssistantPart(state, {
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

function translateMessageRow(
  state: TranslateState,
  messageRow: SessionRows["messages"][number],
  partsByMessage: Map<string, PartRow[]>,
  skipInherited: boolean
): void {
  const messageSource = sqliteSource(state.dbPath, state.tables.message, "data", messageRow.rowid, state.line++);
  const parts = partsByMessage.get(messageRow.id) ?? [];
  const messageJson = parseJson(messageRow.data);
  if (!messageJson.ok) {
    skipRow(state, messageSource, "invalid-json");
    return;
  }
  const messageValue = messageJson.value;
  const message = state.layout.message(messageValue, messageRow.type);
  if (message === undefined) {
    skipRow(state, messageSource, "invalid-message");
    return;
  }
  const isMessageCompaction = message.role === "compaction" && message.compaction !== undefined;
  if (
    message.role === "user" ||
    message.role === "assistant" ||
    isMessageCompaction ||
    (skipInherited && message.inherited)
  ) {
    partsByMessage.delete(messageRow.id);
  }
  if (skipInherited && message.inherited) {
    skipRow(state, messageSource, "inherited-message");
    skipParts(state, parts, "inherited-message-part");
    return;
  }
  const created = message.created ?? messageRow.time_created;
  if (message.role === "user") {
    emitUserMessage(state, messageSource, messageValue, message, created, parts);
  } else if (isMessageCompaction) {
    emitCompactionMessage(state, { messageRow, messageSource, messageValue, message, created, parts });
  } else if (message.role !== "assistant") {
    skipRow(state, messageSource, `message-role:${message.role}`);
  } else {
    emitAssistantMessage(state, { messageRow, messageSource, messageValue, message, created, parts });
  }
}

export function translateSqliteSession(
  layout: SqliteSessionLayout,
  tables: TableNames,
  rows: SessionRows,
  dbPath: string,
  firstLine: number,
  skipInherited = false
): Transcript {
  const state: TranslateState = {
    layout,
    tables,
    dbPath,
    events: [],
    skipped: [],
    compactions: new Map<string, Compaction>(),
    line: firstLine + 1
  };
  const partsByMessage = groupPartsByMessage(rows.parts);

  state.skipped.push({
    reason: "session-header",
    source: sqliteSource(dbPath, tables.session, "title", rows.session.rowid, firstLine)
  });

  // Prompt snapshot entries precede the message walk: a snapshot records the conversation's opening prompt, and
  // ZCode writes the entry when the session opens. The last readable entry's prompt is the session's, the way a
  // later snapshot replaces an earlier one.
  const systemPrompt = emitPromptSnapshots(state, rows.entries);

  for (const messageRow of rows.messages) {
    translateMessageRow(state, messageRow, partsByMessage, skipInherited);
  }

  // A part no message consumed — its message row is missing, or the row was skipped before its parts (invalid
  // JSON, an unknown shape, a role nothing translates) — is a skipped record, not a silent drop, so the record
  // accounting sees every input row.
  for (const parts of partsByMessage.values()) {
    skipParts(state, parts, "orphaned-part");
  }

  const selectedCompactions = new Set(Array.from(state.compactions.values(), (compaction) => compaction.sourceKey));
  const events = state.events.filter((event) => {
    if (
      event.kind !== "compaction" ||
      selectedCompactions.has(compactionSourceKey(event.source.sqlite!.table, event.source.sqlite!.rowid))
    ) {
      return true;
    }
    skipRow(state, event.source, "duplicate-compaction");
    return false;
  });
  assignSeq(events);
  const session: TranscriptSession = definedFields({
    id: rows.session.id,
    title: rows.session.title === "" ? undefined : rows.session.title,
    cwd: rows.session.directory === "" ? undefined : rows.session.directory,
    startedAt: rows.session.time_created === 0 ? undefined : rows.session.time_created,
    endedAt: rows.session.time_updated === 0 ? undefined : rows.session.time_updated,
    systemPrompt
  });
  const capabilities = capabilitiesOf(events, 0, adapterCapabilities(layout));
  const parsed: ParsedTranscript = definedFields({
    events,
    skipped: state.skipped,
    session,
    agentVersion: rows.session.version === "" ? undefined : rows.session.version,
    agents: [{ id: MAIN_LANE_ID }]
  });
  return createTranscript(layout.agent, capabilities, parsed);
}
