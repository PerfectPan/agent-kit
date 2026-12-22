import { definedFields, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  baseEvent,
  type Capability,
  type Lane,
  lineId,
  type SkippedRecord,
  skipRecord,
  type StampedRecord,
  type TranscriptEvent,
  type TranscriptEventOf,
  type TranscriptSession,
  type UnknownFormatGeneration,
  type Usage
} from "@rivus/agent-kit-sessions/spi";
import type { ClaudeCodeRecordValue } from "../records/record.js";
import { claudeCodeRequestUsage, claudeCodeUsageOf } from "../records/usage.js";
import { claudeCodeLaneOf } from "./classify.js";
import {
  type ClaudeCodeSessionMeta,
  type ClaudeCodeTranslateOptions,
  eventId,
  type InitialTranslationOutput,
  mergeRequest,
  nextFreeIdWith,
  parseAndClassifyClaudeCodeRecord,
  rememberClaudeCodeTitle,
  resolveParents,
  runInitialTranslation,
  shadowRemoved,
  updateClaudeCodeSessionMeta
} from "./events.js";
import {
  buildAgentsFromState,
  buildSessionFromState,
  capabilitiesFromFlags,
  type ClaudeCodeTranslatorState,
  recordEventIndex,
  type RequestSnapshot,
  snapshotOfRequest,
  stateFromInitial
} from "./events-state.js";

export type ClaudeCodeDeltaResult =
  | { readonly kind: "reset" }
  | {
      readonly kind: "append";
      readonly events: TranscriptEvent[];
      readonly capabilities: Capability[];
      readonly agents: Lane[];
      readonly session: TranscriptSession;
      readonly agentVersion?: string;
    };

function sameUsage(a: Usage | undefined, b: Usage | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.inputTokens === b.inputTokens &&
    a.outputTokens === b.outputTokens &&
    a.cacheReadTokens === b.cacheReadTokens &&
    a.cacheWriteTokens === b.cacheWriteTokens &&
    a.cacheWrite1hTokens === b.cacheWrite1hTokens &&
    a.reasoningTokens === b.reasoningTokens
  );
}

function wouldChangeRequest(prev: RequestSnapshot, rec: ClaudeCodeRecordValue): boolean {
  const message = rec.message;
  const nextUsage = claudeCodeRequestUsage(prev.usage, claudeCodeUsageOf(message?.usage));
  if (!sameUsage(prev.usage, nextUsage)) {
    return true;
  }
  if (message?.model && message.model !== prev.model) {
    return true;
  }
  if (message?.id && message.id !== prev.responseId) {
    return true;
  }
  if (message?.stop_reason && message.stop_reason !== prev.finishReason) {
    return true;
  }
  return false;
}

/** Initial translation that also captures the state needed to append later records without re-reading prior bytes. */
export function translateClaudeCodeInitial(
  stamped: readonly StampedRecord[],
  options: ClaudeCodeTranslateOptions = {}
): Result<{ parsed: InitialTranslationOutput["parsed"]; state: ClaudeCodeTranslatorState }, UnknownFormatGeneration> {
  const initial = runInitialTranslation(stamped, options, true);
  if (!initial.ok) {
    return initial;
  }
  return ok({
    parsed: initial.value.parsed,
    state: stateFromInitial(initial.value, options)
  });
}

interface DeltaAccumulator {
  events: TranscriptEvent[];
  skipped: SkippedRecord[];
  requests: Map<string, TranscriptEventOf<"request">>;
  usedIds: Set<string>;
  requestIds: Set<string>;
  parentOf: Map<string, string | undefined>;
  parsed: Map<TranscriptEvent, ClaudeCodeRecordValue>;
  meta: ClaudeCodeSessionMeta;
  needsReset: boolean;
  hasCompaction: boolean;
}

function commitDelta(
  state: ClaudeCodeTranslatorState,
  delta: DeltaAccumulator,
  deltaEventIds: ReadonlySet<string>,
  deltaVisited: ReadonlySet<string>
): void {
  state.eventCount += delta.events.length;
  for (const [key, reqEvent] of delta.requests) {
    state.requests.set(key, snapshotOfRequest(reqEvent));
  }
  for (const id of delta.usedIds) {
    state.usedIds.add(id);
  }
  for (const id of delta.requestIds) {
    state.requestIds.add(id);
  }
  for (const id of deltaEventIds) {
    state.emittedEventIds.add(id);
  }
  for (const [uuid, parentId] of delta.parentOf) {
    state.parentOf.set(uuid, parentId);
  }
  for (const id of deltaVisited) {
    state.parentWalkVisited.add(id);
  }
  state.translateSkipped.push(...delta.skipped);
  state.sessionId = delta.meta.sessionId;
  state.title = delta.meta.title;
  state.titleExplicit = delta.meta.titleExplicit;
  state.cwd = delta.meta.cwd;
  state.agentVersion = delta.meta.agentVersion;
  state.startedAt = delta.meta.startedAt;
  state.endedAt = delta.meta.endedAt;

  for (const event of delta.events) {
    state.emittedLanes.add(event.agentId ?? "");
    const rec = delta.parsed.get(event);
    if (rec) {
      recordEventIndex(event, rec, state);
    }
  }
}

