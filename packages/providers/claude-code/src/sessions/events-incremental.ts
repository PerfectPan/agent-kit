import { definedFields, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  inheritTimes,
  MAIN_LANE_ID,
  markOrphanToolResults,
  promptSnapshot,
  snapshotHasSystemPrompt,
  snapshotHasTools,
  timedRecord
} from "@rivus/agent-kit-sessions/spi";
import type {
  Lane,
  SkippedRecord,
  SourcedRecord,
  StampedRecord,
  TranscriptEvent,
  TranscriptEventOf,
  TranscriptSession,
  UnknownFormatGeneration,
  Usage
} from "@rivus/agent-kit-sessions/spi";
import { type ClaudeCodeAgentMeta, claudeCodeSessionStem } from "../layout.js";
import type { ClaudeCodeRecordValue } from "../records/record.js";
import { claudeCodeRequestUsage, claudeCodeUsageOf } from "../records/usage.js";
import {
  buildSubagentLane,
  type ClaudeCodeSessionMeta,
  type ClaudeCodeTranslateOptions,
  createRecordStepTarget,
  type InitialTranslationOutput,
  parseAndClassifyClaudeCodeRecord,
  processClaudeCodeRecord,
  resolveParents,
  runInitialTranslation,
  shadowRemoved
} from "./events.js";

interface RequestSnapshot {
  usage?: Usage;
  model?: string;
  responseId?: string;
  finishReason?: string;
}

export interface ClaudeCodeTranslatorState {
  eventCount: number;
  requests: Map<string, RequestSnapshot>;
  usedIds: Set<string>;
  requestIds: Set<string>;
  emittedEventIds: Set<string>;
  emittedLanes: Set<string>;
  parentOf: Map<string, string | undefined>;
  /** Every uuid traversed while resolving an earlier event's `parentId`; a later match can change that parent. */
  parentWalkVisited: Set<string>;
  seenToolCalls: Set<string>;
  translateSkipped: SkippedRecord[];
  calls: Map<string, { id: string; agentId?: string }>;
  spawnCall: Map<string, string>;
  agentOrder: string[];
  agentSet: Set<string>;
  laneSystemPrompt: Map<string, string>;
  mainTools: unknown[] | undefined;
  hasAnySystemPrompt: boolean;
  hasAnyTools: boolean;
  fallbackId: string;
  meta: ClaudeCodeSessionMeta;
}

export type ClaudeCodeDeltaResult =
  | { readonly kind: "reset" }
  | { readonly kind: "append"; readonly events: TranscriptEvent[] };

const addAll = <T>(to: Set<T>, from: Iterable<T>): void => {
  for (const item of from) {
    to.add(item);
  }
};

const snapshotOfRequest = (event: TranscriptEventOf<"request">): RequestSnapshot =>
  definedFields({
    usage: event.payload.usage ? { ...event.payload.usage } : undefined,
    model: event.payload.model,
    responseId: event.payload.responseId,
    finishReason: event.payload.finishReason
  });

