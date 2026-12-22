import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  MAIN_LANE_ID,
  type RecordTranslation,
  type RequestPayload,
  type SourcedRecord,
  type TranscriptEvent,
  type UnknownFormatGeneration,
  baseEvent,
  createTranslationBuffer,
  joinedPartText,
  lineId,
  unknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";

import { DSH_ID, DSH_SESSION_VERSION } from "../facts.js";
import {
  type DshHeaderValue,
  type DshStepStarts,
  type DshSubagentCatalogValue,
  dshCompactionOf,
  dshContentParts,
  dshEventOf,
  dshForgetStepStart,
  dshHeaderOf,
  dshMessageDataOf,
  dshRememberStepStart,
  dshRequestHeaderOf,
  dshStepBoundaryOf,
  dshStepStarts,
  dshTitleOf,
  dshUsageOf,
  dshUserMessageOf
} from "../records.js";
import {
  DSH_CAPABILITIES,
  dshCapabilities,
  dshHookInvokedPayload,
  dshHookResultPayload,
  dshInheritedSeedEndIndex,
  dshUserPayload,
  emitDshAssistant,
  mergeDshSubagentCatalog,
  shadowBySeqs
} from "./parts.js";

export { DSH_CAPABILITIES, dshCapabilities, dshInheritedSeedEndIndex };

/** Event types that are harness bookkeeping, not transcript content. */
const BOOKKEEPING = new Set([
  "turn/start",
  "turn/end",
  "request/context",
  "tool/call",
  "session/end-seed",
  "assistant/attempt",
  "agent/inbox/spliced",
  "subagent/descriptor",
  "compaction/start",
  "compaction/end",
  "permission/preset",
  "sandbox/mode",
  "approval/policy",
  "command/run",
  "command/done",
  "goal/change",
  "job/registered",
  "job/settled",
  "web/deepseek-search-llm-request",
  "session/title-llm-request"
]);

export interface DshTranslationSnapshot {
  readonly header: DshHeaderValue | undefined;
  readonly recordIndex: number;
  readonly first: boolean;
  readonly seqLines: ReadonlyMap<number, number>;
  readonly stepStarts: DshStepStarts;
  readonly catalog: ReadonlyMap<string, DshSubagentCatalogValue>;
  readonly title: string | undefined;
  readonly systemPrompt: string | undefined;
  readonly tools: readonly unknown[] | undefined;
  readonly model: string | undefined;
  readonly startedAt: number | undefined;
  readonly endedAt: number | undefined;
}

export interface DshTranslationOptions {
  readonly retain: boolean;
  readonly sessionId?: string;
  /** Lane id for emitted events; defaults to `MAIN_LANE_ID`. */
  readonly agentId?: string;
  /** Inclusive record index marking the end of a seeded session's inherited prefix (`-1` when none). */
  readonly inheritedSeedEndIndex?: number;
  /** When true, skip events within `1..inheritedSeedEndIndex` instead of retaining them. */
  readonly stripInheritedSeed?: boolean;
  /** Previously captured snapshot to continue translating from; prior events are not kept in the new buffer. */
  readonly initial?: DshTranslationSnapshot;
}

export interface DshTranslation extends RecordTranslation {
  readonly subagents: () => readonly DshSubagentCatalogValue[];
  readonly systemPrompt: () => string | undefined;
  readonly snapshot: () => DshTranslationSnapshot;
}

interface DshState {
  readonly retain: boolean;
  readonly buffer: ReturnType<typeof createTranslationBuffer>;
  readonly seqLines: Map<number, number>;
  readonly stepStarts: ReturnType<typeof dshStepStarts>;
  readonly catalog: Map<string, DshSubagentCatalogValue>;
  readonly eventId: (record: SourcedRecord, part?: number) => string;
  readonly eventFields: (
    record: SourcedRecord,
    ts: number,
    part?: number,
    requestId?: string
  ) => { id: string; ts: number; agentId?: string; requestId?: string };
  title: string | undefined;
  systemPrompt: string | undefined;
  tools: readonly unknown[] | undefined;
  model: string | undefined;
}

function emitDshCompaction(
  state: DshState,
  record: SourcedRecord,
  ts: number,
  data: unknown
): ReturnType<typeof dshCompactionOf> {
  const compaction = dshCompactionOf(data);
  const eventValue = baseEvent(
    record,
    "compaction",
    definedFields({
      preTokens: compaction?.shadowedTokenCount,
      summary: compaction?.summary
    }),
    state.eventFields(record, ts)
  );
  state.buffer.emit(eventValue);
  if (state.retain) {
    shadowBySeqs(state.buffer.events, state.seqLines, compaction?.shadowedSeqs, eventValue);
  }
  return compaction;
}

