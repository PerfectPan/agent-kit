import { CLAUDE_CODE_ID } from "../facts.js";
import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";

import {
  assignSeq,
  baseEvent,
  type Capability,
  type Lane,
  lineId,
  MAIN_LANE_ID,
  markOrphanToolResults,
  type ParsedTranscript,
  promptSnapshot,
  shadowBefore,
  type SkippedRecord,
  skipRecord,
  type SourcedRecord,
  type StampedRecord,
  type TranscriptEvent,
  type TranscriptEventOf,
  type TranscriptSession,
  type UnknownFormatGeneration,
  unknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";
import { type ClaudeCodeRecordValue, claudeCodeRecordVersion, parseClaudeCodeRecord } from "../records/record.js";
import { type ClaudeCodeAgentMeta, claudeCodeSessionStem } from "../layout.js";
import { applySnapshots, snapshotCapabilities } from "./prompt-snapshot.js";
import { claudeCodeRequestUsage, claudeCodeUsageOf } from "../records/usage.js";
import { claudeCodeLaneOf, classifyClaudeCodeRecord } from "./classify.js";

const AGENT = CLAUDE_CODE_ID;

/** Recorded by every Claude Code session. */
export const CLAUDE_CODE_BASE_CAPABILITIES: readonly Capability[] = [
  "requests",
  "usage",
  "durations",
  "reasoning",
  "compaction",
  "compactionTokens",
  "subagents",
  "hooks"
];

/**
 * Everything a Claude Code transcript can list. `systemPrompt` and `toolSchemas` come from `prompt_snapshot`
 * attachments (2.1.268 and later), so a transcript lists them only when its files contain such a snapshot.
 */
export const CLAUDE_CODE_CAPABILITIES: readonly Capability[] = [
  ...CLAUDE_CODE_BASE_CAPABILITIES,
  "systemPrompt",
  "toolSchemas"
];

/** The capabilities one translated transcript shows. */
export function claudeCodeCapabilities(events: readonly TranscriptEvent[]): Capability[] {
  return [...CLAUDE_CODE_BASE_CAPABILITIES, ...snapshotCapabilities(events)];
}

export interface ClaudeCodeTranslateOptions {
  /** Wins over the `sessionId` the records carry. */
  sessionId?: string;
  /**
   * The session file's path, whose name is the session's fallback id when neither this option nor the records name
   * one.
   */
  path?: string;
  /** The lane of records from a subagent file whose records carry no `agentId`. */
  agentForFile?: (file: string) => string | undefined;
  agentMeta?: ReadonlyMap<string, ClaudeCodeAgentMeta>;
}

export function eventId(uuid: string | undefined, record: SourcedRecord, part: number): string {
  if (!uuid) {
    return lineId(record, part);
  }
  return part === 0 ? uuid : `${uuid}:${part}`;
}

export function nextFreeIdWith(isUsed: (id: string) => boolean, base: string): string {
  let candidate = base;
  for (let serial = 1; isUsed(candidate); serial += 1) {
    candidate = `${base}:${serial}`;
  }
  return candidate;
}

/**
 * One `request` event per request key (`claudeCodeRequestKey`), at its first record: Claude Code writes one record per
 * content block, and a request's records may interleave with another's. Later records update its model and finish
 * reason, and its usage by `claudeCodeRequestUsage`. The request keeps `request:<requestId>` only while no emitted
 * event holds that id, else the first free serial of it; records may carry any uuid, so the check at emission — not
 * the `request:` pattern — is what keeps ids unique.
 */
export function mergeRequest(
  requests: Map<string, TranscriptEventOf<"request">>,
  events: TranscriptEvent[],
  parsed: Map<TranscriptEvent, ClaudeCodeRecordValue>,
  rec: ClaudeCodeRecordValue,
  record: SourcedRecord,
  ts: number,
  agentId: string | undefined,
  requestId: string,
  isUsed: (id: string) => boolean,
  markUsed: (id: string) => void,
  markRequestId: (id: string) => void
): void {
  let event = requests.get(requestId);
  if (!event) {
    const id = nextFreeIdWith(isUsed, `request:${requestId}`);
    markUsed(id);
    markRequestId(id);
    event = baseEvent(record, "request", {}, { id, ts, agentId, requestId });
    requests.set(requestId, event);
    events.push(event);
    parsed.set(event, rec);
  }
  const message = rec.message;
  const usage = claudeCodeRequestUsage(event.payload.usage, claudeCodeUsageOf(message?.usage));
  if (usage) {
    event.payload.usage = usage;
  }
  const model = message?.model;
  if (model) {
    event.payload.model = model;
  }
  const responseId = message?.id;
  if (responseId) {
    event.payload.responseId = responseId;
  }
  const finishReason = message?.stop_reason;
  if (finishReason) {
    event.payload.finishReason = finishReason;
  }
}

/**
 * Points `parentId` at an event. A record's `parentUuid` can name a record that became no event (a skipped
 * attachment, say); the event then takes the nearest ancestor that is an event, or no parent.
 */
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
    if (parent === undefined || !hasId(parent)) {
      delete event.parentId;
    } else {
      event.parentId = parent;
    }
  }
}

