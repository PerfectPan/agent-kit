import { type Result, definedFields, err, ok } from "@rivus/agent-kit-catalog/spi";
import {
  type Capability,
  type ParsedTranscript,
  type PromptSnapshotPayload,
  type RequestPayload,
  type SourcedRecord,
  type TranscriptEvent,
  type TranscriptEventBody,
  type RecordTranslation,
  baseEvent,
  createTranslationBuffer,
  detectEventCapabilities,
  joinedPartText,
  latestSnapshot,
  lineId,
  shadowBefore,
  snapshotHasSystemPrompt,
  snapshotHasTools,
  type UnknownFormatGeneration,
  unknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";

import { PI_ID } from "../facts.js";
import {
  type PiEntryValue,
  type PiHeaderValue,
  type PiContentPart,
  type PiMessageValue,
  type PiToolValue,
  piContentParts,
  piEntryOf,
  piHeaderOf,
  PI_SESSION_VERSION,
  piUsageOf
} from "../records.js";

/** The record types a read handles as bookkeeping: they become skipped records, never events. */
const BOOKKEEPING = new Set(["session_info", "label", "custom"]);

/** Whether a message content has an image part. */
function hasImage(parts: readonly PiContentPart[]): boolean {
  return parts.some((part) => part.kind === "image");
}

function imageMediaType(parts: readonly PiContentPart[]): string | undefined {
  const image = parts.find((part) => part.kind === "image");
  return image?.kind === "image" ? image.mediaType : undefined;
}

function requestOf(entry: PiEntryValue, model: string | undefined): RequestPayload {
  const message = entry.message;
  const resolvedModel = message?.model ?? model;
  return definedFields({
    granularity: "request" as const,
    model: resolvedModel || undefined,
    responseId: message?.responseId,
    usage: piUsageOf(message?.usage),
    finishReason: message?.stopReason
  });
}

/**
 * The system prompt and tools replayed so far. Pi persists system messages as deltas: the leading one declares the
 * prompt sections and the tools, and a later one appends `content`, replaces or removes sections by name and adds or
 * removes tools. Replaying them in file order is Pi's own `getCurrentSystemMessage` / `getCurrentTools`.
 */
interface PiPromptState {
  readonly content: string[];
  readonly sections: Map<string, string>;
  readonly tools: Map<string, PiToolValue>;
  /** Whether a system message so far recorded tool state; until one does, the tool list was not recorded. */
  toolsRecorded: boolean;
}

function emptyPromptState(): PiPromptState {
  return { content: [], sections: new Map(), tools: new Map(), toolsRecorded: false };
}

/** A system message's instruction text; a content array renders its text parts. */
function systemContentText(content: unknown): string {
  return typeof content === "string" ? content : joinedPartText(piContentParts(content));
}

function applySystemMessage(state: PiPromptState, message: PiMessageValue): void {
  const text = systemContentText(message.content);
  if (text !== "") {
    state.content.push(text);
  }
  for (const [name, value] of Object.entries(message.sections ?? {})) {
    if (value === null) {
      state.sections.delete(name);
    } else {
      state.sections.set(name, value);
    }
  }
  for (const tool of message.toolsRemoved ?? []) {
    state.tools.delete(tool.name);
  }
  for (const tool of message.toolsAdded ?? []) {
    state.tools.set(tool.name, tool);
  }
  if (message.toolsAdded !== undefined || message.toolsRemoved !== undefined) {
    state.toolsRecorded = true;
  }
}

/** The snapshot of a replayed state: the prompt as Pi renders it (`getSystemMessageText`), and the tools when recorded. */
function snapshotOf(state: PiPromptState): PromptSnapshotPayload {
  const text = [state.content.join("\n\n"), ...state.sections.values()].filter((part) => part !== "").join("\n\n");
  return {
    type: "prompt_snapshot",
    ...(text !== "" ? { systemPrompt: text } : {}),
    ...(state.toolsRecorded ? { tools: [...state.tools.values()] } : {})
  };
}

/** Everything a Pi session can record. A transcript lists the subset its own records show. */
export const PI_CAPABILITIES: readonly Capability[] = [
  "requests",
  "usage",
  "reasoning",
  "compaction",
  "compactionTokens",
  "systemPrompt",
  "toolSchemas"
];

/**
 * What one translated session can show. A session with no usage lists no `usage`, and so on; the prompt and the tools
 * ride its system messages, so a session lists them only when a snapshot or the session records them.
 */
export function piCapabilities(transcript: Pick<ParsedTranscript, "events" | "session">): Capability[] {
  const out = detectEventCapabilities(transcript.events);
  if (transcript.session.systemPrompt !== undefined || latestSnapshot(transcript.events, snapshotHasSystemPrompt)) {
    out.push("systemPrompt");
  }
  if (transcript.session.tools !== undefined || latestSnapshot(transcript.events, snapshotHasTools)) {
    out.push("toolSchemas");
  }
  return out;
}

export interface PiTranslationOptions {
  /** Keep every event; `false` is the summarize pass, which keeps only what the caller counts. */
  readonly retain: boolean;
  /** The session id from the ref, when the header records none. */
  readonly sessionId?: string;
}

export type PiTranslation = RecordTranslation;

function emitPiAssistantParts(
  parts: readonly PiContentPart[],
  record: SourcedRecord,
  ts: number,
  requestKey: string,
  emit: (event: TranscriptEvent) => TranscriptEvent
): void {
  let partIndex = 1;
  const emitPart = (body: TranscriptEventBody): void => {
    emit(baseEvent(record, body.kind, body.payload, { id: lineId(record, partIndex++), ts, requestId: requestKey }));
  };
  for (const part of parts) {
    if (part.kind === "text") {
      emitPart({ kind: "assistant", payload: { text: part.text } });
    } else if (part.kind === "thinking") {
      emitPart({ kind: "reasoning", payload: part.redacted ? { redacted: true } : { text: part.text } });
    } else if (part.kind === "tool_call") {
      emitPart({ kind: "tool_call", payload: definedFields({ callId: part.id, name: part.name, args: part.args }) });
    } else if (part.kind === "image") {
      emitPart({ kind: "assistant", payload: definedFields({ image: true, mediaType: part.mediaType }) });
    } else {
      emitPart({ kind: "unknown", payload: { type: part.type } });
    }
  }
}

function emitPiToolMessage(
  record: SourcedRecord,
  ts: number,
  entry: PiEntryValue,
  message: PiMessageValue,
  emit: (event: TranscriptEvent) => TranscriptEvent
): boolean {
  if (message.role === "toolResult") {
    const text = joinedPartText(piContentParts(message.content));
    const payload = definedFields({
      callId: message.toolCallId ?? "",
      output: text || undefined,
      isError: message.isError === true ? true : undefined
    });
    emit(baseEvent(record, "tool_result", payload, { ts }));
    return true;
  }
  if (message.role === "bashExecution") {
    const callId = entry.id ?? lineId(record, 0);
    const exitCode = message.exitCode;
    const isError = message.cancelled === true || (exitCode !== undefined && exitCode !== 0);
    const call = { callId, name: "bash", args: { command: message.command ?? "" } };
    const result = definedFields({
      callId,
      output: message.output ?? "",
      exitCode,
      isError: isError ? true : undefined
    });
    emit(baseEvent(record, "tool_call", call, { id: lineId(record, 0), ts }));
    emit(baseEvent(record, "tool_result", result, { id: lineId(record, 1), ts }));
    return true;
  }
  return false;
}

function emitPiMessage(
  record: SourcedRecord,
  ts: number,
  entry: PiEntryValue,
  model: string | undefined,
  emit: (event: TranscriptEvent) => TranscriptEvent,
  skip: (record: SourcedRecord, reason: string) => void,
  onSystemMessage: (message: PiMessageValue) => void
): void {
  const message = entry.message;
  if (message === undefined) {
    skip(record, "message-without-body");
    return;
  }
  const emitUser = (payload: Record<string, unknown>) => emit(baseEvent(record, "user", payload, { ts }));
  if (message.role === "system") {
    onSystemMessage(message);
    return;
  }
  if (message.role === "user") {
    const parts = piContentParts(message.content);
    const text = joinedPartText(parts);
    emitUser(
      definedFields({
        text: text || undefined,
        image: hasImage(parts) ? true : undefined,
        mediaType: imageMediaType(parts)
      })
    );
    return;
  }
  if (message.role === "assistant") {
    const requestId = lineId(record, 0);
    const requestKey = `request:${requestId}`;
    emit(baseEvent(record, "request", requestOf(entry, model), { id: requestId, ts, requestId: requestKey }));
    emitPiAssistantParts(piContentParts(message.content), record, ts, requestKey, emit);
    return;
  }
  if (emitPiToolMessage(record, ts, entry, message, emit)) {
    return;
  }
  if (message.role === "custom") {
    skip(record, "custom-message");
    return;
  }
  if (message.role === "branchSummary") {
    emitUser({ text: message.summary ?? "", injected: true });
    return;
  }
  if (message.role === "compactionSummary") {
    emitUser({ text: message.summary ?? "", compactSummary: true });
    return;
  }
  skip(record, `message-role:${message.role}`);
}

/**
 * One Pi session file into transcript events. The file is a tree: `id`/`parentId` link entries, and the last entry is
 * the current leaf. The adapter reads the file in order, so a branch that was left behind still appears; its records
 * are not on the leaf's path, and a `branch_summary` is the agent's own record of coming back from it. Compaction
 * cuts the context at `firstKeptEntryId`: the events before that entry are shadowed by the compaction event.
 *
 * System messages replay into `prompt_snapshot` events: each one carries the prompt and tools as Pi would render them
 * at that point, and a compaction's checkpoint restarts the replay from the state it records.
 */
export function createPiTranslation(options: PiTranslationOptions): PiTranslation {
  const buffer = createTranslationBuffer(options.retain);
  const { emit, skip } = buffer;
  const lineById = new Map<string, number>();
  const cuts: { event: TranscriptEvent; firstKeptLine: number | undefined }[] = [];
  let prompt = emptyPromptState();
  let systemPrompt: string | undefined;
  let tools: unknown[] | undefined;
  let header: PiHeaderValue | undefined;
  let model: string | undefined;
  let title: string | undefined;
  let first = true;

  function emitUser(record: SourcedRecord, ts: number, payload: Record<string, unknown>): TranscriptEvent {
    return emit(baseEvent(record, "user", payload, { ts }));
  }

  /** The snapshot of the replayed state at `record`: the session's prompt and tools come from the latest that records each. */
  function emitSnapshot(record: SourcedRecord, ts: number, partIndex: number): void {
    const snapshot = snapshotOf(prompt);
    if (snapshot.systemPrompt !== undefined) {
      systemPrompt = snapshot.systemPrompt;
    }
    if (snapshot.tools !== undefined) {
      tools = snapshot.tools;
    }
    emit(baseEvent(record, "system", snapshot, { id: lineId(record, partIndex), ts }));
  }

  function emitEntry(
    record: SourcedRecord,
    ts: number,
    entry: PiEntryValue
  ): Result<readonly TranscriptEvent[], UnknownFormatGeneration> {
    switch (entry.type) {
      case "message":
        emitPiMessage(record, ts, entry, model, emit, skip, (message) => {
          if (options.retain) {
            applySystemMessage(prompt, message);
            emitSnapshot(record, ts, 0);
          }
        });
        return ok([]);
      case "compaction": {
        const compaction = baseEvent(
          record,
          "compaction",
          definedFields({ preTokens: entry.tokensBefore, summary: entry.summary }),
          { ts }
        );
        emit(compaction);
        cuts.push({
          event: compaction,
          firstKeptLine: entry.firstKeptEntryId === undefined ? undefined : lineById.get(entry.firstKeptEntryId)
        });
        // Pi continues from the checkpoint's system message, so the replay restarts from the state it records.
        if (options.retain && entry.systemMessage !== undefined) {
          prompt = emptyPromptState();
          applySystemMessage(prompt, entry.systemMessage);
          emitSnapshot(record, ts, 1);
        }
        return ok([]);
      }
      case "branch_summary":
        emitUser(record, ts, { text: entry.summary ?? "", injected: true, branchSummary: true });
        return ok([]);
      case "model_change":
        model = entry.modelId;
        emit(
          baseEvent(
            record,
            "system",
            definedFields({ type: "model_change", provider: entry.provider, model: entry.modelId }),
            { ts }
          )
        );
        return ok([]);
      case "thinking_level_change":
        emit(
          baseEvent(
            record,
            "system",
            definedFields({ type: "thinking_level_change", thinkingLevel: entry.thinkingLevel }),
            { ts }
          )
        );
        return ok([]);
      case "custom_message": {
        const content = piContentParts(entry.content);
        const text = joinedPartText(content);
        emitUser(
          record,
          ts,
          definedFields({
            text: text || undefined,
            image: hasImage(content) ? true : undefined,
            injected: true,
            customType: entry.customType
          })
        );
        return ok([]);
      }
      default:
        if (BOOKKEEPING.has(entry.type)) {
          if (entry.type === "session_info" && entry.name) {
            title = entry.name;
          }
          skip(record, entry.type);
        } else {
          emit(baseEvent(record, "unknown", { type: entry.type }, { ts }));
        }
        return ok([]);
    }
  }

  function step(record: SourcedRecord, ts: number): Result<readonly TranscriptEvent[], UnknownFormatGeneration> {
    const parts = buffer.beginStep();
    const headerValue = piHeaderOf(record.value);
    if (headerValue !== undefined) {
      if (headerValue.version !== PI_SESSION_VERSION) {
        return err(unknownFormatGeneration(PI_ID, record));
      }
      if (header === undefined) {
        header = headerValue;
        buffer.noteTime(ts);
        first = false;
      }
      skip(record, "session-header");
      return ok(parts);
    }
    if (first) {
      return err(unknownFormatGeneration(PI_ID, record));
    }
    const entry = piEntryOf(record.value);
    if (entry === undefined) {
      return err(unknownFormatGeneration(PI_ID, record));
    }
    buffer.noteTime(ts);
    if (options.retain && entry.id !== undefined) {
      lineById.set(entry.id, record.line);
    }
    const result = emitEntry(record, ts, entry);
    if (!result.ok) {
      return result;
    }
    return ok(parts);
  }

  function finish(): ParsedTranscript {
    const session = buffer.session(
      { id: header?.id, fallbackId: options.sessionId, title, cwd: header?.cwd },
      definedFields({ systemPrompt, tools })
    );
    return buffer.finish(session, () => {
      for (const cut of cuts) {
        shadowBefore(
          buffer.events,
          cut.event,
          (event) => cut.firstKeptLine === undefined || event.source.line >= cut.firstKeptLine
        );
      }
    });
  }

  return { events: buffer.events, skipped: buffer.skipped, step, finish };
}
