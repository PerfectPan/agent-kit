import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptAppend,
  type Capability,
  type FileCheckpoint,
  type JsonlReadPosition,
  type Lane,
  type SessionPlatform,
  type SessionRef,
  type SkippedRecord,
  type SourcedRecord,
  type TranscriptEvent,
  type TranscriptSession,
  detectEventCapabilities,
  sameFileIdentity
} from "@rivus/agent-kit-sessions/spi";

import { DSH_ID } from "../../facts.js";
import { resolveDshChildPath } from "../../layout.js";
import { dshEventOf, dshHeaderOf } from "../../records.js";
import type { DshTranslationSnapshot } from "../events.js";
import { appendAll } from "../summarize.js";

/** Exact capability ordering produced by `dshCapabilities` (`detectEventCapabilities` followed by dsh extras). */
const CAPABILITY_ORDER: readonly Capability[] = [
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

export interface ChildFileStamp {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly identity: FileCheckpoint["identity"];
}

export interface UnavailableChild {
  readonly parentPath: string;
  readonly childId: string;
}

export interface DshIncrementalState {
  readonly path: string;
  readonly sessionId: string | undefined;
  readonly compressed: boolean;
  readonly mainCheckpoint: FileCheckpoint;
  readonly mainLastObservedSize: number;
  readonly decodedOffset: number;
  readonly nextLine: number;
  readonly frameEndedWithoutNewline: boolean;
  readonly plainPos: JsonlReadPosition;
  readonly plainDecodedOffset: number;
  readonly translation: DshTranslationSnapshot;
  readonly inheritedSeedEndIndex: number;
  readonly allSeedPrefix: boolean;
  readonly maxLine: number;
  readonly lastTime: number | undefined;
  readonly allTimeless: boolean;
  readonly seenToolCalls: ReadonlySet<string>;
  readonly eventCount: number;
  readonly hasMergedEvents: boolean;
  /** Maximum timestamp across all child-lane events after `finalizeTranscriptEvents`, when any child events exist. */
  readonly maxChildEventTs: number | undefined;
  /** Session `endedAt` recorded after the last merged full load (tracks `merged.at(-1).ts` for idle refreshes). */
  readonly mergedEndedAt: number | undefined;
  readonly capabilitySet: ReadonlySet<Capability>;
  readonly agents: readonly Lane[];
  readonly mainTranslateSkipped: readonly SkippedRecord[];
  readonly mainJsonSkipped: readonly SkippedRecord[];
  readonly trailingSkip: SkippedRecord | undefined;
  readonly childSkipped: readonly SkippedRecord[];
  readonly childFiles: readonly ChildFileStamp[];
  readonly unavailableChildren: readonly UnavailableChild[];
}

/**
 * Unforgeable registry mapping opaque adapter state tokens to internal snapshots, avoiding any runtime shape checks
 * or unsafe casts on `options.state`.
 */
const stateRegistry = new WeakMap<object, DshIncrementalState>();

export function issueToken(state: DshIncrementalState): object {
  const token = Object.freeze({});
  stateRegistry.set(token, state);
  return token;
}

export function lookupState(token: unknown, ref: SessionRef): DshIncrementalState | undefined {
  // WeakMap bookkeeping guard: non-object keys cannot exist in the private token registry.
  if (typeof token !== "object" || token === null) {
    return undefined;
  }
  const state = stateRegistry.get(token);
  if (state === undefined || state.path !== ref.path || state.sessionId !== ref.sessionId) {
    return undefined;
  }
  return state;
}

export function orderedCapabilities(set: ReadonlySet<Capability>): Capability[] {
  const out: Capability[] = [];
  for (const cap of CAPABILITY_ORDER) {
    if (set.has(cap)) {
      out.push(cap);
    }
  }
  return out;
}

export function addDeltaCapabilities(
  target: Set<Capability>,
  events: readonly TranscriptEvent[],
  snapshot: DshTranslationSnapshot
): void {
  for (const cap of detectEventCapabilities(events)) {
    target.add(cap);
  }
  if (events.some((event) => event.kind === "request" && event.payload.durationMs !== undefined)) {
    target.add("durations");
  }
  if (events.some((event) => event.kind === "hook")) {
    target.add("hooks");
  }
  if (snapshot.systemPrompt !== undefined) {
    target.add("systemPrompt");
  }
  if (snapshot.tools !== undefined) {
    target.add("toolSchemas");
  }
}

function buildSession(
  snapshot: DshTranslationSnapshot,
  fallbackId: string | undefined,
  hasMergedEvents: boolean,
  lastMergedEventTs: number | undefined
): TranscriptSession {
  const endedAt =
    hasMergedEvents && lastMergedEventTs !== undefined
      ? snapshot.endedAt === undefined
        ? lastMergedEventTs
        : Math.max(snapshot.endedAt, lastMergedEventTs)
      : snapshot.endedAt;
  return {
    ...definedFields({
      id: snapshot.header?.id ?? fallbackId ?? "unknown",
      title: snapshot.title,
      cwd: snapshot.header?.cwd,
      startedAt: snapshot.startedAt,
      endedAt
    }),
    ...definedFields({
      systemPrompt: snapshot.systemPrompt,
      tools: snapshot.tools === undefined ? undefined : [...snapshot.tools]
    })
  };
}

function combinedSkipped(state: DshIncrementalState): SkippedRecord[] {
  const out: SkippedRecord[] = [...state.mainTranslateSkipped, ...state.mainJsonSkipped];
  if (state.trailingSkip !== undefined) {
    out.push(state.trailingSkip);
  }
  appendAll(out, state.childSkipped);
  return out;
}

export function buildAppendUpdate(
  state: DshIncrementalState,
  events: TranscriptEvent[],
  fallbackId: string | undefined
): AdapterTranscriptAppend {
  return {
    kind: "append",
    agent: DSH_ID,
    session: buildSession(state.translation, fallbackId, state.hasMergedEvents, state.mergedEndedAt),
    capabilities: orderedCapabilities(state.capabilitySet),
    agents: state.agents.map((lane) => ({ ...lane })),
    events,
    skipped: combinedSkipped(state),
    state: issueToken(state)
  };
}

export function isLeadingSeedPrefix(records: readonly SourcedRecord[], inheritedSeedEndIndex: number): boolean {
  const first = records[0];
  if (first === undefined) {
    return false;
  }
  const header = dshHeaderOf(first.value);
  if (header?.isSeeded !== true || header.createdAt === undefined) {
    return false;
  }
  if (inheritedSeedEndIndex !== records.length - 1) {
    return false;
  }
  for (let i = 1; i < records.length; i += 1) {
    const event = dshEventOf(records[i]?.value);
    if (event?.type === "session/end-seed") {
      return false;
    }
  }
  return true;
}

export async function verifyChildrenUnchanged(
  platform: SessionPlatform,
  state: DshIncrementalState,
  signal: AbortSignal | undefined
): Promise<boolean> {
  try {
    for (const child of state.childFiles) {
      signal?.throwIfAborted();
      const stat = await platform.fs.stat(child.path, { followSymlinks: true });
      if (
        stat?.kind !== "file" ||
        stat.size !== child.size ||
        stat.mtimeMs !== child.mtimeMs ||
        !sameFileIdentity(child.identity, stat.identity)
      ) {
        return false;
      }
    }
    for (const missing of state.unavailableChildren) {
      signal?.throwIfAborted();
      const resolved = await resolveDshChildPath(platform, missing.parentPath, missing.childId, signal);
      if (resolved !== undefined) {
        return false;
      }
    }
    return true;
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}
