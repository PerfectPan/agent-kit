import { definedFields } from "@rivus/agent-kit-catalog/public";

import { baseEvent } from "../../../domain/transcript/factories/transcript-event.js";
import { type SkippedRecord, type SourcePointer } from "../../../domain/transcript/value-objects/source-pointer.js";
import { type TranscriptEvent } from "../../../domain/transcript/value-objects/transcript-event.js";
import { type SqliteSessionMessage, requestDuration } from "../usage-decoders/sqlite-messages.js";
import {
  type Compaction,
  compactionSourceKey,
  partOf,
  partStartTime,
  rememberCompaction,
  type SqliteSessionPart,
  toolEndTime,
  toolOutputOf
} from "./sqlite-parts.js";
import { parseJson, type PartRow, type SessionRows, type TableNames } from "./sqlite-queries.js";
import type { SqliteSessionLayout } from "./sqlite.js";

/** A `SourcePointer` for one SQLite row and column. */
export function sqliteSource(file: string, table: string, column: string, rowid: number, line: number): SourcePointer {
  return { file, offset: 0, length: 0, line, sqlite: { table, column, rowid } };
}

export interface TranslateState {
  readonly layout: SqliteSessionLayout;
  readonly tables: TableNames;
  readonly dbPath: string;
  readonly events: TranscriptEvent[];
  readonly skipped: SkippedRecord[];
  readonly compactions: Map<string, Compaction>;
  line: number;
}

export function skipRow(state: TranslateState, pointer: SourcePointer, reason: string): void {
  state.skipped.push({ reason, source: pointer });
}

export function decodePartRow(
  state: TranslateState,
  partRow: PartRow
): { source: SourcePointer; value: unknown; part: SqliteSessionPart | undefined } | undefined {
  const partSource = sqliteSource(state.dbPath, state.tables.part, "data", partRow.rowid, state.line++);
  const partJson = parseJson(partRow.data);
  if (!partJson.ok) {
    skipRow(state, partSource, "invalid-json");
    return undefined;
  }
  return { source: partSource, value: partJson.value, part: partOf(partJson.value) };
}

