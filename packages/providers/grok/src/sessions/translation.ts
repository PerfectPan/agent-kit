import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  acpChunkText,
  acpMessageKind,
  acpToolCallPayload,
  acpToolResultPayload,
  type AcpToolState,
  baseEvent,
  isAcpToolDone,
  isAcpToolError,
  type Lane,
  lineId,
  MAIN_LANE_ID,
  mergeAcpToolStatus,
  mergeAcpToolUpdate,
  type MessagePayload,
  type SourcedRecord,
  type TranscriptEvent,
  type TranscriptEventBody,
  type TranscriptEventOf
} from "@rivus/agent-kit-sessions/spi";

import { type GrokUpdateValue, followGrokTurn, type GrokTurn, knownGrokUpdate } from "../records.js";
import { type GrokSessionCalls } from "./calls.js";
import { isInjectedChunk } from "./chunks.js";
import {
  applyGrokSubagents,
  callPayloads,
  hookExitCode,
  hookRuns,
  placeRetainedTurnRequests,
  requestPayload,
  turnCalls
} from "./translation-helpers.js";

export { applyGrokSubagents };

/** Record types that only the Grok CLI reads. Each becomes a skipped record with its type as the reason. */
const BOOKKEEPING = new Set([
  "background_tasks",
  "task_backgrounded",
  "task_completed",
  "session_recap",
  "retry_state",
  "plan",
  "image_compressed"
]);

/** Status updates of the Grok CLI, kept as `system` events with their `type`. */
const STATUS = new Set(["goal_updated", "memory_dream_queued", "memory_dream_started", "memory_dream_completed"]);

/**
 * One event a record emitted, with its event id: present with retain, where the parts are the emitted
 * `TranscriptEvent`s themselves, and absent in the bounded pass, which reads no ids.
 */
type GrokPart = TranscriptEventBody & { id?: string };

/** Why a record became no event, as the translation's skipped records report it. */
interface GrokSkip {
  reason: string;
  record: SourcedRecord;
}

/** What one stepped record becomes. */
interface GrokStep {
  /** `false` when the record is of a format generation this adapter does not know. */
  ok: boolean;
  /** The events this record emitted, in order. */
  parts: readonly GrokPart[];
}

/** One call's events, for the rewrites later rows apply to them. */
interface ToolEvents {
  call?: TranscriptEventOf<"tool_call">;
  result?: TranscriptEventOf<"tool_result">;
}

/**
 * The Grok record dispatch the translation and the summarize pass share: the chunk kinds and their text, the
 * injected-chunk rule, `continued` prompts by prompt index, the tool merges and their done rows, `followGrokTurn`'s
 * turn aggregates, `turn_completed` requests and `elapsed_ms` durations, `auto_compact_*`, and the subagent ids.
 * The consumers differ only in what they keep:
 *
 * - `retain` keeps the event sequence with ids and the skipped records, so the translation can run its passes
 *   over it. This holds the events anyway.
 * - Without `retain` the step returns light parts and keeps only the running state the summary reads: the lanes,
 *   the turn strings, and one status per tool call. The mirror in `statuses` holds no `rawInput`/`rawOutput` bytes
 *   and grows with tool calls, never with them.
 */
export interface GrokTranslation {
  /** The events emitted so far, requests placed; empty forever without `retain`. */
  readonly events: readonly TranscriptEvent[];
  /** The records that became no event; empty forever without `retain`. */
  readonly skipped: readonly GrokSkip[];
  /** The lanes: the main lane first, one per subagent the log named. */
  readonly agents: readonly Lane[];
  /** The final failure of each call that reached a done status, keyed by call id; the summary's `failedTools`. */
  readonly toolResults: ReadonlyMap<string, boolean>;
  /**
   * Steps one record. `ts` is the record's inherited time, which the retain mode stamps its events with; the
   * bounded pass reads no times and omits it.
   */
  step(record: SourcedRecord, ts?: number): GrokStep;
}