/**
 * Translates newly appended stamped records on top of `state`. Returns `{ kind: "reset" }` without mutating `state`
 * whenever a new record could alter a previously emitted event (request update, parent resolution, or compaction
 * shadowing on an existing lane). Format-generation errors are still returned directly.
 */
export function translateClaudeCodeDelta(
  state: ClaudeCodeTranslatorState,
  stamped: readonly StampedRecord[],
  options: ClaudeCodeTranslateOptions = {}
): Result<ClaudeCodeDeltaResult, UnknownFormatGeneration> {
  const delta: DeltaAccumulator = {
    events: [],
    skipped: [],
    requests: new Map(),
    usedIds: new Set(),
    requestIds: new Set(),
    parentOf: new Map(),
    parsed: new Map(),
    meta: {
      sessionId: state.sessionId,
      title: state.title,
      titleExplicit: state.titleExplicit,
      cwd: state.cwd,
      agentVersion: state.agentVersion,
      startedAt: state.startedAt,
      endedAt: state.endedAt
    },
    needsReset: false,
    hasCompaction: false
  };
  const isUsed = (id: string): boolean => state.usedIds.has(id) || delta.usedIds.has(id);
  const isRequestId = (id: string): boolean => state.requestIds.has(id) || delta.requestIds.has(id);

  for (const { record, ts } of stamped) {
    const parsedRecord = parseAndClassifyClaudeCodeRecord(record);
    if (!parsedRecord.ok) {
      return parsedRecord;
    }
    if (delta.needsReset) {
      continue;
    }
    const { rec, classified } = parsedRecord.value;

    const uuid = rec.uuid;
    if (uuid && state.parentWalkVisited.has(uuid)) {
      delta.needsReset = true;
      continue;
    }
    updateClaudeCodeSessionMeta(delta.meta, rec, ts);
    const agentId = claudeCodeLaneOf(rec, record.file, options.agentForFile);
    const parentId = rec.parentUuid;
    if (uuid) {
      delta.parentOf.set(uuid, parentId);
    }

    if (classified.requestKey !== undefined) {
      const prevRequest = state.requests.get(classified.requestKey);
      if (prevRequest !== undefined) {
        if (wouldChangeRequest(prevRequest, rec)) {
          delta.needsReset = true;
          continue;
        }
      } else {
        mergeRequest(
          delta.requests,
          delta.events,
          delta.parsed,
          rec,
          record,
          ts,
          agentId,
          classified.requestKey,
          isUsed,
          (id) => delta.usedIds.add(id),
          (id) => delta.requestIds.add(id)
        );
      }
    }
    if (classified.promptTitle !== undefined && !agentId) {
      rememberClaudeCodeTitle(delta.meta, classified.promptTitle);
    }
    if (classified.title !== undefined) {
      rememberClaudeCodeTitle(delta.meta, classified.title.text, classified.title.explicit);
    }
    if (classified.skip !== undefined) {
      skipRecord(delta.skipped, record, classified.skip);
    }
    for (let part = 0; part < classified.events.length; part++) {
      const eventPart = classified.events[part]!;
      let id = eventId(uuid, record, part);
      if (isRequestId(id)) {
        id = nextFreeIdWith(isUsed, lineId(record, part));
      }
      if (
        state.parentWalkVisited.has(id) ||
        (eventPart.kind === "compaction" && state.emittedLanes.has(agentId ?? ""))
      ) {
        delta.needsReset = true;
        break;
      }
      if (eventPart.kind === "compaction") {
        delta.hasCompaction = true;
      }
      delta.usedIds.add(id);
      const event = baseEvent(record, eventPart.kind, eventPart.payload, {
        id,
        ts,
        agentId,
        parentId,
        requestId: classified.requestKey
      });
      delta.events.push(event);
      delta.parsed.set(event, rec);
    }
  }

  if (delta.needsReset) {
    return ok({ kind: "reset" });
  }
  const deltaEventIds = new Set(delta.events.map((event) => event.id));
  for (const id of deltaEventIds) {
    if (state.parentWalkVisited.has(id)) {
      return ok({ kind: "reset" });
    }
  }
  const deltaVisited = new Set<string>();
  resolveParents(
    delta.events,
    (id) => state.emittedEventIds.has(id) || deltaEventIds.has(id),
    (id) => (delta.parentOf.has(id) ? delta.parentOf.get(id) : state.parentOf.get(id)),
    deltaVisited
  );
  if (delta.hasCompaction) {
    shadowRemoved(delta.events, delta.parsed);
  }
  for (let index = 0; index < delta.events.length; index++) {
    const event = delta.events[index]!;
    const agent = event.agentId ?? "";
    if (event.kind === "tool_call" && event.payload.callId) {
      state.seenToolCalls.add(`${agent}\0${event.payload.callId}`);
    } else if (event.kind === "tool_result" && !state.seenToolCalls.has(`${agent}\0${event.payload.callId}`)) {
      event.payload.orphan = true;
    }
    event.seq = state.eventCount + index;
  }

  commitDelta(state, delta, deltaEventIds, deltaVisited);
  return ok({
    kind: "append",
    events: delta.events,
    capabilities: capabilitiesFromFlags(state.hasAnySystemPrompt, state.hasAnyTools),
    agents: buildAgentsFromState(state, options.agentMeta),
    session: buildSessionFromState(state),
    ...definedFields({ agentVersion: state.agentVersion })
  });
}