function dispatchDshEvent(
  state: DshState,
  record: SourcedRecord,
  ts: number,
  event: NonNullable<ReturnType<typeof dshEventOf>>,
  inInheritedSeed: boolean
): void {
  const { buffer, eventId, eventFields } = state;
  switch (event.type) {
    case "user/message": {
      const message = dshUserMessageOf(event.data);
      if (message === undefined) {
        buffer.skip(record, "user-message-without-body");
        break;
      }
      buffer.emit(baseEvent(record, "user", dshUserPayload(message), eventFields(record, ts)));
      break;
    }
    case "assistant/message":
      emitDshAssistant(record, ts, event.data, state.model, state.stepStarts, eventId, eventFields, buffer.emit);
      break;
    case "tool/result": {
      const message = dshMessageDataOf(event.data);
      if (message === undefined) {
        buffer.skip(record, "tool-result-without-body");
        break;
      }
      const content = joinedPartText(dshContentParts(message.content));
      buffer.emit(
        baseEvent(
          record,
          "tool_result",
          definedFields({
            callId: message.toolCallId ?? "",
            output: content || undefined,
            isError: message.isError === true ? true : undefined
          }),
          eventFields(record, ts)
        )
      );
      break;
    }
    case "system/message": {
      const message = dshMessageDataOf(event.data);
      const text = message === undefined ? "" : joinedPartText(dshContentParts(message.content));
      if (text) {
        state.systemPrompt = text;
      }
      buffer.emit(
        baseEvent(record, "system", definedFields({ type: "system", text: text || undefined }), eventFields(record, ts))
      );
      break;
    }
    case "developer/message": {
      const message = dshMessageDataOf(event.data);
      const text = message === undefined ? "" : joinedPartText(dshContentParts(message.content));
      buffer.emit(
        baseEvent(
          record,
          "system",
          definedFields({ type: "developer", text: text || undefined, injected: true }),
          eventFields(record, ts)
        )
      );
      break;
    }
    case "request/header": {
      const parsed = dshRequestHeaderOf(event.data);
      state.model = parsed?.config?.model;
      if (parsed?.tools !== undefined) {
        state.tools = parsed.tools;
      }
      buffer.emit(
        baseEvent(
          record,
          "system",
          definedFields({
            type: "prompt_snapshot",
            provider: parsed?.config?.provider,
            model: parsed?.config?.model,
            tools: parsed?.tools === undefined ? undefined : [...parsed.tools]
          }),
          eventFields(record, ts)
        )
      );
      break;
    }
    case "compaction/prune":
      emitDshCompaction(state, record, ts, event.data);
      break;
    case "compaction/summary": {
      const compaction = emitDshCompaction(state, record, ts, event.data);
      // The summarization call never goes through the agent loop, so its usage rides on the event itself; count it
      // as its own request, as the usage decoder does, so the summary's totals and the usage totals agree. A prune
      // records no model call and never carries usage, so it produces no request.
      const usage = dshUsageOf(compaction?.usage);
      if (usage !== undefined) {
        const id = eventId(record, 1);
        const request: RequestPayload = definedFields({
          granularity: "request" as const,
          model: compaction?.model,
          usage
        });
        buffer.emit(baseEvent(record, "request", request, eventFields(record, ts, 1, `request:${id}`)));
      }
      break;
    }
    case "step/start":
      if (event.time !== undefined && Number.isFinite(event.time)) {
        dshRememberStepStart(state.stepStarts, dshStepBoundaryOf(event.data), event.time);
      }
      buffer.skip(record, event.type);
      break;
    case "step/end":
      dshForgetStepStart(state.stepStarts, dshStepBoundaryOf(event.data));
      buffer.skip(record, event.type);
      break;
    case "subagent/catalog":
      if (!inInheritedSeed) {
        mergeDshSubagentCatalog(state.catalog, event.data);
      }
      buffer.skip(record, event.type);
      break;
    case "hook/invoked":
      buffer.emit(baseEvent(record, "hook", dshHookInvokedPayload(event.data), eventFields(record, ts)));
      break;
    case "hook/result":
      buffer.emit(baseEvent(record, "hook", dshHookResultPayload(event.data), eventFields(record, ts)));
      break;
    case "session/title":
      state.title = dshTitleOf(event.data);
      buffer.skip(record, "session-title");
      break;
    default:
      if (BOOKKEEPING.has(event.type)) {
        buffer.skip(record, event.type);
      } else {
        // A type outside the bookkeeping set is content the harness recorded that this reader does not
        // understand: like pi, codex and claude-code, it becomes an `unknown` event instead of vanishing, so a
        // future harness event type stays visible in transcripts.
        buffer.emit(baseEvent(record, "unknown", { type: event.type }, eventFields(record, ts)));
      }
      break;
  }
}

