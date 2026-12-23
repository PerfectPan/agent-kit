import { CLAUDE_CODE_ID } from "../facts.js";
import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  assignSeq,
  baseEvent,
  lineId,
  MAIN_LANE_ID,
  markOrphanToolResults,
  promptSnapshot,
  shadowBefore,
  skipRecord,
  unknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";
import type {
  Capability,
  Lane,
  ParsedTranscript,
  SkippedRecord,
  SourcedRecord,
  StampedRecord,
  TranscriptEvent,
  TranscriptEventOf,
  TranscriptSession,
  UnknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";
import { type ClaudeCodeRecordValue, claudeCodeRecordVersion, parseClaudeCodeRecord } from "../records/record.js";
import { type ClaudeCodeAgentMeta, claudeCodeSessionStem } from "../layout.js";
import { applySnapshots, snapshotCapabilities } from "./prompt-snapshot.js";
import { claudeCodeRequestUsage, claudeCodeUsageOf } from "../records/usage.js";
import { claudeCodeLaneOf, classifyClaudeCodeRecord } from "./classify.js";

const AGENT = CLAUDE_CODE_ID;

const CLAUDE_CODE_BASE_CAPABILITIES: readonly Capability[] = [
  "requests",
  "usage",
  "durations",
  "reasoning",
  "compaction",
  "compactionTokens",
  "subagents",
  "hooks"
];

/** Everything a Claude Code transcript can list (`systemPrompt` and `toolSchemas` come from `prompt_snapshot`). */
export const CLAUDE_CODE_CAPABILITIES: readonly Capability[] = [
  ...CLAUDE_CODE_BASE_CAPABILITIES,
  "systemPrompt",
  "toolSchemas"
];

export function capabilitiesFromFlags(hasSystemPrompt: boolean, hasTools: boolean): Capability[] {
  return [
    ...CLAUDE_CODE_BASE_CAPABILITIES,
    ...(hasSystemPrompt ? (["systemPrompt"] as const) : []),
    ...(hasTools ? (["toolSchemas"] as const) : [])
  ];
}

export function claudeCodeCapabilities(events: readonly TranscriptEvent[]): Capability[] {
  return [...CLAUDE_CODE_BASE_CAPABILITIES, ...snapshotCapabilities(events)];
}

export interface ClaudeCodeTranslateOptions {
  /** Wins over the `sessionId` the records carry. */
  sessionId?: string;
  /** Session file path, whose name is the fallback id when neither `sessionId` nor the records name one. */
  path?: string;
  /** The lane of records from a subagent file whose records carry no `agentId`. */
  agentForFile?: (file: string) => string | undefined;
  agentMeta?: ReadonlyMap<string, ClaudeCodeAgentMeta>;
}
export interface ClaudeCodeSessionMeta {
  sessionId?: string;
  title?: string;
  titleExplicit: boolean;
  cwd?: string;
  agentVersion?: string;
  startedAt?: number;
  endedAt?: number;
}
export interface RecordStepTarget {
  readonly events: TranscriptEvent[];
  readonly skipped: SkippedRecord[];
  readonly requests: Map<string, TranscriptEventOf<"request">>;
  readonly usedIds: Set<string>;
  readonly requestIds: Set<string>;
  readonly parentOf: Map<string, string | undefined>;
  readonly parsed: Map<TranscriptEvent, ClaudeCodeRecordValue>;
  readonly meta: ClaudeCodeSessionMeta;
  readonly isUsed: (id: string) => boolean;
  readonly isRequestId: (id: string) => boolean;
}
export interface InitialTranslationOutput {
  parsed: ParsedTranscript;
  target: RecordStepTarget;
  emittedEventIds: Set<string>;
  parentWalkVisited: Set<string>;
}

export function nextFreeIdWith(isUsed: (id: string) => boolean, base: string): string {
  let candidate = base;
  for (let serial = 1; isUsed(candidate); serial += 1) {
    candidate = `${base}:${serial}`;
  }
  return candidate;
}

/** One `request` event per request key at its first record; later records update model, finish reason, and usage. */
function mergeRequest(
  target: RecordStepTarget,
  rec: ClaudeCodeRecordValue,
  record: SourcedRecord,
  ts: number,
  agentId: string | undefined,
  requestId: string
): void {
  let event = target.requests.get(requestId);
  if (!event) {
    const id = nextFreeIdWith(target.isUsed, `request:${requestId}`);
    target.usedIds.add(id);
    target.requestIds.add(id);
    event = baseEvent(record, "request", {}, { id, ts, agentId, requestId });
    target.requests.set(requestId, event);
    target.events.push(event);
    target.parsed.set(event, rec);
  }
  const message = rec.message;
  Object.assign(
    event.payload,
    definedFields({
      usage: claudeCodeRequestUsage(event.payload.usage, claudeCodeUsageOf(message?.usage)),
      model: message?.model || undefined,
      responseId: message?.id || undefined,
      finishReason: message?.stop_reason || undefined
    })
  );
}

/** Points `parentId` at the nearest emitted ancestor event, or removes it if none exists. */
export function resolveParents(
  events: readonly TranscriptEvent[],
  hasId: (id: string) => boolean,
  getParent: (id: string) => string | undefined,
  visited?: Set<string>
): void {
  for (const event of events) {
    let parent = event.parentId;
    const seen = new Set<string>();
    while (parent !== undefined && !hasId(parent) && !seen.has(parent)) {
      seen.add(parent);
      visited?.add(parent);
      parent = getParent(parent);
    }
    if (parent !== undefined && hasId(parent)) {
      event.parentId = parent;
    } else {
      delete event.parentId;
    }
  }
}

function preservedUuids(
  events: readonly TranscriptEvent[],
  compaction: TranscriptEvent,
  parsed: ReadonlyMap<TranscriptEvent, ClaudeCodeRecordValue>
): Set<string> | undefined {
  const segment = parsed.get(compaction)?.compactMetadata?.preservedSegment;
  if (!segment?.headUuid || !segment.tailUuid) {
    return undefined;
  }
  const keep = new Set<string>();
  let started = false;
  for (const event of events) {
    if (event === compaction) {
      break;
    }
    const uuid = parsed.get(event)?.uuid;
    started ||= uuid === segment.headUuid;
    if (started && uuid) {
      keep.add(uuid);
      if (uuid === segment.tailUuid) {
        break;
      }
    }
  }
  return keep;
}

export function shadowRemoved(
  events: readonly TranscriptEvent[],
  parsed: ReadonlyMap<TranscriptEvent, ClaudeCodeRecordValue>
): void {
  for (const compaction of events) {
    if (compaction.kind !== "compaction") {
      continue;
    }
    const keep = preservedUuids(events, compaction, parsed);
    // A prompt snapshot is not conversation: a compaction does not remove it.
    shadowBefore(events, compaction, (event) => {
      if (promptSnapshot(event)) {
        return true;
      }
      const uuid = parsed.get(event)?.uuid;
      return keep !== undefined && uuid !== undefined && keep.has(uuid);
    });
  }
}

export function buildSubagentLane(
  id: string,
  meta: ClaudeCodeAgentMeta | undefined,
  spawn: { readonly id: string; readonly agentId?: string } | undefined
): Lane {
  return definedFields({
    id,
    parentId: meta?.parentAgentId ?? spawn?.agentId ?? MAIN_LANE_ID,
    spawnEventId: spawn?.id,
    title: meta?.title
  });
}

function agentLanes(
  events: readonly TranscriptEvent[],
  metas: ReadonlyMap<string, ClaudeCodeAgentMeta> | undefined,
  parsed: ReadonlyMap<TranscriptEvent, ClaudeCodeRecordValue>
): Lane[] {
  const calls = new Map<string, TranscriptEvent>();
  const spawnCall = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "tool_call" && event.payload.callId) {
      calls.set(event.payload.callId, event);
    }
    const spawned = parsed.get(event)?.toolUseResult?.agentId;
    if (event.kind === "tool_result" && event.payload.callId && spawned && !spawnCall.has(spawned)) {
      spawnCall.set(spawned, event.payload.callId);
    }
  }
  const agents: Lane[] = [{ id: MAIN_LANE_ID }];
  const seen = new Set<string>([MAIN_LANE_ID]);
  for (const event of events) {
    const id = event.agentId;
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const meta = metas?.get(id);
    agents.push(buildSubagentLane(id, meta, calls.get(meta?.toolUseId ?? spawnCall.get(id) ?? "")));
  }
  return agents;
}

