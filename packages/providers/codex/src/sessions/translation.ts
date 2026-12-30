import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  MAIN_LANE_ID,
  type Lane,
  type SourcedRecord,
  type TranscriptEventBody,
  type TranscriptEventKind,
  OUTPUT_KINDS,
  placeRequest,
  type Usage
} from "@rivus/agent-kit-sessions/spi";
import {
  codexPayload,
  codexTokenCounts,
  type CodexHistoryItemValue,
  type CodexPayloadValue,
  type CodexRecordValue,
  codexRecord,
  knownCodexRecord
} from "../records/record.js";
import { codexPricingMultiplier, codexRecordUsage, type CodexUsageTracker } from "../records/usage.js";
import { type CodexTurnState, lineKey, stepCodexEventMsg } from "./event-msg.js";
import { emitResponseItem } from "./response-items.js";

/** Item types that older rollouts write bare, without the `response_item` envelope. */
const BARE_ITEMS = new Set([
  "message",
  "reasoning",
  "function_call",
  "function_call_output",
  "custom_tool_call",
  "custom_tool_call_output",
  "compaction",
  "agent_message",
  "web_search_call"
]);

/** Envelopes that only the CLI reads, with the reason each is skipped for. */
const BOOKKEEPING = new Map([
  ["world_state", "world-state"],
  ["inter_agent_communication_metadata", "inter-agent"]
]);

/**
 * One event the Codex translation emits, with what the post-passes and the summarize pass read beside it: the item
 * ids (`payload.id` and `call_id`, or the subagent item's), the call id, output and text the item carried, and the
 * `replacement_history` of a compacted record. `id` is the event id the translation gives it, `ts` the record's time
 * or, for a placed request, the output's, and `requestId` the window tag `placeRequest` writes.
 */
export type CodexPart<K extends TranscriptEventKind = TranscriptEventKind> = TranscriptEventBody<K> & CodexPartFields;

/** What a `CodexPart` carries beside its kind and payload. */
interface CodexPartFields {
  id: string;
  ts: number;
  requestId?: string;
  agentId?: string;
  record: SourcedRecord;
  itemIds: readonly string[];
  callId?: string;
  output?: unknown;
  text?: string;
  history?: (CodexHistoryItemValue | undefined)[];
}

/** Where a record sits in its replay, as the batch rule (`scanForkReplay`) and the streaming passes see it. */
interface CodexReplayView {
  /** Whether the record is a copy of the rollout's parent: `index < end` in the batch rule. */
  readonly replayed: boolean;
  /** Whether this record is the first one after the replay, which resets the request window. */
  readonly justEnded: boolean;
}

/** What one stepped record becomes, beside the parsed values the translation's own extraction reads. */
export interface CodexStep {
  /** `false` when the record is of a format generation this adapter does not know. */
  ok: boolean;
  /** `true` when `rejectRetroactive` is set and a request would touch events emitted before this translation started. */
  retroactive?: boolean;
  rec: CodexRecordValue | undefined;
  payload: CodexPayloadValue;
  envelope: string | undefined;
  /** The events this record emitted, in order. */
  parts: readonly CodexPart[];
  /** The title text a user item carried, when the record went through the item branch. */
  titleCandidate?: string;
}

/** Snapshot of `CodexTranslation`'s mutable state between incremental appends. */
export interface CodexTranslationState {
  readonly usedIds: ReadonlySet<string>;
  readonly responses: ReadonlySet<string>;
  readonly agents: readonly Lane[];
  readonly agentByPath: ReadonlyMap<string, string>;
  readonly tracker: CodexUsageTracker;
  readonly model: string | undefined;
  readonly segment: number;
  readonly turnStart: number;
  readonly serviceTier: string | undefined;
  readonly eventCount: number;
  readonly lastOutputIndex: number;
}

/** Why a record became no event, as the translation's skipped records report it. */
interface CodexSkip {
  reason: string;
  record: SourcedRecord;
}