/** One harness session log into transcript events. */
export function createDshTranslation(options: DshTranslationOptions): DshTranslation {
  const initial = options.initial;
  const agentId = options.agentId ?? MAIN_LANE_ID;
  const isChildLane = agentId !== MAIN_LANE_ID;
  const seedEndIndex = options.inheritedSeedEndIndex ?? -1;
  const buffer = createTranslationBuffer(options.retain);
  const seqLines = initial === undefined ? new Map<number, number>() : new Map(initial.seqLines);
  let header: DshHeaderValue | undefined = initial?.header;
  let recordIndex = initial?.recordIndex ?? 0;
  let first = initial?.first ?? true;
  let startedAt = initial?.startedAt;
  let endedAt = initial?.endedAt;

  function noteTime(ts: number): void {
    buffer.noteTime(ts);
    startedAt = startedAt === undefined ? ts : Math.min(startedAt, ts);
    endedAt = endedAt === undefined ? ts : Math.max(endedAt, ts);
  }

  function eventId(record: SourcedRecord, part = 0): string {
    const base = lineId(record, part);
    return isChildLane ? `${agentId}:${base}` : base;
  }

  function eventFields(
    record: SourcedRecord,
    ts: number,
    part = 0,
    requestId?: string
  ): { id: string; ts: number; agentId?: string; requestId?: string } {
    return definedFields({
      id: eventId(record, part),
      ts,
      agentId: isChildLane ? agentId : undefined,
      requestId
    });
  }

  const state: DshState = {
    retain: options.retain,
    buffer,
    seqLines,
    stepStarts:
      initial === undefined
        ? dshStepStarts()
        : { keyed: { ...initial.stepStarts.keyed }, unkeyed: initial.stepStarts.unkeyed },
    catalog: initial === undefined ? new Map<string, DshSubagentCatalogValue>() : new Map(initial.catalog),
    eventId,
    eventFields,
    title: initial?.title,
    systemPrompt: initial?.systemPrompt,
    tools: initial?.tools,
    model: initial?.model
  };

  function step(record: SourcedRecord, ts: number): Result<readonly TranscriptEvent[], UnknownFormatGeneration> {
    const currentIndex = recordIndex;
    recordIndex += 1;
    const parts = buffer.beginStep();
    const event = dshEventOf(record.value);
    if (event === undefined) {
      return err(unknownFormatGeneration(DSH_ID, record));
    }
    const headerValue = dshHeaderOf(record.value);
    if (headerValue !== undefined) {
      if (headerValue.version !== DSH_SESSION_VERSION) {
        return err(unknownFormatGeneration(DSH_ID, record));
      }
      if (header === undefined) {
        header = headerValue;
        noteTime(headerValue.createdAt ?? ts);
        first = false;
      }
      buffer.skip(record, "session-header");
      return ok(parts);
    }
    if (first) {
      return err(unknownFormatGeneration(DSH_ID, record));
    }
    const inInheritedSeed = seedEndIndex >= 1 && currentIndex >= 1 && currentIndex <= seedEndIndex;
    if (options.stripInheritedSeed === true && inInheritedSeed) {
      if (event.type === "request/header") {
        const parsed = dshRequestHeaderOf(event.data);
        if (parsed?.config?.model !== undefined) {
          state.model = parsed.config.model;
        }
      }
      buffer.skip(record, "inherited-seed");
      return ok(parts);
    }
    if (event.seq !== undefined) {
      seqLines.set(event.seq, record.line);
    }
    noteTime(event.time ?? ts);
    dispatchDshEvent(state, record, ts, event, inInheritedSeed);
    return ok(parts);
  }

  return {
    events: buffer.events,
    skipped: buffer.skipped,
    subagents: () => [...state.catalog.values()],
    systemPrompt: () => state.systemPrompt,
    snapshot: () => ({
      header,
      recordIndex,
      first,
      seqLines: new Map(seqLines),
      stepStarts: { keyed: { ...state.stepStarts.keyed }, unkeyed: state.stepStarts.unkeyed },
      catalog: new Map(state.catalog),
      title: state.title,
      systemPrompt: state.systemPrompt,
      tools: state.tools,
      model: state.model,
      startedAt,
      endedAt
    }),
    step,
    finish: () =>
      buffer.finish(
        buffer.session(
          { id: header?.id, fallbackId: options.sessionId, title: state.title, cwd: header?.cwd },
          definedFields({ systemPrompt: state.systemPrompt, tools: state.tools })
        )
      )
  };
}