type ClassifiedRecord = Exclude<ReturnType<typeof classifyClaudeCodeRecord>, { generationError: true }>;

export function parseAndClassifyClaudeCodeRecord(
  record: SourcedRecord
): Result<{ readonly rec: ClaudeCodeRecordValue; readonly classified: ClassifiedRecord }, UnknownFormatGeneration> {
  const rec = parseClaudeCodeRecord(record.value);
  const classified = rec ? classifyClaudeCodeRecord(rec) : undefined;
  return !rec || !classified || classified.generationError
    ? err(unknownFormatGeneration(AGENT, record))
    : ok({ rec, classified });
}

function applyClaudeCodeMetaAndTitle(
  meta: ClaudeCodeSessionMeta,
  rec: ClaudeCodeRecordValue,
  ts: number,
  classified: ClassifiedRecord,
  agentId: string | undefined
): void {
  meta.startedAt = meta.startedAt === undefined ? ts : Math.min(meta.startedAt, ts);
  meta.endedAt = meta.endedAt === undefined ? ts : Math.max(meta.endedAt, ts);
  meta.sessionId ||= rec.sessionId;
  meta.cwd ||= rec.cwd;
  meta.agentVersion ||= claudeCodeRecordVersion(rec.version);
  // A prompt titles the session only from the main lane; explicit titles do so from anywhere.
  const canFallbackTitle = !meta.titleExplicit && !meta.title;
  if (classified.promptTitle && !agentId && canFallbackTitle) {
    meta.title = classified.promptTitle.slice(0, 80);
  }
  const title = classified.title;
  if (title?.text && (title.explicit || canFallbackTitle)) {
    meta.title = title.explicit ? title.text : title.text.slice(0, 80);
    meta.titleExplicit ||= title.explicit;
  }
}

