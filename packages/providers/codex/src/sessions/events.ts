import { CODEX_ID } from "../facts.js";
import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  lenient,
  assignSeq,
  baseEvent,
  type Capability,
  type Lane,
  latestSnapshot,
  MAIN_LANE_ID,
  markOrphanToolResults,
  type ParsedTranscript,
  promptSnapshot,
  shadowBefore,
  snapshotHasTools,
  sourceOf,
  type StampedRecord,
  type TranscriptEvent,
  type TranscriptEventKind,
  type TranscriptSession,
  type UnknownFormatGeneration,
  unknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";
import { type CodexHistoryItemValue } from "../records/record.js";
import { codexSessionStem } from "../layout.js";
import { scanForkReplay } from "../records/fork-replay.js";
import { textFrom } from "./response-items.js";
import { type CodexPart, type CodexStep, type CodexTranslationState, createCodexTranslation } from "./translation.js";
import * as z from "zod/mini";

const AGENT = CODEX_ID;

/** Recorded by every rollout this adapter reads. */
const BASE_CAPABILITIES: readonly Capability[] = [
  "requests",
  "usage",
  "durations",
  "reasoning",
  "compaction",
  "subagents"
];

/** Everything a Codex transcript can list; optional entries appear only when the rollout records them. */
export const CODEX_CAPABILITIES: readonly Capability[] = [
  ...BASE_CAPABILITIES,
  "compactionTokens",
  "hooks",
  "systemPrompt",
  "toolSchemas"
];

export interface CodexCapabilityFlags {
  readonly hasToolSnapshot: boolean;
  readonly hasHooks: boolean;
  readonly hasCompactionTokens: boolean;
}

/** Computes a transcript's capabilities from session metadata and precomputed event flags. */
export function codexCapabilitiesFromFlags(session: TranscriptSession, flags: CodexCapabilityFlags): Capability[] {
  const seen = new Set<Capability>(BASE_CAPABILITIES);
  if (session.systemPrompt) {
    seen.add("systemPrompt");
  }
  if (session.tools !== undefined || flags.hasToolSnapshot) {
    seen.add("toolSchemas");
  }
  if (flags.hasHooks) {
    seen.add("hooks");
  }
  if (flags.hasCompactionTokens) {
    seen.add("compactionTokens");
  }
  return [...seen];
}

/** The capabilities one translated transcript shows. */
export function codexCapabilities(session: TranscriptSession, events: readonly TranscriptEvent[]): Capability[] {
  return codexCapabilitiesFromFlags(session, {
    hasToolSnapshot: latestSnapshot(events, snapshotHasTools) !== undefined,
    hasHooks: events.some((event) => event.kind === "hook"),
    hasCompactionTokens: events.some(
      (event) =>
        event.kind === "compaction" && (event.payload.preTokens !== undefined || event.payload.postTokens !== undefined)
    )
  });
}

/** What the translator keeps per event about the item that produced it, for the passes after the loop. */
export interface CodexItemInfo {
  ids: readonly string[];
  callId?: string;
  output?: unknown;
  text?: string;
  history?: (CodexHistoryItemValue | undefined)[];
}

export interface CodexSpawnCandidate {
  readonly callId: string;
  readonly agentId: string | undefined;
  readonly taskName: string | undefined;
}

export interface CodexTranslateOptions {
  /** Wins over the id the rollout records. */
  sessionId?: string;
  /** The rollout file's path, whose name is the session's fallback id when neither this option nor the rollout names one. */
  path?: string;
}

const HISTORY_KIND: Readonly<Record<string, TranscriptEventKind>> = {
  user: "user",
  assistant: "assistant",
  developer: "system"
};

const ITEM_KIND: Readonly<Record<string, TranscriptEventKind>> = {
  reasoning: "reasoning",
  function_call: "tool_call",
  custom_tool_call: "tool_call",
  web_search_call: "tool_call",
  tool_search_call: "tool_call",
  function_call_output: "tool_result",
  custom_tool_call_output: "tool_result",
  tool_search_output: "tool_result",
  agent_message: "system"
};

function itemKind(item: CodexHistoryItemValue): TranscriptEventKind | undefined {
  const type = item.type ?? "";
  return type === "message" ? HISTORY_KIND[item.role ?? ""] : ITEM_KIND[type];
}

/**
 * Events a `replacement_history` keeps. Each item keeps at most one unclaimed event (latest match).
 * Items matching an id seen earlier choose first so a role/text match never steals an id-matched event.
 */