/**
 * The Codex record dispatch the translation and the summarize pass share: envelope resolution, the bare-item
 * fallback, `codexRecordUsage` and its duplicate response ids, the fork replay skips, request placement and its
 * windows (`segment`, `turnStart`), `turn_aborted`'s interrupted request, the subagent lanes, and the item events
 * from `emitResponseItem`. The consumers differ only in what they keep:
 *
 * - `retain` keeps the event sequence — ids, placements, window tags, skips, `agent_path` links — so the
 *   translation can run its passes over it. This holds one entry per event: the translation does that anyway.
 * - Without `retain` the step returns each record's parts and keeps only counters and the running numbers, so a
 *   summarize pass holds nothing that grows with events; ids lose their duplicate protection and window tags and
 *   skips are not reported, which no summary number reads.
 */
export interface CodexTranslation {
  /** The events emitted so far, in order; empty forever without `retain`. */
  readonly parts: readonly CodexPart[];
  /** The records that became no event; empty forever without `retain`. */
  readonly skipped: readonly CodexSkip[];
  /** The lanes: the main lane first, one per distinct subagent thread. */
  readonly agents: readonly Lane[];
  readonly agentByPath: ReadonlyMap<string, string>;
  step(record: SourcedRecord, ts: number, replay: CodexReplayView): CodexStep;
  /** Returns a cloned snapshot of this translation's mutable state for incremental resume. */
  snapshot(): CodexTranslationState;
}

// Event ids stay unique because every id is taken only while `usedIds` does not hold it, and the check runs
// only where ids are retained. A taken id moves to the next free serial of the record's line key — not of the
// item's own id. The pattern guarantees nothing by itself: an item may carry any id, `request:<key>` or
// `L<n>:<serial>` included, so the check at emission is what keeps ids apart.
function nextFreeCodexId(usedIds: ReadonlySet<string>, base: string, serial = 0): string {
  let candidate = serial === 0 ? base : `${base}:${serial}`;
  while (usedIds.has(candidate)) {
    serial += 1;
    candidate = `${base}:${serial}`;
  }
  return candidate;
}

function resolveCodexPayload(
  record: SourcedRecord,
  rec: CodexRecordValue,
  envelope: string
): { readonly bare: boolean; readonly payload: CodexPayloadValue; readonly itemIds: readonly string[] } {
  const bare = (rec.payload === undefined || rec.payload === null) && BARE_ITEMS.has(envelope);
  // Reads see the payload record, or nothing when the payload is not a record. The item the ids come from is the
  // record itself then: an envelope without a payload still carries its own `id` and `call_id`.
  const parsedPayload = codexPayload(rec.payload);
  const recordItem = bare || parsedPayload === undefined ? codexPayload(record.value) : undefined;
  const payload = (bare ? (recordItem ?? {}) : (parsedPayload ?? {})) as CodexPayloadValue;
  const item = recordItem ?? parsedPayload!;
  const itemIds = [item.id, item.call_id].filter((id): id is string => id !== undefined && id !== "");
  return { bare, payload, itemIds };
}

export interface CreateCodexTranslationOptions {
  readonly retain: boolean;
  /** Resumes from a previously captured state; `parts` and `skipped` then contain only newly stepped items. */
  readonly initial?: CodexTranslationState;
  /** When true, a request whose placement window starts before `initial.eventCount` aborts the step as `retroactive`. */
  readonly rejectRetroactive?: boolean;
}

interface CodexMutableState {
  readonly usedIds: Set<string>;
  readonly responses: Set<string>;
  readonly agents: Lane[];
  readonly agentByPath: Map<string, string>;
  readonly tracker: CodexUsageTracker;
  readonly turn: CodexTurnState;
  model: string | undefined;
  eventCount: number;
  lastOutputIndex: number;
}

function initCodexState(initial: CodexTranslationState | undefined): CodexMutableState {
  return {
    usedIds: initial ? new Set(initial.usedIds) : new Set<string>(),
    responses: initial ? new Set(initial.responses) : new Set<string>(),
    agents: initial ? initial.agents.map((lane) => ({ ...lane })) : [{ id: MAIN_LANE_ID }],
    agentByPath: initial ? new Map(initial.agentByPath) : new Map<string, string>(),
    tracker: initial ? { ...initial.tracker } : { usageRecords: false },
    turn: { segment: initial?.segment ?? 0, turnStart: initial?.turnStart ?? 0, serviceTier: initial?.serviceTier },
    model: initial?.model,
    eventCount: initial?.eventCount ?? 0,
    lastOutputIndex: initial?.lastOutputIndex ?? -1
  };
}