function emitClassifiedEvents(
  target: RecordStepTarget,
  record: SourcedRecord,
  rec: ClaudeCodeRecordValue,
  ts: number,
  classified: ClassifiedRecord,
  agentId: string | undefined,
  beforeEmit?: (id: string, kind: TranscriptEvent["kind"], agentId: string | undefined) => boolean
): boolean {
  for (let part = 0; part < classified.events.length; part += 1) {
    const eventPart = classified.events[part]!;
    let id = rec.uuid ? (part === 0 ? rec.uuid : `${rec.uuid}:${part}`) : lineId(record, part);
    if (target.isRequestId(id)) {
      id = nextFreeIdWith(target.isUsed, lineId(record, part));
    }
    if (beforeEmit && !beforeEmit(id, eventPart.kind, agentId)) {
      return false;
    }
    target.usedIds.add(id);
    const meta = { id, ts, agentId, parentId: rec.parentUuid, requestId: classified.requestKey };
    const event = baseEvent(record, eventPart.kind, eventPart.payload, meta);
    target.events.push(event);
    target.parsed.set(event, rec);
  }
  return true;
}

/** Processes one stamped record into `target`; returns `ok(false)` when an incremental hook requests a reset. */
export function processClaudeCodeRecord(
  target: RecordStepTarget,
  record: SourcedRecord,
  ts: number,
  options: ClaudeCodeTranslateOptions,
  hooks: {
    readonly beforeRecord?: (uuid: string | undefined) => boolean;
    readonly handleRequest?: (requestKey: string, rec: ClaudeCodeRecordValue) => "merge" | "skip" | "reset";
    readonly beforeEmit?: (id: string, kind: TranscriptEvent["kind"], agentId: string | undefined) => boolean;
  } = {}
): Result<boolean, UnknownFormatGeneration> {
  const parsedRecord = parseAndClassifyClaudeCodeRecord(record);
  if (!parsedRecord.ok) {
    return parsedRecord;
  }
  const { rec, classified } = parsedRecord.value;
  const uuid = rec.uuid;
  if (hooks.beforeRecord && !hooks.beforeRecord(uuid)) {
    return ok(false);
  }
  const agentId = claudeCodeLaneOf(rec, record.file, options.agentForFile);
  applyClaudeCodeMetaAndTitle(target.meta, rec, ts, classified, agentId);
  if (uuid) {
    target.parentOf.set(uuid, rec.parentUuid);
  }
  if (classified.requestKey !== undefined) {
    const action = hooks.handleRequest?.(classified.requestKey, rec) ?? "merge";
    if (action === "reset") {
      return ok(false);
    }
    if (action === "merge") {
      mergeRequest(target, rec, record, ts, agentId, classified.requestKey);
    }
  }
  if (classified.skip !== undefined) {
    skipRecord(target.skipped, record, classified.skip);
  }
  return ok(emitClassifiedEvents(target, record, rec, ts, classified, agentId, hooks.beforeEmit));
}