function sameUsage(a: Usage | undefined, b: Usage | undefined): boolean {
  if (a === b || !a || !b) {
    return a === b;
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
  const m = rec.message;
  return (
    !sameUsage(prev.usage, claudeCodeRequestUsage(prev.usage, claudeCodeUsageOf(m?.usage))) ||
    Boolean(m?.model && m.model !== prev.model) ||
    Boolean(m?.id && m.id !== prev.responseId) ||
    Boolean(m?.stop_reason && m.stop_reason !== prev.finishReason)
  );
}

function recordEventIndex(event: TranscriptEvent, rec: ClaudeCodeRecordValue, state: ClaudeCodeTranslatorState): void {
  if (event.kind === "tool_call" && event.payload.callId) {
    state.calls.set(event.payload.callId, definedFields({ id: event.id, agentId: event.agentId }));
  }
  const spawned = rec.toolUseResult?.agentId;
  if (event.kind === "tool_result" && event.payload.callId && spawned && !state.spawnCall.has(spawned)) {
    state.spawnCall.set(spawned, event.payload.callId);
  }
  if (event.agentId && !state.agentSet.has(event.agentId)) {
    state.agentSet.add(event.agentId);
    state.agentOrder.push(event.agentId);
  }
  const snapshot = promptSnapshot(event);
  if (!snapshot) {
    return;
  }
  const lane = event.agentId ?? MAIN_LANE_ID;
  if (snapshotHasSystemPrompt(snapshot)) {
    state.laneSystemPrompt.set(lane, snapshot.systemPrompt!);
    state.hasAnySystemPrompt = true;
  }
  if (snapshotHasTools(snapshot)) {
    state.hasAnyTools = true;
    if (lane === MAIN_LANE_ID) {
      state.mainTools = snapshot.tools;
    }
  }
}

export function buildAgentsFromState(
  state: ClaudeCodeTranslatorState,
  metas: ReadonlyMap<string, ClaudeCodeAgentMeta> | undefined
): Lane[] {
  const agents: Lane[] = [{ id: MAIN_LANE_ID }];
  for (const id of state.agentOrder) {
    const meta = metas?.get(id);
    const agent = buildSubagentLane(id, meta, state.calls.get(meta?.toolUseId ?? state.spawnCall.get(id) ?? ""));
    const systemPrompt = state.laneSystemPrompt.get(id);
    if (systemPrompt !== undefined) {
      agent.systemPrompt = systemPrompt;
    }
    agents.push(agent);
  }
  return agents;
}

export const buildSessionFromState = (state: ClaudeCodeTranslatorState): TranscriptSession =>
  definedFields({
    id: state.meta.sessionId ?? state.fallbackId,
    title: state.meta.title || undefined,
    cwd: state.meta.cwd || undefined,
    startedAt: state.meta.startedAt,
    endedAt: state.meta.endedAt,
    systemPrompt: state.laneSystemPrompt.get(MAIN_LANE_ID),
    tools: state.mainTools
  });

export interface StampedBatch {
  readonly stamped: StampedRecord[];
  readonly lastKnownTs: number | undefined;
  readonly maxTs: number | undefined;
}

export function stampNewRecords(
  records: readonly SourcedRecord[],
  prevCount: number,
  prevTs: number | undefined
): { status: "reset" } | ({ status: "ok" } & StampedBatch) {
  if (records.length === 0) {
    return { status: "ok", stamped: [], lastKnownTs: prevTs, maxTs: undefined };
  }
  const timed = records.map(timedRecord);
  if (prevTs === undefined && prevCount > 0 && timed.some((e) => e.time !== undefined)) {
    return { status: "reset" };
  }
  const inherited = prevTs === undefined ? inheritTimes(timed.map((e) => e.time)) : undefined;
  let lastKnownTs = prevTs;
  let maxTs: number | undefined;
  const stamped = timed.map((e, i) => {
    lastKnownTs = e.time ?? lastKnownTs;
    const ts = inherited ? inherited[i]! : lastKnownTs!;
    maxTs = maxTs === undefined ? ts : Math.max(maxTs, ts);
    return { record: e.record, ts };
  });
  return { status: "ok", stamped, lastKnownTs, maxTs };
}

export function mergeStamped(groups: readonly (readonly StampedRecord[])[]): StampedRecord[] {
  const cursor = groups.map(() => 0);
  const out: StampedRecord[] = [];
  for (;;) {
    let pick = -1;
    for (let i = 0; i < groups.length; i += 1) {
      const at = cursor[i]!;
      if (at < groups[i]!.length && (pick < 0 || groups[i]![at]!.ts < groups[pick]![cursor[pick]!]!.ts)) {
        pick = i;
      }
    }
    if (pick < 0) {
      return out;
    }
    out.push(groups[pick]![cursor[pick]!]!);
    cursor[pick]! += 1;
  }
}

export function isSafeMultiFileOrder(
  groupOrder: readonly string[],
  stampedByPath: ReadonlyMap<string, StampedBatch>,
  prevMax: ReadonlyMap<string, number | undefined>
): boolean {
  if (groupOrder.length <= 1) {
    return true;
  }
  return groupOrder.every((path, g) =>
    (stampedByPath.get(path)?.stamped ?? []).every(({ ts }) =>
      groupOrder.every((other, h) => {
        const max = h === g ? undefined : prevMax.get(other);
        return max === undefined || !(max > ts || (max === ts && h > g));
      })
    )
  );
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
  const { parsed, target, emittedEventIds, parentWalkVisited } = initial.value;
  const state: ClaudeCodeTranslatorState = {
    eventCount: parsed.events.length,
    requests: new Map(),
    usedIds: target.usedIds,
    requestIds: target.requestIds,
    emittedEventIds,
    emittedLanes: new Set(),
    parentOf: target.parentOf,
    parentWalkVisited,
    seenToolCalls: new Set(),
    translateSkipped: [...parsed.skipped],
    calls: new Map(),
    spawnCall: new Map(),
    agentOrder: [],
    agentSet: new Set([MAIN_LANE_ID]),
    laneSystemPrompt: new Map(),
    mainTools: undefined,
    hasAnySystemPrompt: false,
    hasAnyTools: false,
    fallbackId: options.path === undefined ? "unknown" : claudeCodeSessionStem(options.path) || "unknown",
    meta: target.meta
  };
  for (const [key, reqEvent] of target.requests) {
    state.requests.set(key, snapshotOfRequest(reqEvent));
  }
  for (const event of parsed.events) {
    state.emittedLanes.add(event.agentId ?? "");
    if (event.kind === "tool_call" && event.payload.callId) {
      state.seenToolCalls.add(`${event.agentId ?? ""}\0${event.payload.callId}`);
    }
    const rec = target.parsed.get(event);
    if (rec) {
      recordEventIndex(event, rec, state);
    }
  }
  return ok({ parsed, state });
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
  const target = createRecordStepTarget({ ...state.meta }, state.usedIds, state.requestIds);
  let needsReset = false;
  const hooks = {
    beforeRecord: (uuid: string | undefined): boolean => !(uuid && state.parentWalkVisited.has(uuid)),
    handleRequest: (key: string, rec: ClaudeCodeRecordValue): "merge" | "skip" | "reset" => {
      const prev = state.requests.get(key);
      return prev === undefined ? "merge" : wouldChangeRequest(prev, rec) ? "reset" : "skip";
    },
    beforeEmit: (id: string, kind: TranscriptEvent["kind"], agentId: string | undefined): boolean =>
      !state.parentWalkVisited.has(id) && !(kind === "compaction" && state.emittedLanes.has(agentId ?? ""))
  };

  for (const { record, ts } of stamped) {
    if (needsReset) {
      const check = parseAndClassifyClaudeCodeRecord(record);
      if (!check.ok) {
        return check;
      }
      continue;
    }
    const step = processClaudeCodeRecord(target, record, ts, options, hooks);
    if (!step.ok) {
      return step;
    }
    needsReset = !step.value;
  }
  if (needsReset) {
    return ok({ kind: "reset" });
  }
  const deltaEventIds = new Set(target.events.map((event) => event.id));
  if ([...deltaEventIds].some((id) => state.parentWalkVisited.has(id))) {
    return ok({ kind: "reset" });
  }
  const deltaVisited = new Set<string>();
  resolveParents(
    target.events,
    (id) => state.emittedEventIds.has(id) || deltaEventIds.has(id),
    (id) => (target.parentOf.has(id) ? target.parentOf.get(id) : state.parentOf.get(id)),
    deltaVisited
  );
  shadowRemoved(target.events, target.parsed);
  markOrphanToolResults(target.events, state.seenToolCalls);
  for (let index = 0; index < target.events.length; index += 1) {
    target.events[index]!.seq = state.eventCount + index;
  }

  state.eventCount += target.events.length;
  for (const [key, reqEvent] of target.requests) {
    state.requests.set(key, snapshotOfRequest(reqEvent));
  }
  addAll(state.usedIds, target.usedIds);
  addAll(state.requestIds, target.requestIds);
  addAll(state.emittedEventIds, deltaEventIds);
  addAll(state.parentWalkVisited, deltaVisited);
  for (const [uuid, parentId] of target.parentOf) {
    state.parentOf.set(uuid, parentId);
  }
  state.translateSkipped.push(...target.skipped);
  state.meta = target.meta;
  for (const event of target.events) {
    state.emittedLanes.add(event.agentId ?? "");
    const rec = target.parsed.get(event);
    if (rec) {
      recordEventIndex(event, rec, state);
    }
  }
  return ok({ kind: "append", events: target.events });
}
