import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  baseEvent,
  type Lane,
  lineId,
  MAIN_LANE_ID,
  nextFreeId,
  OUTPUT_KINDS,
  placeRequest,
  type RequestPayload,
  type SourcedRecord,
  type TranscriptEvent
} from "@rivus/agent-kit-sessions/spi";

import { type GrokSubagentMeta } from "../layout.js";
import {
  type GrokHookRunValue,
  type GrokUpdateValue,
  grokTurnModel,
  grokTurnUsage,
  grokUsageByModel,
  grokUsageOf
} from "../records.js";
import { type GrokCall, type GrokSessionCalls } from "./calls.js";

/** A `request` for one turn. Grok's cost (`costUsdTicks`) stays on the original record; `decodeUsage` reports it. */
export function requestPayload(update: GrokUpdateValue, turnModel: string | undefined): RequestPayload {
  const raw = grokTurnUsage(update);
  const usage = grokUsageOf(raw);
  const model = grokTurnModel(raw?.modelUsage, turnModel);
  const byModel = grokUsageByModel(raw?.modelUsage);
  return definedFields({
    granularity: "turn" as const,
    model: model || undefined,
    usage,
    finishReason: update.stop_reason || undefined,
    modelCalls: raw?.modelCalls,
    usageByModel: byModel
  });
}

/** The calls of the turn the prompt index names, or none when the join is absent or the turn names no index. */
export function turnCalls(calls: GrokSessionCalls | undefined, prompt: string | undefined): readonly GrokCall[] {
  if (calls === undefined || prompt === undefined) {
    return [];
  }
  const index = Number(prompt);
  return Number.isInteger(index) ? (calls.turns.get(index) ?? []) : [];
}

/** The payload of one model call: its model and no usage, since Grok logs usage per turn, never per call. */
function callRequestPayload(call: GrokCall): RequestPayload {
  return definedFields({ granularity: "request" as const, model: call.model });
}

/**
 * The request payloads of a turn the join names several calls for, in call order. The last call carries the turn's
 * aggregate whole (`granularity: "turn"`, its usage, `modelCalls` and per-model split, and the turn's model, which
 * names the usage like the scan's turn record does): the turn ends with that call, and the aggregate is no model
 * call of its own, so `requests` counts the calls the join names.
 */
export function callPayloads(calls: readonly GrokCall[], aggregate: RequestPayload): RequestPayload[] {
  return calls.map((call, index) => {
    if (index < calls.length - 1) {
      return callRequestPayload(call);
    }
    // The last call shows the turn's model, not its own, so the model stays the name the scan prices the usage by.
    // Only a turn that names no model falls back to the call's own model.
    return aggregate.model === undefined && call.model !== undefined ? { ...aggregate, model: call.model } : aggregate;
  });
}

/**
 * The index of the first output of each call among `events[from..]`, by structure rather than time: `updates.jsonl`
 * stamps whole seconds, which cannot order a call's first output against the `first_token` of the call before. A
 * tool call the join names belongs to its call. Any other output after a tool result begins the next call once the
 * current one has made every tool call its loop completed (a response may stream a tool call after an earlier one's
 * result); a call whose loop the join lacks ends at its first result. Calls never go back, outputs past the last call
 * stay with it, and a call no output reached has no start.
 */
function callStarts(
  events: readonly TranscriptEvent[],
  from: number,
  calls: readonly GrokCall[]
): (number | undefined)[] {
  const owners = new Map<string, number>();
  calls.forEach((call, index) => {
    for (const id of call.toolCallIds ?? []) {
      owners.set(id, index);
    }
  });
  const starts: (number | undefined)[] = calls.map(() => undefined);
  let call = -1;
  let toolCalls = 0;
  let resulted = false;
  // A server-side tool (a `ws_` web search or a `ctc_` X search) runs inside the response and writes no `tool_completed`, so once the
  // current call's loop names its tool calls, only those calls and their results move the boundary.
  const counts = (callId: string): boolean =>
    call === -1 || calls[call]!.toolCallIds === undefined || owners.has(callId);
  for (let index = from; index < events.length; index++) {
    const event = events[index]!;
    if (event.kind === "tool_result") {
      if (counts(event.payload.callId)) {
        resulted = true;
      }
      continue;
    }
    if (!OUTPUT_KINDS.has(event.kind)) {
      continue;
    }
    const owner = event.kind === "tool_call" ? owners.get(event.payload.callId) : undefined;
    const done = call >= 0 && toolCalls >= (calls[call]!.toolCallIds?.length ?? 0);
    let next = call;
    if (owner !== undefined) {
      next = Math.max(call, owner);
    } else if (call === -1 || (resulted && done)) {
      next = call + 1;
    }
    next = Math.min(next, calls.length - 1);
    if (next !== call) {
      call = next;
      starts[call] = index;
      toolCalls = 0;
    }
    if (event.kind === "tool_call" && counts(event.payload.callId)) {
      toolCalls += 1;
    }
    resulted = false;
  }
  return starts;
}

