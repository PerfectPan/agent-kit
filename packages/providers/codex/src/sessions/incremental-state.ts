import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptUpdate,
  type FileCheckpoint,
  type JsonlReadPosition,
  type Lane,
  MAIN_LANE_ID,
  markOrphanToolResults,
  promptSnapshot,
  type SessionRef,
  type SkippedRecord,
  snapshotHasTools,
  type TranscriptEvent
} from "@rivus/agent-kit-sessions/spi";
import { CODEX_ID } from "../facts.js";
import {
  buildCodexEvent,
  buildCodexSession,
  codexCapabilitiesFromFlags,
  type CodexCapabilityFlags,
  type CodexItemInfo,
  type CodexSessionFields,
  spawnResultOf
} from "./events.js";
import { type CodexPart, type CodexTranslationState } from "./translation.js";

export interface CodexSpawnCandidate {
  readonly callId: string;
  readonly agentId: string | undefined;
  readonly taskName: string | undefined;
}

export interface CodexIncrementalState {
  readonly refPath: string;
  readonly refSessionId: string | undefined;
  readonly checkpoint: FileCheckpoint;
  readonly position: JsonlReadPosition;
  readonly lastObservedSize: number;
  readonly forkDecided: boolean;
  readonly allTimeless: boolean;
  readonly lastTime: number | undefined;
  readonly translation: CodexTranslationState;
  readonly session: CodexSessionFields;
  readonly flags: CodexCapabilityFlags;
  readonly spawnCalls: ReadonlyMap<string, string>;
  readonly spawnCandidates: readonly CodexSpawnCandidate[];
  readonly seenToolCalls: ReadonlySet<string>;
  readonly translateSkipped: readonly SkippedRecord[];
  readonly jsonSkipped: readonly SkippedRecord[];
  readonly trailingSkip: SkippedRecord | undefined;
}

const stateTokens = new WeakMap<object, CodexIncrementalState>();

export function saveState(state: CodexIncrementalState): object {
  const token = Object.freeze({});
  stateTokens.set(token, state);
  return token;
}

export function readState(token: unknown, ref: SessionRef): CodexIncrementalState | undefined {
  // WeakMap bookkeeping guard: non-object keys cannot exist in the private token registry.
  if (typeof token !== "object" || token === null) {
    return undefined;
  }
  const state = stateTokens.get(token);
  if (state === undefined || state.refPath !== ref.path || state.refSessionId !== ref.sessionId) {
    return undefined;
  }
  return state;
}

export function cloneSessionFields(fields: CodexSessionFields): CodexSessionFields {
  return {
    sessionId: fields.sessionId,
    cwd: fields.cwd,
    title: fields.title,
    agentVersion: fields.agentVersion,
    systemPrompt: fields.systemPrompt,
    seenMeta: fields.seenMeta,
    startedAt: fields.startedAt,
    endedAt: fields.endedAt,
    tools: fields.tools
  };
}

export function combineSkipped(
  translateSkipped: readonly SkippedRecord[],
  jsonSkipped: readonly SkippedRecord[],
  trailingSkip: SkippedRecord | undefined
): SkippedRecord[] {
  return trailingSkip === undefined
    ? [...translateSkipped, ...jsonSkipped]
    : [...translateSkipped, ...jsonSkipped, trailingSkip];
}

export function applyOrphanToolResults(events: readonly TranscriptEvent[], seen: Set<string>): void {
  markOrphanToolResults(events, seen);
}

export function recordSpawnData(
  event: TranscriptEvent,
  info: CodexItemInfo,
  spawnCalls: Map<string, string>,
  spawnCandidates: CodexSpawnCandidate[]
): void {
  if (event.kind === "tool_call" && event.payload.name === "spawn_agent") {
    spawnCalls.set(info.callId ?? "", event.id);
  } else if (event.kind === "tool_result") {
    const result = spawnResultOf(info.output);
    if (result !== undefined && (result.agent_id !== undefined || result.task_name !== undefined)) {
      spawnCandidates.push({
        callId: info.callId ?? "",
        agentId: result.agent_id,
        taskName: result.task_name
      });
    }
  }
}

export function applySpawnLinks(
  agents: readonly Lane[],
  agentByPath: ReadonlyMap<string, string>,
  spawnCalls: ReadonlyMap<string, string>,
  spawnCandidates: readonly CodexSpawnCandidate[]
): Lane[] {
  const spawnOf = new Map<string, string>();
  for (const candidate of spawnCandidates) {
    const spawnEventId = spawnCalls.get(candidate.callId);
    const agentId = candidate.agentId ?? agentByPath.get(candidate.taskName ?? "");
    if (spawnEventId && agentId && !spawnOf.has(agentId)) {
      spawnOf.set(agentId, spawnEventId);
    }
  }
  return agents.map((agent) => {
    const spawnEventId = agent.id !== MAIN_LANE_ID ? spawnOf.get(agent.id) : undefined;
    return spawnEventId === undefined ? { ...agent } : { ...agent, spawnEventId };
  });
}

export function collectEventMetadata(
  events: readonly TranscriptEvent[],
  session: CodexSessionFields,
  flags: { hasToolSnapshot: boolean; hasHooks: boolean; hasCompactionTokens: boolean }
): void {
  for (const event of events) {
    const snapshot = promptSnapshot(event);
    if (snapshot !== undefined) {
      if (event.agentId === undefined) {
        session.tools = snapshot.tools;
      }
      if (snapshotHasTools(snapshot)) {
        flags.hasToolSnapshot = true;
      }
    }
    if (event.kind === "hook") {
      flags.hasHooks = true;
    }
    if (
      event.kind === "compaction" &&
      (event.payload.preTokens !== undefined || event.payload.postTokens !== undefined)
    ) {
      flags.hasCompactionTokens = true;
    }
  }
}

export function buildEventsFromParts(parts: readonly CodexPart[]): {
  events: TranscriptEvent[];
  emitted: Map<TranscriptEvent, CodexItemInfo>;
} {
  const emitted = new Map<TranscriptEvent, CodexItemInfo>();
  const events = parts.map((part) => {
    const built = buildCodexEvent(part);
    emitted.set(built.event, built.info);
    return built.event;
  });
  return { events, emitted };
}

export function buildAppendResponse(state: CodexIncrementalState, events: TranscriptEvent[]): AdapterTranscriptUpdate {
  const session = buildCodexSession(state.session, state.refPath);
  const capabilities = codexCapabilitiesFromFlags(session, state.flags);
  const agents = applySpawnLinks(
    state.translation.agents,
    state.translation.agentByPath,
    state.spawnCalls,
    state.spawnCandidates
  );
  return {
    kind: "append",
    agent: CODEX_ID,
    ...definedFields({ agentVersion: state.session.agentVersion || undefined }),
    session,
    capabilities,
    agents,
    events,
    skipped: combineSkipped(state.translateSkipped, state.jsonSkipped, state.trailingSkip),
    state: saveState(state)
  };
}