function keptEvents(
  candidates: readonly TranscriptEvent[],
  items: readonly CodexHistoryItemValue[],
  carried: ReadonlySet<string>,
  emitted: ReadonlyMap<TranscriptEvent, CodexItemInfo>
): Set<TranscriptEvent> {
  const kept = new Set<TranscriptEvent>();
  const claim = (matches: (event: TranscriptEvent) => boolean): void => {
    const event = candidates.findLast((candidate) => !kept.has(candidate) && matches(candidate));
    if (event) {
      kept.add(event);
    }
  };
  const idOf = (item: CodexHistoryItemValue): string | undefined => {
    const id = item.id ?? item.call_id;
    return id && carried.has(id) ? id : undefined;
  };
  for (const item of items) {
    const id = idOf(item);
    const kind = itemKind(item);
    if (id) {
      claim((event) => (kind === undefined || event.kind === kind) && (emitted.get(event)?.ids ?? []).includes(id));
    }
  }
  for (const item of items) {
    const kind = itemKind(item);
    const text = textFrom(item.content);
    if (!idOf(item) && item.type === "message" && kind && text !== undefined) {
      claim((event) => event.kind === kind && emitted.get(event)?.text === text);
    }
  }
  return kept;
}

/** A `compacted` record removes the earlier events of its lane that its `replacement_history` does not keep. */
export function shadowCompactions(
  events: readonly TranscriptEvent[],
  emitted: ReadonlyMap<TranscriptEvent, CodexItemInfo>
): void {
  const carried = new Set<string>();
  for (const [index, event] of events.entries()) {
    if (event.kind === "compaction") {
      const history = emitted.get(event)?.history;
      const lane = event.agentId ?? "";
      const kept = history
        ? keptEvents(
            events.slice(0, index).filter((earlier) => (earlier.agentId ?? "") === lane && !earlier.shadowedBy),
            history.filter((item): item is CodexHistoryItemValue => item !== undefined),
            carried,
            emitted
          )
        : undefined;
      shadowBefore(events, event, kept ? (earlier) => kept.has(earlier) : undefined);
    }
    for (const id of emitted.get(event)?.ids ?? []) {
      carried.add(id);
    }
  }
}

const SpawnResult = z.looseObject({ agent_id: lenient(z.string()), task_name: lenient(z.string()) });
const SpawnOutput = z.union([SpawnResult, lenient(z.string())]);

function spawnResultOf(output: unknown): { readonly agent_id?: string; readonly task_name?: string } | undefined {
  const decoded = z.safeParse(SpawnOutput, output).data;
  if (decoded === undefined) {
    return undefined;
  }
  // A string member of the known union: the result's JSON text, which the schema cannot parse itself.
  if (typeof decoded === "string") {
    try {
      return z.safeParse(SpawnResult, JSON.parse(decoded)).data ?? undefined;
    } catch {
      return undefined;
    }
  }
  return decoded;
}

/** Collects `spawn_agent` calls and result candidates from translated events for subagent lane linking. */
export function collectSpawnData(
  events: readonly TranscriptEvent[],
  emitted: ReadonlyMap<TranscriptEvent, CodexItemInfo>,
  spawnCalls: Map<string, string>,
  spawnCandidates: CodexSpawnCandidate[]
): void {
  for (const event of events) {
    const info = emitted.get(event);
    if (info === undefined) {
      continue;
    }
    if (event.kind === "tool_call" && event.payload.name === "spawn_agent") {
      spawnCalls.set(info.callId ?? "", event.id);
    } else if (event.kind === "tool_result") {
      const result = spawnResultOf(info.output);
      if (result !== undefined && (result.agent_id !== undefined || result.task_name !== undefined)) {
        spawnCandidates.push({ callId: info.callId ?? "", agentId: result.agent_id, taskName: result.task_name });
      }
    }
  }
}

/** Links each subagent lane to the `spawn_agent` call whose result names it, returning fresh lane copies. */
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

/** Running session metadata extracted across records of one Codex rollout. */
export interface CodexSessionFields {
  sessionId: string | undefined;
  cwd: string | undefined;
  title: string | undefined;
  agentVersion: string | undefined;
  systemPrompt: string | undefined;
  seenMeta: boolean;
  startedAt: number | undefined;
  endedAt: number | undefined;
  tools: unknown[] | undefined;
}

/** Updates running `session.tools` and capability flags from a batch of translated events. */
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

/** Applies one stepped record's session metadata updates onto `fields`. */
export function applyCodexSessionMeta(fields: CodexSessionFields, outcome: CodexStep, ts: number): void {
  // A legacy header (no envelope) carries no event and no time the session keeps.
  if (outcome.envelope !== undefined) {
    fields.startedAt = Math.min(fields.startedAt ?? ts, ts);
    fields.endedAt = Math.max(fields.endedAt ?? ts, ts);
  }
  if (outcome.envelope === "session_meta") {
    // A forked or resumed rollout repeats earlier sessions' `session_meta`; the first one is this file's.
    fields.sessionId ??= outcome.payload.id ?? outcome.payload.session_id;
    fields.cwd ??= outcome.payload.cwd;
    fields.agentVersion ??= outcome.payload.cli_version;
    if (!fields.seenMeta) {
      fields.seenMeta = true;
      fields.systemPrompt = outcome.payload.base_instructions?.text;
    }
  }
  if (outcome.envelope === undefined && outcome.rec?.record_type === undefined) {
    // An older rollout's header names the session; a `record_type` marker names nothing.
    fields.sessionId ??= outcome.rec?.id;
  }
  if (!fields.title && outcome.titleCandidate !== undefined) {
    fields.title = outcome.titleCandidate.slice(0, 80);
  }
}