function snapshotCodexState(state: CodexMutableState): CodexTranslationState {
  return {
    usedIds: new Set(state.usedIds),
    responses: new Set(state.responses),
    agents: state.agents.map((lane) => ({ ...lane })),
    agentByPath: new Map(state.agentByPath),
    tracker: { ...state.tracker },
    model: state.model,
    segment: state.turn.segment,
    turnStart: state.turn.turnStart,
    serviceTier: state.turn.serviceTier,
    eventCount: state.eventCount,
    lastOutputIndex: state.lastOutputIndex
  };
}

interface CodexRecordContext {
  readonly retain: boolean;
  readonly rejectRetroactive: boolean;
  readonly baseEventCount: number;
  readonly parts: CodexPart[];
  readonly skips: CodexSkip[];
  readonly state: CodexMutableState;
}

function isCompactionRecord(envelope: string, bare: boolean, payload: CodexPayloadValue): boolean {
  return (
    envelope === "compacted" ||
    (bare && envelope === "compaction") ||
    (envelope === "response_item" && payload.type === "compaction")
  );
}

function stepResult(
  retroactive: boolean,
  rec: CodexRecordValue,
  payload: CodexPayloadValue,
  envelope: string,
  parts: readonly CodexPart[]
): CodexStep {
  return retroactive
    ? { ok: true, retroactive: true, rec, payload, envelope, parts: [] }
    : { ok: true, rec, payload, envelope, parts };
}

function emitCompactionPart(
  bare: boolean,
  payload: CodexPayloadValue,
  emit: (body: TranscriptEventBody, id?: string) => CodexPart
): void {
  const preTokens = codexTokenCounts(payload.latest_token_usage_record?.usage)?.input_tokens;
  const summary = payload.message !== undefined && payload.message.trim().length > 0 ? payload.message : undefined;
  const part = emit({ kind: "compaction", payload: definedFields({ preTokens, summary }) });
  if (!bare) {
    part.history = payload.replacement_history;
  }
}

function stepResponseItem(
  envelope: string,
  bare: boolean,
  rec: CodexRecordValue,
  payload: CodexPayloadValue,
  recordParts: readonly CodexPart[],
  emit: (body: TranscriptEventBody, id?: string) => CodexPart
): CodexStep {
  const { text, callId, output } = emitResponseItem(
    bare ? envelope : (payload.type ?? "response_item"),
    payload,
    (body) => emit(body)
  );
  const last = recordParts[recordParts.length - 1]!;
  if (text !== undefined) {
    last.text = text;
  }
  if (callId !== undefined) {
    last.callId = callId;
  }
  if (output !== undefined) {
    last.output = output;
  }
  const outcome: CodexStep = { ok: true, rec, payload, envelope, parts: recordParts };
  if (last.kind === "user" && last.payload.injected !== true && typeof last.payload.text === "string") {
    outcome.titleCandidate = last.payload.text;
  }
  return outcome;
}

