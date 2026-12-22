import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  type Capability,
  type Lane,
  MAIN_LANE_ID,
  promptSnapshot,
  snapshotHasSystemPrompt,
  snapshotHasTools,
  type SkippedRecord,
  type TranscriptEvent,
  type TranscriptEventOf,
  type TranscriptSession,
  type Usage
} from "@rivus/agent-kit-sessions/spi";
import { type ClaudeCodeAgentMeta, claudeCodeSessionStem } from "../layout.js";
import type { ClaudeCodeRecordValue } from "../records/record.js";
import {
  buildSubagentLane,
  CLAUDE_CODE_BASE_CAPABILITIES,
  type ClaudeCodeTranslateOptions,
  type InitialTranslationOutput
} from "./events.js";

export interface RequestSnapshot {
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
  sessionId: string | undefined;
  fallbackId: string;
  title: string | undefined;
  titleExplicit: boolean;
  cwd: string | undefined;
  agentVersion: string | undefined;
  startedAt: number | undefined;
  endedAt: number | undefined;
}

export function snapshotOfRequest(event: TranscriptEventOf<"request">): RequestSnapshot {
  return definedFields({
    usage: event.payload.usage ? { ...event.payload.usage } : undefined,
    model: event.payload.model,
    responseId: event.payload.responseId,
    finishReason: event.payload.finishReason
  });
}

export function capabilitiesFromFlags(hasSystemPrompt: boolean, hasTools: boolean): Capability[] {
  const out: Capability[] = [...CLAUDE_CODE_BASE_CAPABILITIES];
  if (hasSystemPrompt) {
    out.push("systemPrompt");
  }
  if (hasTools) {
    out.push("toolSchemas");
  }
  return out;
}

export function buildAgentsFromState(
  state: ClaudeCodeTranslatorState,
  metas: ReadonlyMap<string, ClaudeCodeAgentMeta> | undefined
): Lane[] {
  const agents: Lane[] = [{ id: MAIN_LANE_ID }];
  for (const id of state.agentOrder) {
    const meta = metas?.get(id);
    const spawn = state.calls.get(meta?.toolUseId ?? state.spawnCall.get(id) ?? "");
    const agent = buildSubagentLane(id, meta, spawn);
    const systemPrompt = state.laneSystemPrompt.get(id);
    if (systemPrompt !== undefined) {
      agent.systemPrompt = systemPrompt;
    }
    agents.push(agent);
  }
  return agents;
}

export function buildSessionFromState(state: ClaudeCodeTranslatorState): TranscriptSession {
  return definedFields({
    id: state.sessionId ?? state.fallbackId,
    title: state.title || undefined,
    cwd: state.cwd || undefined,
    startedAt: state.startedAt,
    endedAt: state.endedAt,
    systemPrompt: state.laneSystemPrompt.get(MAIN_LANE_ID),
    tools: state.mainTools
  });
}

export function recordEventIndex(
  event: TranscriptEvent,
  rec: ClaudeCodeRecordValue,
  state: ClaudeCodeTranslatorState
): void {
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
  if (snapshot) {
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
}

export function stateFromInitial(
  initial: InitialTranslationOutput,
  options: ClaudeCodeTranslateOptions
): ClaudeCodeTranslatorState {
  const { parsed, events, requests, usedIds, requestIds, emittedEventIds, parentOf, parentWalkVisited, meta } = initial;
  const state: ClaudeCodeTranslatorState = {
    eventCount: events.length,
    requests: new Map(),
    usedIds,
    requestIds,
    emittedEventIds,
    emittedLanes: new Set(),
    parentOf,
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
    sessionId: meta.sessionId,
    fallbackId: options.path === undefined ? "unknown" : claudeCodeSessionStem(options.path) || "unknown",
    title: meta.title,
    titleExplicit: meta.titleExplicit,
    cwd: meta.cwd,
    agentVersion: meta.agentVersion,
    startedAt: meta.startedAt,
    endedAt: meta.endedAt
  };
  for (const [key, reqEvent] of requests) {
    state.requests.set(key, snapshotOfRequest(reqEvent));
  }
  for (const event of events) {
    state.emittedLanes.add(event.agentId ?? "");
    if (event.kind === "tool_call" && event.payload.callId) {
      state.seenToolCalls.add(`${event.agentId ?? ""}\0${event.payload.callId}`);
    }
    const rec = initial.parsedByEvent.get(event);
    if (rec) {
      recordEventIndex(event, rec, state);
    }
  }
  return state;
}