export function emitRequestEvent(
  state: TranslateState,
  messageSource: SourcePointer,
  messageValue: unknown,
  messageId: string,
  ts: number,
  requestKey: string,
  message: SqliteSessionMessage
): void {
  state.events.push(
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

export interface AssistantPartOptions {
  readonly part: SqliteSessionPart | undefined;
  readonly partValue: unknown;
  readonly partSource: SourcePointer;
  readonly partId: string;
  readonly fallbackCallId: string;
  readonly fallbackTs: number;
  readonly requestKey: string;
  readonly role: string;
  readonly inline: boolean;
}

function emitTextPart(
  state: TranslateState,
  kind: "assistant" | "reasoning",
  part: SqliteSessionPart,
  options: AssistantPartOptions,
  ts: number
): void {
  state.events.push(
    baseEvent(
      { ...options.partSource, value: options.partValue },
      kind,
      { text: part.text ?? "" },
      definedFields({ id: options.inline ? options.partId : undefined, ts, requestId: options.requestKey })
    )
  );
}

function emitAssistantCompaction(
  state: TranslateState,
  part: SqliteSessionPart,
  options: AssistantPartOptions,
  ts: number
): void {
  if (options.inline) {
    return;
  }
  const { partSource, partValue, requestKey, role } = options;
  const sourceKey = compactionSourceKey(partSource.sqlite!.table, partSource.sqlite!.rowid);
  const payload = rememberCompaction(state.compactions, part, role, sourceKey);
  if (payload === undefined) {
    skipRow(state, partSource, `compaction:${part.timelineStatus}`);
  } else {
    state.events.push(
      baseEvent(
        { ...partSource, value: partValue },
        "compaction",
        payload,
        definedFields({ ts, requestId: requestKey })
      )
    );
  }
}

function emitToolPart(state: TranslateState, part: SqliteSessionPart, options: AssistantPartOptions, ts: number): void {
  const { partSource, partValue, partId, fallbackCallId, requestKey } = options;
  const callId = part.callID ?? part.id ?? fallbackCallId;
  const toolState = part.state;
  state.events.push(
    baseEvent(
      { ...partSource, value: partValue },
      "tool_call",
      definedFields({ callId, name: part.tool ?? part.name ?? "tool", args: toolState?.input }),
      { id: partId, ts, requestId: requestKey }
    )
  );
  if (toolState?.status === "completed" || toolState?.status === "error") {
    state.events.push(
      baseEvent(
        { ...partSource, value: partValue },
        "tool_result",
        definedFields({
          callId,
          output: toolOutputOf(toolState),
          isError: toolState.status === "error" || toolState.error !== undefined ? true : undefined
        }),
        { id: `${partId}:result`, ts: toolEndTime(part, ts), requestId: requestKey }
      )
    );
  }
}

export function emitAssistantPart(state: TranslateState, options: AssistantPartOptions): void {
  const { part, partSource, fallbackTs, inline } = options;
  if (part === undefined) {
    if (!inline) {
      skipRow(state, partSource, "invalid-part");
    }
    return;
  }
  const ts = partStartTime(part, fallbackTs);
  if (part.type === "text" || part.type === "reasoning") {
    emitTextPart(state, part.type === "text" ? "assistant" : "reasoning", part, options, ts);
  } else if (part.type === "compaction") {
    emitAssistantCompaction(state, part, options, ts);
  } else if (part.type === "tool") {
    emitToolPart(state, part, options, ts);
  } else if (!inline) {
    skipRow(state, partSource, `part:${part.type}`);
  }
}

export function emitUserMessage(
  state: TranslateState,
  messageSource: SourcePointer,
  messageValue: unknown,
  message: SqliteSessionMessage,
  created: number,
  parts: readonly PartRow[]
): void {
  if (message.text) {
    state.events.push(
      baseEvent({ ...messageSource, value: messageValue }, "user", { text: message.text }, { ts: created })
    );
  } else {
    skipRow(state, messageSource, "user-message-envelope");
  }
  for (const partRow of parts) {
    const decoded = decodePartRow(state, partRow);
    if (decoded === undefined) {
      continue;
    }
    if (decoded.part?.type === "text" && decoded.part.text) {
      state.events.push(
        baseEvent({ ...decoded.source, value: decoded.value }, "user", { text: decoded.part.text }, { ts: created })
      );
    } else if (decoded.part?.type === "compaction") {
      const sourceKey = compactionSourceKey(state.tables.part, partRow.rowid);
      const payload = rememberCompaction(state.compactions, decoded.part, message.role, sourceKey);
      if (payload === undefined) {
        skipRow(state, decoded.source, `compaction:${decoded.part.timelineStatus}`);
      } else {
        state.events.push(
          baseEvent({ ...decoded.source, value: decoded.value }, "compaction", payload, {
            ts: partStartTime(decoded.part, partRow.time_created)
          })
        );
      }
    } else {
      skipRow(state, decoded.source, `part:${decoded.part?.type ?? "unreadable"}`);
    }
  }
}

export function emitPromptSnapshots(state: TranslateState, entries: SessionRows["entries"]): string | undefined {
  let systemPrompt: string | undefined;
  for (const entryRow of entries) {
    const entrySource = sqliteSource(
      state.dbPath,
      state.layout.promptSnapshots?.table ?? "session_entry",
      "data",
      entryRow.rowid,
      state.line++
    );
    const entryJson = parseJson(entryRow.data);
    if (!entryJson.ok) {
      skipRow(state, entrySource, "invalid-entry");
      continue;
    }
    const snapshot = state.layout.promptSnapshots?.parse(entryJson.value);
    if (snapshot === undefined) {
      skipRow(state, entrySource, "invalid-entry");
      continue;
    }
    if (snapshot.systemPrompt === undefined) {
      skipRow(state, entrySource, "empty-prompt-snapshot");
      continue;
    }
    systemPrompt = snapshot.systemPrompt;
    state.events.push(
      baseEvent(
        { ...entrySource, value: entryJson.value },
        "system",
        { type: "prompt_snapshot", systemPrompt: snapshot.systemPrompt },
        { id: entryRow.id, ts: entryRow.time_created }
      )
    );
  }
  return systemPrompt;
}
