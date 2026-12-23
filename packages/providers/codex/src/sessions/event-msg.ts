import {
  type Lane,
  MAIN_LANE_ID,
  OUTPUT_KINDS,
  type SourcedRecord,
  type TranscriptEventBody,
  type Usage
} from "@rivus/agent-kit-sessions/spi";
import { type CodexPayloadValue } from "../records/record.js";

/** `event_msg` types that only the CLI reads, with the reason each is skipped for. */
const EVENT_MARKERS = new Map([
  ["task_started", "task-marker"],
  ["thread_settings_applied", "thread-settings"],
  ["thread_goal_updated", "thread-goal"]
]);

export const lineKey = (record: SourcedRecord): string => `L${record.line}`;

export interface CodexTurnState {
  segment: number;
  turnStart: number;
  serviceTier: string | undefined;
}

export interface CodexEventMsgContext {
  readonly retain: boolean;
  readonly baseEventCount: number;
  readonly parts: readonly { readonly kind: TranscriptEventBody["kind"] }[];
  readonly agents: Lane[];
  readonly agentByPath: Map<string, string>;
  readonly record: SourcedRecord;
  readonly payload: CodexPayloadValue;
  readonly replayed: boolean;
  readonly eventCount: number;
  readonly lastOutputIndex: number;
  readonly state: CodexTurnState;
  readonly emit: (body: TranscriptEventBody, id?: string) => { agentId?: string };
  readonly request: (usage: Usage | undefined, responseId?: string, finishReason?: string) => boolean;
  readonly noteSkip: (reason: string) => void;
}

function stepItemCompleted(ctx: CodexEventMsgContext): void {
  const { payload, retain, emit, noteSkip } = ctx;
  const innerItem = payload.item;
  const agentId = innerItem?.agent_thread_id;
  if (innerItem?.type !== "SubAgentActivity" || !agentId) {
    noteSkip("item-completed");
    return;
  }
  if (!ctx.agents.some((agent) => agent.id === agentId)) {
    ctx.agents.push({ id: agentId, parentId: MAIN_LANE_ID });
  }
  if (retain && innerItem.agent_path) {
    ctx.agentByPath.set(innerItem.agent_path, agentId);
  }
  const kind = innerItem.kind;
  const part = emit(
    { kind: "system", payload: { type: "subagent", agentId, ...(kind ? { kind } : {}) } },
    innerItem.id
  );
  part.agentId = agentId;
}

function stepTurnEnded(ctx: CodexEventMsgContext, inner: "task_complete" | "turn_aborted"): void {
  const { payload, record, replayed, retain, state, emit, request, noteSkip } = ctx;
  const windowStart = Math.max(state.segment, state.turnStart);
  const outputSince =
    retain && ctx.baseEventCount === 0
      ? ctx.parts.slice(windowStart).some((part) => OUTPUT_KINDS.has(part.kind))
      : ctx.lastOutputIndex >= windowStart;
  // A usage record means the response finished. Model output after the turn's last one is the response the
  // cancel interrupted, which Codex records no usage for: it becomes a request of its own.
  const interrupted = inner === "turn_aborted" && !replayed && outputSince;
  if (interrupted) {
    state.segment = Math.max(state.segment, state.turnStart);
    if (!request(undefined, undefined, payload.reason ?? "interrupted")) {
      return;
    }
  }
  const durationMs = payload.duration_ms;
  if (durationMs === undefined || replayed) {
    if (!interrupted) {
      noteSkip(durationMs === undefined ? "task-marker" : "fork-replay");
    }
    return;
  }
  // The turn's duration stays on the turn marker, never on a request.
  emit(
    {
      kind: "system",
      payload: { type: "turn_duration", durationMs, ...(inner === "turn_aborted" ? { aborted: true } : {}) }
    },
    lineKey(record)
  );
}

export function stepCodexEventMsg(ctx: CodexEventMsgContext): void {
  const { payload, record, state, emit, noteSkip } = ctx;
  const inner = payload.type ?? "event_msg";
  if (inner === "item_completed") {
    stepItemCompleted(ctx);
    return;
  }
  if (inner === "task_started") {
    state.turnStart = ctx.eventCount;
  }
  if (inner === "task_complete" || inner === "turn_aborted") {
    stepTurnEnded(ctx, inner);
    return;
  }
  if (inner === "hook_started" || inner === "hook_completed") {
    // The run summary's `event_name` is the hook event, such as `pre_tool_use`; the run's own id stays out.
    const eventName = payload.run?.event_name;
    emit({ kind: "hook", payload: { type: inner, ...(eventName ? { event: eventName } : {}) } }, lineKey(record));
    return;
  }
  if (inner === "thread_settings_applied") {
    // The settings in force from here on, as the usage rule reads them: a tier left out is the standard one.
    state.serviceTier = payload.thread_settings?.service_tier;
  }
  const marker = EVENT_MARKERS.get(inner);
  if (marker) {
    noteSkip(marker);
  } else {
    emit({ kind: "unknown", payload: { type: inner } }, lineKey(record));
  }
}