/** Places one or more request events for a completed Grok turn in retain mode. */
export function placeRetainedTurnRequests(
  events: TranscriptEvent[],
  usedIds: Set<string>,
  segment: number,
  record: SourcedRecord,
  ts: number | undefined,
  key: string,
  calls: readonly GrokCall[],
  payloads: readonly RequestPayload[]
): void {
  if (payloads.length > 1) {
    // One request per model call, before the call's first output, with the turn's events from `segment` on
    // stamped as the members of the call they follow (the prompt and anything before the first output join
    // the first call). A call no output reached sits just before the next call's request, or at the end.
    const callRequests = calls.map((call, index) => {
      const requestId = `${key}#${index}`;
      const id = nextFreeId(usedIds, `request:${requestId}`);
      usedIds.add(id);
      return baseEvent(record, "request", payloads[index]!, { id, ts: call.ts ?? ts, requestId });
    });
    const starts = callStarts(events, segment, calls);
    let tail = events.length;
    for (let call = calls.length - 1; call >= 0; call--) {
      const at = Math.min(starts[call] ?? tail, tail);
      const request = callRequests[call]!;
      // The response start, but never after the output it precedes: `updates.jsonl` may stamp that output
      // with the whole second the `first_token` falls in.
      if (at < events.length && request.ts > events[at]!.ts) {
        request.ts = events[at]!.ts;
      }
      events.splice(at, 0, request);
      tail = at;
    }
    let member: string | undefined = callRequests[0]!.requestId;
    for (let index = segment; index < events.length; index++) {
      const event = events[index]!;
      if (event.kind === "request") {
        member = event.requestId;
      } else if (event.requestId === undefined) {
        event.requestId = member;
      }
    }
    return;
  }
  // The `request:<key>` id dedupe changes ids only: a repeated key still makes its own request. Event ids
  // stay unique because every id is taken only while `usedIds` does not hold it: the request keeps
  // `request:<key>` when free, else the first free serial of `request:<line>` — the fallback a taken key
  // already used, now checked like the Codex translator checks its own.
  const requestId = `request:${key}`;
  const id = usedIds.has(requestId) ? nextFreeId(usedIds, `request:${lineId(record)}`) : requestId;
  usedIds.add(id);
  placeRequest(
    events,
    segment,
    baseEvent(record, "request", payloads[0]!, {
      id,
      ts,
      requestId: key
    })
  );
}

/** The fields of one hook run the event keeps; a field the run does not record stays absent. */
function hookRunBody(run: GrokHookRunValue): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (run.name) {
    body.name = run.name;
  }
  const state = run.status?.status;
  if (state) {
    body.status = state;
  }
  const elapsedMs = run.status?.elapsed_ms;
  if (elapsedMs !== undefined) {
    body.elapsedMs = elapsedMs;
  }
  const exitCode = run.exit_code ?? run.status?.exit_code;
  if (exitCode !== undefined) {
    body.exitCode = exitCode;
  }
  const output = run.output ?? run.status?.output;
  if (output) {
    body.output = output;
  }
  return body;
}

export function hookRuns(runs: readonly (GrokHookRunValue | undefined)[] | undefined): Record<string, unknown>[] {
  return (runs ?? []).flatMap((run) => (run ? [hookRunBody(run)] : []));
}

export function hookExitCode(runs: readonly (GrokHookRunValue | undefined)[] | undefined): number | undefined {
  let allSucceeded = runs !== undefined && runs.length > 0;
  for (const run of runs ?? []) {
    const exitCode = run?.exit_code ?? run?.status?.exit_code;
    if (exitCode === undefined) {
      allSucceeded = false;
    } else if (exitCode !== 0) {
      return exitCode;
    }
  }
  return allSucceeded ? 0 : undefined;
}

/** Adds what each subagent directory's `meta.json` names: one lane per directory, under the id its meta names. */
export function applyGrokSubagents(agents: Lane[], subagents: ReadonlyMap<string, GrokSubagentMeta> | undefined): void {
  if (!subagents) {
    return;
  }
  for (const [dirName, meta] of subagents) {
    const id = meta.id ?? dirName;
    const existing = agents.find((agent) => agent.id === id);
    if (existing) {
      if (!existing.title && meta.title) {
        existing.title = meta.title;
      }
      continue;
    }
    const lane: Lane = { id, parentId: MAIN_LANE_ID };
    if (meta.title) {
      lane.title = meta.title;
    }
    agents.push(lane);
  }
}