/** The translation the retain path steps: every record carries the time `inheritTimes` gave it. */
export interface RetainGrokTranslation extends GrokTranslation {
  /** Steps one record, stamping its events with the record's inherited time. */
  step(record: SourcedRecord, ts: number): GrokStep;
}

/** The translation the bounded pass steps: it reads no times, so its steps take none. */
export interface BoundedGrokTranslation extends GrokTranslation {
  /** Steps one record; the bounded pass emits no timed events. */
  step(record: SourcedRecord): GrokStep;
}

export interface GrokTranslationOptions {
  readonly retain: boolean;
  /**
   * The per-turn model calls joined from `events.jsonl` and `chat_history.jsonl`. A turn the join names more
   * than one call for emits one request per call, the last carrying the turn's aggregate usage; without the join,
   * or for a single-call turn, the translation keeps its turn-level request. Both modes read the same join, so the
   * bounded pass counts the requests the retained one places.
   */
  readonly calls?: GrokSessionCalls;
}

function handleRetainedToolUpdate(
  kind: "tool_call" | "tool_call_update",
  state: AcpToolState,
  done: boolean,
  record: SourcedRecord,
  ts: number | undefined,
  toolEvents: Map<string, ToolEvents>,
  pushEvent: <E extends TranscriptEvent>(event: E) => E,
  noteSkip: (reason: string) => void
): void {
  const seen = toolEvents.get(state.callId) ?? {};
  toolEvents.set(state.callId, seen);
  // The payload is replaced whole, not merged field by field: a later update can take `title` away
  // again, and an Object.assign would leave the earlier title on the event.
  if (kind === "tool_call") {
    if (seen.call) {
      seen.call.payload = acpToolCallPayload(state);
      noteSkip("tool-progress");
      return;
    }
    seen.call = pushEvent(baseEvent(record, "tool_call", acpToolCallPayload(state), { id: lineId(record), ts }));
    return;
  }
  if (seen.call) {
    seen.call.payload = acpToolCallPayload(state);
  }
  if (!done) {
    noteSkip("tool-progress");
    return;
  }
  // A result with no earlier call stays an orphan. Inventing the call would hide that.
  if (!seen.result) {
    seen.result = pushEvent(baseEvent(record, "tool_result", acpToolResultPayload(state), { id: lineId(record), ts }));
    return;
  }
  Object.assign(seen.result.payload, acpToolResultPayload(state));
  noteSkip("tool-progress");
}

function rememberGrokAgent(agents: Lane[], retain: boolean, id: string, title?: string, spawnEventId?: string): void {
  const existing = agents.find((agent) => agent.id === id);
  if (!retain) {
    // The summary counts lanes; their titles and spawn links name nothing it reads.
    if (!existing) {
      agents.push({ id, parentId: MAIN_LANE_ID });
    }
    return;
  }
  if (!existing) {
    const lane: Lane = { id, parentId: MAIN_LANE_ID };
    if (title) {
      lane.title = title;
    }
    if (spawnEventId) {
      lane.spawnEventId = spawnEventId;
    }
    agents.push(lane);
    return;
  }
  if (!existing.title && title) {
    existing.title = title;
  }
  if (!existing.spawnEventId && spawnEventId) {
    existing.spawnEventId = spawnEventId;
  }
}

function handleGrokMessageChunk(
  messageKind: NonNullable<ReturnType<typeof acpMessageKind>>,
  update: GrokUpdateValue,
  prompt: string | undefined,
  lastUserPrompt: string | undefined,
  emit: (body: TranscriptEventBody) => GrokPart
): string | undefined {
  const text = acpChunkText(update.content);
  if (messageKind !== "user") {
    emit({ kind: messageKind, payload: text ? { text } : {} });
    return lastUserPrompt;
  }
  const flags: Pick<MessagePayload, "injected" | "continued"> = {};
  if (isInjectedChunk(update._meta, text)) {
    flags.injected = true;
  }
  // A later chunk of a prompt that already started a turn does not start another.
  if (!flags.injected && prompt !== undefined && prompt === lastUserPrompt) {
    flags.continued = true;
  }
  emit({ kind: "user", payload: { ...flags, ...(text ? { text } : {}) } });
  return flags.injected ? lastUserPrompt : prompt;
}

