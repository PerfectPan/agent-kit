import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  type Capability,
  type HookPayload,
  type Lane,
  type MessagePayload,
  type RequestPayload,
  type SourcedRecord,
  type TranscriptEvent,
  type TranscriptEventBody,
  baseEvent,
  detectEventCapabilities,
  joinedPartText
} from "@rivus/agent-kit-sessions/spi";

import {
  type DshMessageValue,
  type DshRequestHeaderValue,
  type DshSubagentCatalogValue,
  dshAssistantOf,
  dshContentParts,
  dshEndSeedOf,
  dshEventOf,
  dshHeaderOf,
  dshHookInvokedOf,
  dshHookResultOf,
  dshRequestSpan,
  dshSubagentCatalogOf,
  dshTakeStepStart,
  dshUsageOf
} from "../records.js";

/** Everything a DeepSeek Harness session can record, in the order `dshCapabilities` emits them. */
export const DSH_CAPABILITIES: readonly Capability[] = [
  "requests",
  "usage",
  "reasoning",
  "compaction",
  "compactionTokens",
  "durations",
  "subagents",
  "hooks",
  "systemPrompt",
  "toolSchemas"
];

/** What one translated session can show, from the events and session fields it produced. */
export function dshCapabilities(parsed: {
  readonly events: readonly TranscriptEvent[];
  readonly agents: readonly Lane[];
  readonly session: { readonly systemPrompt?: string | undefined; readonly tools?: unknown };
}): Capability[] {
  const out = detectEventCapabilities(parsed.events);
  if (parsed.events.some((event) => event.kind === "request" && event.payload.durationMs !== undefined)) {
    out.push("durations");
  }
  if (parsed.agents.some((lane) => lane.parentId !== undefined)) {
    out.push("subagents");
  }
  if (parsed.events.some((event) => event.kind === "hook")) {
    out.push("hooks");
  }
  if (parsed.session.systemPrompt !== undefined || parsed.agents.some((lane) => Boolean(lane.systemPrompt))) {
    out.push("systemPrompt");
  }
  if (parsed.session.tools !== undefined) {
    out.push("toolSchemas");
  }
  return out;
}

function findEndSeedIndex(records: readonly SourcedRecord[], createdAt: number | undefined): number {
  let lastInheritedEndSeed = -1;
  let lastLegacyEndSeed = -1;
  for (let i = 1; i < records.length; i += 1) {
    const event = dshEventOf(records[i]?.value);
    if (event?.type !== "session/end-seed") {
      continue;
    }
    const endSeed = dshEndSeedOf(event.data);
    if (endSeed?.inherited === true) {
      lastInheritedEndSeed = i;
    } else if (
      endSeed?.inherited !== false &&
      (createdAt === undefined || event.time === undefined || event.time <= createdAt)
    ) {
      lastLegacyEndSeed = i;
    }
  }
  return lastInheritedEndSeed !== -1 ? lastInheritedEndSeed : lastLegacyEndSeed;
}

function findLeadingPrefixEndIndex(records: readonly SourcedRecord[], createdAt: number): number {
  let end = -1;
  for (let i = 1; i < records.length; i += 1) {
    const event = dshEventOf(records[i]?.value);
    if (event?.time === undefined || event.time >= createdAt) {
      break;
    }
    end = i;
  }
  return end;
}

/**
 * The inclusive record index ending a seeded session's inherited prefix, or `-1` when the session is not seeded or has
 * no inherited prefix. Prefers the last `session/end-seed` carrying `{ inherited: true }` (which covers nested fork
 * ancestors while ignoring non-inherited resume markers and same-millisecond timestamps), then falls back to an
 * unmarked `session/end-seed` at or before `header.createdAt`, and finally to a leading `time < createdAt` prefix.
 */
export function dshInheritedSeedEndIndex(records: readonly SourcedRecord[]): number {
  const firstRecord = records[0];
  if (firstRecord === undefined) {
    return -1;
  }
  const header = dshHeaderOf(firstRecord.value);
  if (header?.isSeeded !== true) {
    return -1;
  }
  const createdAt = header.createdAt;
  const endSeed = findEndSeedIndex(records, createdAt);
  if (endSeed !== -1) {
    return endSeed;
  }
  return createdAt === undefined ? -1 : findLeadingPrefixEndIndex(records, createdAt);
}

function hasImage(parts: readonly { kind: string }[]): boolean {
  return parts.some((part) => part.kind === "image");
}

/** A user message's payload: human prompts stay prompts, injected context and compaction checkpoints are flagged. */
export function dshUserPayload(message: DshMessageValue): MessagePayload {
  const parts = dshContentParts(message.content);
  const text = joinedPartText(parts);
  const source = message.source?.kind;
  return definedFields({
    text: text || undefined,
    image: hasImage(parts) ? true : undefined,
    injected: source === "compact-checkpoint" ? false : source === undefined || source === "user" ? undefined : true,
    compactSummary: source === "compact-checkpoint" ? true : undefined
  });
}