function stepCodexRecord(
  ctx: CodexRecordContext,
  record: SourcedRecord,
  ts: number,
  replay: CodexReplayView
): CodexStep {
  const { retain, rejectRetroactive, baseEventCount, parts, skips, state } = ctx;
  const noteSkip = (reason: string): void => {
    if (retain) {
      skips.push({ reason, record });
    }
  };
  const rec = codexRecord(record.value);
  if (!knownCodexRecord(rec)) {
    return { ok: false, rec: undefined, payload: {} as CodexPayloadValue, envelope: undefined, parts: [] };
  }
  if (replay.justEnded) {
    // The first request after a replay covers only the rollout's own records.
    state.turn.segment = state.eventCount;
  }
  const envelope = rec.type;
  if (envelope === undefined) {
    noteSkip(rec.record_type !== undefined ? `record-${rec.record_type}` : "legacy-header");
    return { ok: true, rec, payload: {} as CodexPayloadValue, envelope: undefined, parts: [] };
  }
  const { bare, payload, itemIds } = resolveCodexPayload(record, rec, envelope);
  const recordParts: CodexPart[] = [];
  const stepFlags = { retroactive: false };

  const emit = (body: TranscriptEventBody, id?: string): CodexPart => {
    let eventId = id ?? payload.id ?? lineKey(record);
    if (retain) {
      if (state.usedIds.has(eventId)) {
        eventId = nextFreeCodexId(state.usedIds, lineKey(record));
      }
      state.usedIds.add(eventId);
    }
    const part: CodexPart = { ...body, id: eventId, ts, record, itemIds };
    if (OUTPUT_KINDS.has(body.kind)) {
      state.lastOutputIndex = state.eventCount;
    }
    state.eventCount += 1;
    if (retain) {
      parts.push(part);
    }
    recordParts.push(part);
    return part;
  };

  const request = (usage: Usage | undefined, responseId?: string, finishReason?: string): boolean => {
    if (rejectRetroactive && state.turn.segment < baseEventCount) {
      stepFlags.retroactive = true;
      return false;
    }
    const key = responseId ?? lineKey(record);
    const body = definedFields({
      model: state.model || undefined,
      responseId: responseId || undefined,
      usage,
      finishReason: finishReason || undefined,
      pricingMultiplier: codexPricingMultiplier(state.turn.serviceTier)
    });
    // The request keeps `request:<key>` when free, else the first free serial of it; `requestId` keeps the key.
    let id = `request:${key}`;
    if (retain) {
      id = nextFreeCodexId(state.usedIds, id);
      state.usedIds.add(id);
    }
    const part: CodexPart<"request"> = { kind: "request", payload: body, id, ts, requestId: key, record, itemIds };
    recordParts.push(part);
    state.eventCount += 1;
    state.turn.segment = retain
      ? baseEventCount + placeRequest(parts, state.turn.segment - baseEventCount, part)
      : state.eventCount;
    return true;
  };

  if (envelope === "session_meta") {
    // A forked or resumed rollout repeats earlier sessions' `session_meta`; the first one is this file's.
    noteSkip("session-meta");
    return stepResult(false, rec, payload, envelope, recordParts);
  }
  if (envelope === "turn_context") {
    state.model = payload.model ?? state.model;
    noteSkip("turn-context");
    return stepResult(false, rec, payload, envelope, recordParts);
  }
  const bookkeeping = BOOKKEEPING.get(envelope);
  if (bookkeeping) {
    noteSkip(bookkeeping);
    return stepResult(false, rec, payload, envelope, recordParts);
  }
  const found = codexRecordUsage(state.tracker, envelope, payload, replay.replayed, (responseId) => {
    if (state.responses.has(responseId)) {
      return true;
    }
    state.responses.add(responseId);
    return false;
  });
  if (found) {
    if ("skip" in found) {
      noteSkip(found.skip);
    } else {
      request(found.usage, found.responseId);
    }
    return stepResult(stepFlags.retroactive, rec, payload, envelope, recordParts);
  }
  if (isCompactionRecord(envelope, bare, payload)) {
    emitCompactionPart(bare, payload, emit);
    return stepResult(false, rec, payload, envelope, recordParts);
  }
  if (envelope === "event_msg") {
    stepCodexEventMsg({
      retain,
      baseEventCount,
      parts,
      agents: state.agents,
      agentByPath: state.agentByPath,
      record,
      payload,
      replayed: replay.replayed,
      eventCount: state.eventCount,
      lastOutputIndex: state.lastOutputIndex,
      state: state.turn,
      emit,
      request,
      noteSkip
    });
    return stepResult(stepFlags.retroactive, rec, payload, envelope, recordParts);
  }
  if (envelope !== "response_item" && !bare) {
    emit({ kind: "unknown", payload: { type: envelope } }, lineKey(record));
    return stepResult(false, rec, payload, envelope, recordParts);
  }
  return stepResponseItem(envelope, bare, rec, payload, recordParts, emit);
}

export function createCodexTranslation(options: CreateCodexTranslationOptions): CodexTranslation {
  const ctx: CodexRecordContext = {
    retain: options.retain,
    rejectRetroactive: options.rejectRetroactive === true,
    baseEventCount: options.initial?.eventCount ?? 0,
    parts: [],
    skips: [],
    state: initCodexState(options.initial)
  };
  return {
    parts: ctx.retain ? ctx.parts : [],
    skipped: ctx.retain ? ctx.skips : [],
    agents: ctx.state.agents,
    agentByPath: ctx.state.agentByPath,
    snapshot: () => snapshotCodexState(ctx.state),
    step: (record, ts, replay) => stepCodexRecord(ctx, record, ts, replay)
  };
}