function handleGrokTurnCompleted(
  update: GrokUpdateValue,
  turn: GrokTurn,
  callTurns: Set<string>,
  options: GrokTranslationOptions,
  prompt: string | undefined,
  events: TranscriptEvent[],
  usedIds: Set<string>,
  segment: number,
  record: SourcedRecord,
  ts: number | undefined,
  parts: GrokPart[],
  emit: (body: TranscriptEventBody) => GrokPart
): number {
  const key = prompt ?? update.prompt_id ?? lineId(record);
  const payload = requestPayload(update, turn.model);
  delete turn.model;
  const durationMs = update.elapsed_ms;
  // A turn's calls are placed once: a repeated `turn_completed` for the same prompt has no calls of its own
  // left to show, so it keeps the turn-level request, in both modes alike.
  const calls = prompt === undefined || callTurns.has(prompt) ? [] : turnCalls(options.calls, prompt);
  const payloads = calls.length > 1 ? callPayloads(calls, payload) : [payload];
  if (prompt !== undefined && calls.length > 1) {
    callTurns.add(prompt);
  }
  if (options.retain) {
    placeRetainedTurnRequests(events, usedIds, segment, record, ts, key, calls, payloads);
  } else {
    // Requests are placed in processing order, so the streaming pass sees the context shape for free: the
    // call requests in call order, the last carrying the aggregate, as the retained placement orders them.
    for (const each of payloads) {
      parts.push({ kind: "request", payload: each });
    }
  }
  if (durationMs !== undefined) {
    emit({ kind: "system", payload: { type: "turn_duration", durationMs } });
  }
  // The window closes past the duration marker, so a later turn's request never reaches back before it.
  return events.length;
}

function handleGrokOtherUpdate(
  kind: string,
  update: GrokUpdateValue,
  agents: Lane[],
  retain: boolean,
  emit: (body: TranscriptEventBody) => GrokPart,
  noteSkip: (reason: string) => void
): void {
  if (kind === "hook_execution") {
    emit({
      kind: "hook",
      payload: definedFields({
        type: "hook_execution",
        event: update.event_name || undefined,
        name: update.tool_name || undefined,
        exitCode: hookExitCode(update.runs),
        runs: hookRuns(update.runs)
      })
    });
    return;
  }
  if (kind === "auto_compact_started") {
    // A start has not replaced earlier context. Only `auto_compact_completed` does.
    noteSkip("compact-started");
    return;
  }
  if (kind === "auto_compact_completed") {
    emit({
      kind: "compaction",
      payload: definedFields({
        trigger: "auto" as const,
        preTokens: update.tokens_before ?? update.tokens_used,
        postTokens: update.tokens_after
      })
    });
    return;
  }
  if (kind === "compaction_checkpoint") {
    noteSkip("compaction-checkpoint");
    return;
  }
  if (kind === "subagent_spawned" || kind === "subagent_finished") {
    const agentId = update.subagent_id ?? update.child_session_id;
    const part = emit({
      kind: "system",
      payload: definedFields({
        type: kind,
        agentId: agentId || undefined,
        status: update.status || undefined,
        durationMs: update.duration_ms
      })
    });
    // The log records the launch as `subagent_spawned`, not as a tool call.
    if (agentId) {
      rememberGrokAgent(agents, retain, agentId, update.description, kind === "subagent_spawned" ? part.id : undefined);
    }
    return;
  }
  if (STATUS.has(kind)) {
    emit({
      kind: "system",
      payload: definedFields({ type: kind, status: update.status || undefined, phase: update.phase || undefined })
    });
    return;
  }
  if (BOOKKEEPING.has(kind)) {
    noteSkip(kind);
    return;
  }
  emit({ kind: "unknown", payload: { type: kind } });
}