export function createRecordStepTarget(
  meta: ClaudeCodeSessionMeta,
  priorUsed?: ReadonlySet<string>,
  priorRequests?: ReadonlySet<string>
): RecordStepTarget {
  const usedIds = new Set<string>();
  const requestIds = new Set<string>();
  return {
    events: [],
    skipped: [],
    requests: new Map(),
    usedIds,
    requestIds,
    parentOf: new Map(),
    parsed: new Map(),
    meta,
    isUsed: (id) => (priorUsed?.has(id) ?? false) || usedIds.has(id),
    isRequestId: (id) => (priorRequests?.has(id) ?? false) || requestIds.has(id)
  };
}

export function runInitialTranslation(
  stamped: readonly StampedRecord[],
  options: ClaudeCodeTranslateOptions,
  track: boolean
): Result<InitialTranslationOutput, UnknownFormatGeneration> {
  const meta: ClaudeCodeSessionMeta = { titleExplicit: false, ...definedFields({ sessionId: options.sessionId }) };
  const target = createRecordStepTarget(meta);
  for (const { record, ts } of stamped) {
    const step = processClaudeCodeRecord(target, record, ts, options);
    if (!step.ok) {
      return step;
    }
  }
  const emittedEventIds = new Set(target.events.map((event) => event.id));
  const parentWalkVisited = new Set<string>();
  resolveParents(
    target.events,
    (id) => emittedEventIds.has(id),
    (id) => target.parentOf.get(id),
    track ? parentWalkVisited : undefined
  );
  shadowRemoved(target.events, target.parsed);
  markOrphanToolResults(target.events);
  assignSeq(target.events);
  const fallbackId = options.path === undefined ? "unknown" : claudeCodeSessionStem(options.path) || "unknown";
  const agents = agentLanes(target.events, options.agentMeta, target.parsed);
  const session: TranscriptSession = definedFields({
    id: meta.sessionId ?? fallbackId,
    title: meta.title || undefined,
    cwd: meta.cwd || undefined,
    startedAt: meta.startedAt,
    endedAt: meta.endedAt
  });
  applySnapshots(target.events, agents, session);
  const parsed: ParsedTranscript = {
    events: target.events,
    skipped: target.skipped,
    session,
    agents,
    ...definedFields({ agentVersion: meta.agentVersion })
  };
  return ok({ parsed, target, emittedEventIds, parentWalkVisited });
}

/**
 * Translates Claude Code records merged across files in time order (`mergeByTime`). Event ids are record `uuid`s,
 * with `:<part>` for later content blocks of one record.
 */
export function translateClaudeCodeRecords(
  stamped: readonly StampedRecord[],
  options: ClaudeCodeTranslateOptions = {}
): Result<ParsedTranscript, UnknownFormatGeneration> {
  const result = runInitialTranslation(stamped, options, false);
  return result.ok ? ok(result.value.parsed) : result;
}