/** Record uuids from `compactMetadata.preservedSegment.headUuid` to `tailUuid`, which the compaction kept. */
function preservedUuids(
  events: readonly TranscriptEvent[],
  compaction: TranscriptEvent,
  parsed: ReadonlyMap<TranscriptEvent, ClaudeCodeRecordValue>
): Set<string> | undefined {
  const segment = parsed.get(compaction)?.compactMetadata?.preservedSegment;
  const head = segment?.headUuid;
  const tail = segment?.tailUuid;
  if (!head || !tail) {
    return undefined;
  }
  const keep = new Set<string>();
  let started = false;
  for (const event of events) {
    if (event === compaction) {
      break;
    }
    const uuid = parsed.get(event)?.uuid;
    if (!uuid) {
      continue;
    }
    started ||= uuid === head;
    if (started) {
      keep.add(uuid);
      if (uuid === tail) {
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

/**
 * One lane per agent id. The spawning tool call comes from the meta file's `toolUseId`, else from the tool result
 * whose `toolUseResult.agentId` names the agent; a lane with neither has no `spawnEventId`.
 */
export interface ClaudeCodeSessionMeta {
  sessionId: string | undefined;
  title: string | undefined;
  titleExplicit: boolean;
  cwd: string | undefined;
  agentVersion: string | undefined;
  startedAt: number | undefined;
  endedAt: number | undefined;
}

export function rememberClaudeCodeTitle(
  meta: Pick<ClaudeCodeSessionMeta, "title" | "titleExplicit">,
  text: string | undefined,
  explicit = false
): void {
  if (!text) {
    return;
  }
  if (explicit) {
    meta.title = text;
    meta.titleExplicit = true;
  } else if (!meta.titleExplicit && !meta.title) {
    meta.title = text.slice(0, 80);
  }
}

export function updateClaudeCodeSessionMeta(meta: ClaudeCodeSessionMeta, rec: ClaudeCodeRecordValue, ts: number): void {
  if (meta.startedAt === undefined || ts < meta.startedAt) {
    meta.startedAt = ts;
  }
  if (meta.endedAt === undefined || ts > meta.endedAt) {
    meta.endedAt = ts;
  }
  meta.sessionId ||= rec.sessionId;
  meta.cwd ||= rec.cwd;
  meta.agentVersion ||= claudeCodeRecordVersion(rec.version);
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
    const spawn = calls.get(meta?.toolUseId ?? spawnCall.get(id) ?? "");
    agents.push(buildSubagentLane(id, meta, spawn));
  }
  return agents;
}

export interface InitialTranslationOutput {
  parsed: ParsedTranscript;
  events: TranscriptEvent[];
  requests: Map<string, TranscriptEventOf<"request">>;
  usedIds: Set<string>;
  requestIds: Set<string>;
  emittedEventIds: Set<string>;
  parentOf: Map<string, string | undefined>;
  parentWalkVisited: Set<string>;
  parsedByEvent: Map<TranscriptEvent, ClaudeCodeRecordValue>;
  meta: ClaudeCodeSessionMeta;
}

export function parseAndClassifyClaudeCodeRecord(record: SourcedRecord): Result<
  {
    readonly rec: ClaudeCodeRecordValue;
    readonly classified: Exclude<ReturnType<typeof classifyClaudeCodeRecord>, { generationError: true }>;
  },
  UnknownFormatGeneration
> {
  const rec = parseClaudeCodeRecord(record.value);
  if (!rec) {
    return err(unknownFormatGeneration(AGENT, record));
  }
  const classified = classifyClaudeCodeRecord(rec);
  if (classified.generationError) {
    return err(unknownFormatGeneration(AGENT, record));
  }
  return ok({ rec, classified });
}

export function runInitialTranslation(
  stamped: readonly StampedRecord[],
  options: ClaudeCodeTranslateOptions,
  track: boolean
): Result<InitialTranslationOutput, UnknownFormatGeneration> {
  const events: TranscriptEvent[] = [];
  const skipped: SkippedRecord[] = [];
  const requests = new Map<string, TranscriptEventOf<"request">>();
  const usedIds = new Set<string>();
  const requestIds = new Set<string>();
  const parentOf = new Map<string, string | undefined>();
  const parsed = new Map<TranscriptEvent, ClaudeCodeRecordValue>();
  const meta: ClaudeCodeSessionMeta = {
    sessionId: options.sessionId,
    title: undefined,
    titleExplicit: false,
    cwd: undefined,
    agentVersion: undefined,
    startedAt: undefined,
    endedAt: undefined
  };

  for (const { record, ts } of stamped) {
    const parsedRecord = parseAndClassifyClaudeCodeRecord(record);
    if (!parsedRecord.ok) {
      return parsedRecord;
    }
    const { rec, classified } = parsedRecord.value;
    const uuid = rec.uuid;
    updateClaudeCodeSessionMeta(meta, rec, ts);
    const agentId = claudeCodeLaneOf(rec, record.file, options.agentForFile);
    const parentId = rec.parentUuid;
    if (uuid) {
      parentOf.set(uuid, parentId);
    }
    if (classified.requestKey !== undefined) {
      mergeRequest(
        requests,
        events,
        parsed,
        rec,
        record,
        ts,
        agentId,
        classified.requestKey,
        (id) => usedIds.has(id),
        (id) => usedIds.add(id),
        (id) => requestIds.add(id)
      );
    }
    // A prompt titles the session only from the main lane; explicit titles do so from anywhere.
    if (classified.promptTitle !== undefined && !agentId) {
      rememberClaudeCodeTitle(meta, classified.promptTitle);
    }
    if (classified.title !== undefined) {
      rememberClaudeCodeTitle(meta, classified.title.text, classified.title.explicit);
    }
    if (classified.skip !== undefined) {
      skipRecord(skipped, record, classified.skip);
    }
    classified.events.forEach((eventPart, part) => {
      let id = eventId(uuid, record, part);
      // A record uuid that a request event already holds moves to the record's line id, first free serial; a uuid
      // two records share keeps the id both name, which the collision issue leaves as today's behavior.
      if (requestIds.has(id)) {
        id = nextFreeIdWith((candidate) => usedIds.has(candidate), lineId(record, part));
      }
      usedIds.add(id);
      const event = baseEvent(record, eventPart.kind, eventPart.payload, {
        id,
        ts,
        agentId,
        parentId,
        requestId: classified.requestKey
      });
      events.push(event);
      parsed.set(event, rec);
    });
  }

  const emittedEventIds = new Set(events.map((event) => event.id));
  const parentWalkVisited = new Set<string>();
  resolveParents(
    events,
    (id) => emittedEventIds.has(id),
    (id) => parentOf.get(id),
    track ? parentWalkVisited : undefined
  );
  shadowRemoved(events, parsed);
  markOrphanToolResults(events);
  assignSeq(events);

  const fallbackId = options.path === undefined ? "unknown" : claudeCodeSessionStem(options.path) || "unknown";
  const agents = agentLanes(events, options.agentMeta, parsed);
  const session: TranscriptSession = definedFields({
    id: meta.sessionId ?? fallbackId,
    title: meta.title || undefined,
    cwd: meta.cwd || undefined,
    startedAt: meta.startedAt,
    endedAt: meta.endedAt
  });
  applySnapshots(events, agents, session);

  return ok({
    parsed: { events, skipped, session, agents, ...(meta.agentVersion ? { agentVersion: meta.agentVersion } : {}) },
    events,
    requests,
    usedIds,
    requestIds,
    emittedEventIds,
    parentOf,
    parentWalkVisited,
    parsedByEvent: parsed,
    meta
  });
}

/**
 * Translates Claude Code records, already merged across the session's files in time order (`mergeByTime`), into
 * transcript events. Event ids are record `uuid`s, with `:<part>` for the later content blocks of one record.
 */
export function translateClaudeCodeRecords(
  stamped: readonly StampedRecord[],
  options: ClaudeCodeTranslateOptions = {}
): Result<ParsedTranscript, UnknownFormatGeneration> {
  const result = runInitialTranslation(stamped, options, false);
  return result.ok ? ok(result.value.parsed) : result;
}