export function dshToolResultPayload(message: DshMessageValue): {
  callId: string;
  output?: string;
  isError?: true;
} {
  const content = joinedPartText(dshContentParts(message.content));
  return definedFields({
    callId: message.toolCallId ?? "",
    output: content || undefined,
    isError: message.isError === true ? (true as const) : undefined
  });
}

export function dshPromptSnapshotPayload(parsed: DshRequestHeaderValue | undefined): {
  type: "prompt_snapshot";
  provider?: string;
  model?: string;
  tools?: unknown[];
} {
  return definedFields({
    type: "prompt_snapshot" as const,
    provider: parsed?.config?.provider,
    model: parsed?.config?.model,
    tools: parsed?.tools === undefined ? undefined : [...parsed.tools]
  });
}

export function dshHookInvokedPayload(data: unknown): HookPayload {
  const invoked = dshHookInvokedOf(data);
  return definedFields({
    type: "hook/invoked",
    event: invoked?.point,
    name: invoked?.handlerId,
    dialect: invoked?.dialect,
    matcher: invoked?.matcher
  });
}

export function dshHookResultPayload(data: unknown): HookPayload {
  const result = dshHookResultOf(data);
  return definedFields({
    type: "hook/result",
    event: result?.point,
    name: result?.handlerId,
    exitCode: result?.exitCode,
    decision: result?.decision,
    stderrSummary: result?.stderrSummary,
    durationMs: result?.durationMs
  });
}

export function mergeDshSubagentCatalog(catalog: Map<string, DshSubagentCatalogValue>, data: unknown): void {
  const entry = dshSubagentCatalogOf(data);
  if (entry === undefined) {
    return;
  }
  const prev = catalog.get(entry.childId);
  catalog.set(
    entry.childId,
    definedFields({
      childId: entry.childId,
      childCreatedAt: entry.childCreatedAt ?? prev?.childCreatedAt,
      mode: entry.mode ?? prev?.mode,
      label: entry.label ?? prev?.label
    })
  );
}

export type DshEventFieldsFn = (
  record: SourcedRecord,
  ts: number,
  part?: number,
  requestId?: string
) => { id: string; ts: number; agentId?: string; requestId?: string };

export function emitDshAssistant(
  record: SourcedRecord,
  ts: number,
  data: unknown,
  model: string | undefined,
  stepStarts: Parameters<typeof dshTakeStepStart>[0],
  eventId: (record: SourcedRecord, part?: number) => string,
  eventFields: DshEventFieldsFn,
  emit: (event: TranscriptEvent) => TranscriptEvent
): void {
  const assistant = dshAssistantOf(data);
  const message = assistant?.message;
  const usage = dshUsageOf(assistant?.usage);
  const stepStart = dshTakeStepStart(stepStarts, assistant?.turn, assistant?.step);
  const span = dshRequestSpan(stepStart, assistant);
  const requestId = eventId(record, 0);
  const requestKey = `request:${requestId}`;
  const request: RequestPayload = definedFields({
    granularity: "request" as const,
    model: message?.source?.model ?? model,
    responseId: message?.id,
    usage,
    startedAt: span?.startedAt,
    durationMs: span?.durationMs
  });
  emit(baseEvent(record, "request", request, eventFields(record, ts, 0, requestKey)));
  let index = 1;
  const emitPart = (body: TranscriptEventBody): void => {
    emit(baseEvent(record, body.kind, body.payload, eventFields(record, ts, index++, requestKey)));
  };
  for (const part of dshContentParts(message?.content)) {
    if (part.kind === "text") {
      emitPart({ kind: "assistant", payload: { text: part.text } });
    } else if (part.kind === "reasoning") {
      emitPart({ kind: "reasoning", payload: { text: part.text } });
    } else if (part.kind === "tool_call") {
      emitPart({ kind: "tool_call", payload: { callId: part.id, name: part.name, args: part.args } });
    } else if (part.kind === "image") {
      emitPart({ kind: "assistant", payload: { image: true } });
    } else {
      emitPart({ kind: "unknown", payload: { type: part.type } });
    }
  }
}

export function shadowBySeqs(
  events: readonly TranscriptEvent[],
  seqLines: ReadonlyMap<number, number>,
  seqs: readonly number[] | undefined,
  compaction: TranscriptEvent
): void {
  if (seqs === undefined) {
    return;
  }
  const lines = new Set<number>();
  for (const seq of seqs) {
    const line = seqLines.get(seq);
    if (line !== undefined) {
      lines.add(line);
    }
  }
  for (const event of events) {
    if (
      event !== compaction &&
      event.kind !== "compaction" &&
      event.shadowedBy === undefined &&
      lines.has(event.source.line)
    ) {
      event.shadowedBy = compaction.id;
    }
  }
}