/** Builds a `TranscriptSession` snapshot from running Codex session fields and optional fallback path. */
export function buildCodexSession(fields: CodexSessionFields, path: string | undefined): TranscriptSession {
  return definedFields({
    id: fields.sessionId ?? (path === undefined ? undefined : codexSessionStem(path) || "unknown") ?? "unknown",
    title: fields.title || undefined,
    cwd: fields.cwd || undefined,
    startedAt: fields.startedAt,
    endedAt: fields.endedAt,
    systemPrompt: fields.systemPrompt || undefined,
    tools: fields.tools
  });
}

/** Materializes `TranscriptEvent`s and their side-channel item info from translated `CodexPart`s. */
export function buildCodexEvents(parts: readonly CodexPart[]): {
  events: TranscriptEvent[];
  emitted: Map<TranscriptEvent, CodexItemInfo>;
} {
  const emitted = new Map<TranscriptEvent, CodexItemInfo>();
  const events = parts.map((part) => {
    const event = baseEvent(part.record, part.kind, part.payload, {
      id: part.id,
      ts: part.ts,
      agentId: part.agentId,
      requestId: part.requestId
    });
    emitted.set(event, {
      ids: part.itemIds,
      callId: part.callId,
      output: part.output,
      text: part.text,
      history: part.history
    });
    return event;
  });
  return { events, emitted };
}

export interface CodexTranslatedState {
  readonly forkDecided: boolean;
  readonly translation: CodexTranslationState;
  readonly session: CodexSessionFields;
  readonly flags: CodexCapabilityFlags;
  readonly spawnCalls: ReadonlyMap<string, string>;
  readonly spawnCandidates: readonly CodexSpawnCandidate[];
  readonly seenToolCalls: ReadonlySet<string>;
}

export interface CodexTranslatedResult {
  readonly parsed: ParsedTranscript;
  readonly capabilities: Capability[];
  readonly state: CodexTranslatedState | undefined;
}

/**
 * Shared full-translation path for both `load` and incremental `reset`: runs fork replay detection, record dispatch,
 * compaction shadowing, subagent spawn linking, metadata/flag collection, orphan marking, and seq assignment.
 */
export function translateCodexWithState(
  stamped: readonly StampedRecord[],
  options: CodexTranslateOptions = {},
  signal?: AbortSignal,
  captureState = false
): Result<CodexTranslatedResult, UnknownFormatGeneration> {
  const translation = createCodexTranslation({ retain: true });
  const replay = scanForkReplay(stamped);
  const fields: CodexSessionFields = {
    sessionId: options.sessionId,
    cwd: undefined,
    title: undefined,
    agentVersion: undefined,
    systemPrompt: undefined,
    seenMeta: false,
    startedAt: undefined,
    endedAt: undefined,
    tools: undefined
  };

  for (const [index, { record, ts }] of stamped.entries()) {
    signal?.throwIfAborted();
    const outcome = translation.step(record, ts, { replayed: index < replay.end, justEnded: index === replay.end });
    if (!outcome.ok) {
      return err(unknownFormatGeneration(AGENT, record));
    }
    applyCodexSessionMeta(fields, outcome, ts);
  }

  const { events, emitted } = buildCodexEvents(translation.parts);
  shadowCompactions(events, emitted);

  const spawnCalls = new Map<string, string>();
  const spawnCandidates: CodexSpawnCandidate[] = [];
  collectSpawnData(events, emitted, spawnCalls, spawnCandidates);
  const agents = applySpawnLinks(translation.agents, translation.agentByPath, spawnCalls, spawnCandidates);

  const flags = { hasToolSnapshot: false, hasHooks: false, hasCompactionTokens: false };
  collectEventMetadata(events, fields, flags);

  const seenToolCalls = new Set<string>();
  markOrphanToolResults(events, seenToolCalls);
  assignSeq(events);

  const session = buildCodexSession(fields, options.path);
  const parsed: ParsedTranscript = {
    events,
    skipped: translation.skipped.map(({ reason, record }) => ({ reason, source: sourceOf(record) })),
    session,
    agents,
    ...definedFields({ agentVersion: fields.agentVersion || undefined })
  };
  const state = captureState
    ? {
        forkDecided: replay.decided,
        translation: translation.snapshot(),
        session: fields,
        flags,
        spawnCalls,
        spawnCandidates,
        seenToolCalls
      }
    : undefined;
  return ok({ parsed, capabilities: codexCapabilitiesFromFlags(session, flags), state });
}

/**
 * Translates one rollout's records, stamped in file order (`mergeByTime([records])`), into transcript events.
 */
export function translateCodexRecords(
  stamped: readonly StampedRecord[],
  options: CodexTranslateOptions = {}
): Result<ParsedTranscript, UnknownFormatGeneration> {
  const result = translateCodexWithState(stamped, options, undefined, false);
  return result.ok ? ok(result.value.parsed) : result;
}