export function createGrokTranslation(
  options: GrokTranslationOptions & { readonly retain: true }
): RetainGrokTranslation;
export function createGrokTranslation(
  options: GrokTranslationOptions & { readonly retain: false }
): BoundedGrokTranslation;
export function createGrokTranslation(options: GrokTranslationOptions): GrokTranslation;
export function createGrokTranslation(options: GrokTranslationOptions): GrokTranslation {
  const retain = options.retain;
  const events: TranscriptEvent[] = [];
  const skips: GrokSkip[] = [];
  const agents: Lane[] = [{ id: MAIN_LANE_ID }];
  const tools = new Map<string, AcpToolState>();
  /** The slim mirror of `tools`: a call id and its status, with no args or output text. */
  const statuses = new Map<string, AcpToolState>();
  const toolEvents = new Map<string, ToolEvents>();
  const toolResults = new Map<string, boolean>();
  /** The ids the retained events hold, so a request id one already holds moves to the next free serial. */
  const usedIds = new Set<string>();
  const turn: GrokTurn = {};
  let lastUserPrompt: string | undefined;
  let segment = 0;
  /** The prompts whose calls got their own requests, so a repeated `turn_completed` places them only once. */
  const callTurns = new Set<string>();

  return {
    events: retain ? events : [],
    skipped: retain ? skips : [],
    agents,
    toolResults,
    step(record, ts) {
      const parts: GrokPart[] = [];
      const update = knownGrokUpdate(record.value);
      if (!update) {
        return { ok: false, parts: [] };
      }
      const kind = update.sessionUpdate ?? "update";
      const noteSkip = (reason: string): void => {
        if (retain) {
          skips.push({ reason, record });
        }
      };
      /** The retain emit: the `TranscriptEvent` itself, pushed to the sequence and to this record's parts. */
      const pushEvent = <E extends TranscriptEvent>(event: E): E => {
        events.push(event);
        parts.push(event);
        usedIds.add(event.id);
        return event;
      };
      /** The mode's emit: the event with retain, a light part without. */
      const emit = (body: TranscriptEventBody): GrokPart => {
        if (!retain) {
          parts.push(body);
          return body;
        }
        return pushEvent(baseEvent(record, body.kind, body.payload, { id: lineId(record), ts }));
      };

      followGrokTurn(turn, update);
      const prompt = turn.prompt;

      const messageKind = acpMessageKind(kind);
      if (messageKind !== undefined) {
        lastUserPrompt = handleGrokMessageChunk(messageKind, update, prompt, lastUserPrompt, emit);
        return { ok: true, parts };
      }

      if (kind === "tool_call" || kind === "tool_call_update") {
        // One merge rule, two states: the translation's ACP state carries args and output bytes, the pass's slim
        // mirror the status alone. The done predicates read the status off either.
        const state = retain ? mergeAcpToolUpdate(tools, update).state : mergeAcpToolStatus(statuses, update);
        // A result exists from the first done row on, and every later done row rewrites it; its final `isError`
        // is the rule at the last done row, which is the number the summary counts.
        const done = kind === "tool_call_update" && isAcpToolDone(state);
        if (done) {
          toolResults.set(state.callId, isAcpToolError(state));
        }
        if (retain) {
          handleRetainedToolUpdate(kind, state, done, record, ts, toolEvents, pushEvent, noteSkip);
        }
        return { ok: true, parts };
      }

      if (kind === "turn_completed") {
        segment = handleGrokTurnCompleted(
          update,
          turn,
          callTurns,
          options,
          prompt,
          events,
          usedIds,
          segment,
          record,
          ts,
          parts,
          emit
        );
        return { ok: true, parts };
      }

      handleGrokOtherUpdate(kind, update, agents, retain, emit, noteSkip);
      return { ok: true, parts };
    }
  };
}
