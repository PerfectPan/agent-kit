import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptUpdate,
  advanceFileCheckpoint,
  catchSessionRead,
  checkpointFromBytes,
  createIncrementalStateStore,
  createTranscript,
  type FileCheckpoint,
  type IncrementalLoadOptions,
  type JsonlDeltaResult,
  type JsonlReadPosition,
  markOrphanToolResults,
  mergeByTime,
  readBytes,
  readJsonlDelta,
  readJsonlRecords,
  readProgress,
  type ReadProgress,
  type SessionPlatform,
  type SessionReadError,
  type SessionRef,
  type SkippedRecord,
  sourceOf,
  timedRecord,
  type TranscriptEvent,
  unknownFormatGeneration,
  verifyFileCheckpoint
} from "@rivus/agent-kit-sessions/spi";
import { CODEX_ID } from "../facts.js";
import {
  applyCodexSessionMeta,
  applySpawnLinks,
  buildCodexEvents,
  buildCodexSession,
  codexCapabilitiesFromFlags,
  type CodexSessionFields,
  type CodexTranslatedState,
  collectEventMetadata,
  collectSpawnData,
  shadowCompactions,
  translateCodexWithState
} from "./events.js";
import { createCodexTranslation } from "./translation.js";

const AGENT = CODEX_ID;
const INITIAL_POSITION: JsonlReadPosition = { offset: 0, line: 1, awaitingNewline: false };

type SessionFileStat = NonNullable<Awaited<ReturnType<SessionPlatform["fs"]["stat"]>>>;

interface CodexIncrementalState extends CodexTranslatedState {
  readonly path: string;
  readonly sessionId: string | undefined;
  readonly checkpoint: FileCheckpoint;
  readonly position: JsonlReadPosition;
  readonly lastObservedSize: number;
  readonly allTimeless: boolean;
  readonly lastTime: number | undefined;
  readonly translateSkipped: readonly SkippedRecord[];
  readonly jsonSkipped: readonly SkippedRecord[];
  readonly trailingSkip: SkippedRecord | undefined;
}

type DeltaStepResult =
  | { readonly status: "reset" }
  | { readonly status: "result"; readonly value: Result<AdapterTranscriptUpdate, SessionReadError> };

const stateStore = createIncrementalStateStore<CodexIncrementalState>();

function combineSkipped(
  translateSkipped: readonly SkippedRecord[],
  jsonSkipped: readonly SkippedRecord[],
  trailingSkip: SkippedRecord | undefined
): SkippedRecord[] {
  return trailingSkip === undefined
    ? [...translateSkipped, ...jsonSkipped]
    : [...translateSkipped, ...jsonSkipped, trailingSkip];
}

function buildAppendResponse(state: CodexIncrementalState, events: TranscriptEvent[]): AdapterTranscriptUpdate {
  const session = buildCodexSession(state.session, state.path);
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
    state: stateStore.save(state)
  };
}

function stepIncremental(
  previous: CodexIncrementalState,
  delta: Extract<JsonlDeltaResult, { readonly status: "ok" }>,
  stat: SessionFileStat,
  signal: AbortSignal | undefined
): DeltaStepResult {
  const observedSize = previous.checkpoint.offset + delta.rawBytes.byteLength;
  const nextCheckpoint = advanceFileCheckpoint(
    previous.checkpoint,
    delta.rawBytes,
    delta.position.offset,
    observedSize,
    stat.identity
  );
  const nextJsonSkipped = delta.skipped.length > 0 ? [...previous.jsonSkipped, ...delta.skipped] : previous.jsonSkipped;

  if (delta.records.length === 0) {
    return {
      status: "result",
      value: ok(
        buildAppendResponse(
          {
            ...previous,
            checkpoint: nextCheckpoint,
            position: delta.position,
            lastObservedSize: observedSize,
            jsonSkipped: nextJsonSkipped,
            trailingSkip: delta.trailingSkip
          },
          []
        )
      )
    };
  }

  const timed = delta.records.map(timedRecord);
  if (previous.allTimeless && timed.some((entry) => entry.time !== undefined)) {
    return { status: "reset" };
  }

  const baseEventCount = previous.translation.eventCount;
  const translation = createCodexTranslation({
    retain: true,
    initial: previous.translation,
    rejectRetroactive: true
  });
  const nextSession: CodexSessionFields = { ...previous.session };
  let lastTime = previous.lastTime;

  for (const entry of timed) {
    signal?.throwIfAborted();
    if (entry.time !== undefined) {
      lastTime = entry.time;
    }
    const ts = lastTime ?? 1;
    const outcome = translation.step(entry.record, ts, { replayed: false, justEnded: false });
    if (!outcome.ok) {
      return { status: "result", value: err(unknownFormatGeneration(AGENT, entry.record)) };
    }
    if (outcome.retroactive === true) {
      return { status: "reset" };
    }
    if (baseEventCount > 0 && outcome.parts.some((part) => part.kind === "compaction")) {
      return { status: "reset" };
    }
    applyCodexSessionMeta(nextSession, outcome, ts);
  }

  const { events: newEvents, emitted } = buildCodexEvents(translation.parts);
  if (baseEventCount === 0 && newEvents.some((event) => event.kind === "compaction")) {
    shadowCompactions(newEvents, emitted);
  }

  const nextSpawnCalls = new Map(previous.spawnCalls);
  const nextSpawnCandidates = [...previous.spawnCandidates];
  collectSpawnData(newEvents, emitted, nextSpawnCalls, nextSpawnCandidates);

  const nextFlags = { ...previous.flags };
  collectEventMetadata(newEvents, nextSession, nextFlags);

  const nextSeenToolCalls = new Set(previous.seenToolCalls);
  markOrphanToolResults(newEvents, nextSeenToolCalls);
  for (let index = 0; index < newEvents.length; index += 1) {
    newEvents[index]!.seq = baseEventCount + index;
  }

  const nextTranslateSkipped =
    translation.skipped.length > 0
      ? [
          ...previous.translateSkipped,
          ...translation.skipped.map(({ reason, record }) => ({ reason, source: sourceOf(record) }))
        ]
      : previous.translateSkipped;

  const nextState: CodexIncrementalState = {
    path: previous.path,
    sessionId: previous.sessionId,
    checkpoint: nextCheckpoint,
    position: delta.position,
    lastObservedSize: observedSize,
    forkDecided: previous.forkDecided,
    allTimeless: lastTime === undefined,
    lastTime,
    translation: translation.snapshot(),
    session: nextSession,
    flags: nextFlags,
    spawnCalls: nextSpawnCalls,
    spawnCandidates: nextSpawnCandidates,
    seenToolCalls: nextSeenToolCalls,
    translateSkipped: nextTranslateSkipped,
    jsonSkipped: nextJsonSkipped,
    trailingSkip: delta.trailingSkip
  };

  signal?.throwIfAborted();
  return { status: "result", value: ok(buildAppendResponse(nextState, newEvents)) };
}

function translateFullReset(
  ref: SessionRef,
  delta: Extract<JsonlDeltaResult, { readonly status: "ok" }>,
  tracking: { readonly checkpoint: FileCheckpoint; readonly observedSize: number } | undefined,
  signal: AbortSignal | undefined
): Result<AdapterTranscriptUpdate, SessionReadError> {
  const timed = delta.records.map(timedRecord);
  const lastTime = timed.findLast((entry) => entry.time !== undefined)?.time;
  const translated = translateCodexWithState(
    mergeByTime([timed]),
    definedFields({ sessionId: ref.sessionId, path: ref.path }),
    signal,
    tracking !== undefined
  );
  if (!translated.ok) {
    return translated;
  }
  const { parsed, capabilities, state: core } = translated.value;
  const skipped = combineSkipped(parsed.skipped, delta.skipped, delta.trailingSkip);
  const transcript = createTranscript(AGENT, capabilities, { ...parsed, skipped });

  signal?.throwIfAborted();
  if (tracking === undefined || core === undefined) {
    return ok({ kind: "reset", transcript, state: undefined });
  }
  const state: CodexIncrementalState = {
    path: ref.path,
    sessionId: ref.sessionId,
    checkpoint: tracking.checkpoint,
    position: delta.position,
    lastObservedSize: tracking.observedSize,
    forkDecided: core.forkDecided,
    allTimeless: lastTime === undefined,
    lastTime,
    translation: core.translation,
    session: core.session,
    flags: core.flags,
    spawnCalls: core.spawnCalls,
    spawnCandidates: core.spawnCandidates,
    seenToolCalls: core.seenToolCalls,
    translateSkipped: parsed.skipped,
    jsonSkipped: [...delta.skipped],
    trailingSkip: delta.trailingSkip
  };
  return ok({ kind: "reset", transcript, state: stateStore.save(state) });
}

async function fullReset(
  guarded: SessionPlatform,
  ref: SessionRef,
  options: IncrementalLoadOptions,
  progress: ReadProgress
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  options.signal?.throwIfAborted();
  const stat = await guarded.fs.stat(ref.path, { followSymlinks: true });
  if (stat === undefined) {
    return err({ _tag: "SessionNotFound", path: ref.path });
  }
  if (stat.kind !== "file") {
    await readBytes(guarded, ref.path, { start: 0 }, { signal: options.signal, progress });
  }
  const delta = await readJsonlDelta(guarded, ref.path, INITIAL_POSITION, stat.size, {
    signal: options.signal,
    progress
  });
  if (delta.status !== "ok") {
    const { records, skipped } = await readJsonlRecords(guarded, ref.path, { signal: options.signal, progress });
    const resetDelta: Extract<JsonlDeltaResult, { readonly status: "ok" }> = {
      status: "ok",
      records,
      skipped,
      trailingSkip: undefined,
      position: INITIAL_POSITION,
      rawBytes: new Uint8Array(0)
    };
    return translateFullReset(ref, resetDelta, undefined, options.signal);
  }

  const observedSize = delta.rawBytes.byteLength;
  const checkpoint = checkpointFromBytes(ref.path, delta.rawBytes, delta.position.offset, observedSize, stat.identity);
  return translateFullReset(ref, delta, { checkpoint, observedSize }, options.signal);
}

async function tryResume(
  guarded: SessionPlatform,
  ref: SessionRef,
  previous: CodexIncrementalState,
  signal: AbortSignal | undefined,
  progress: ReadProgress
): Promise<Result<AdapterTranscriptUpdate, SessionReadError> | undefined> {
  const check = await verifyFileCheckpoint(guarded, previous.checkpoint, { signal });
  if (check.status === "missing") {
    return err({ _tag: "SessionNotFound", path: ref.path });
  }
  if (check.status !== "ok" || check.stat.size < previous.lastObservedSize) {
    return undefined;
  }
  // Only short-circuit with zero reads when there are no uncommitted trailing bytes (torn line or trailing whitespace).
  if (check.stat.size === previous.checkpoint.offset) {
    signal?.throwIfAborted();
    return ok(buildAppendResponse(previous, []));
  }
  if (!previous.forkDecided) {
    return undefined;
  }
  const delta = await readJsonlDelta(guarded, ref.path, previous.position, check.stat.size, { signal, progress });
  if (delta.status !== "ok") {
    return undefined;
  }
  const stepped = stepIncremental(previous, delta, check.stat, signal);
  return stepped.status === "result" ? stepped.value : undefined;
}

/**
 * Loads a Codex rollout incrementally from an earlier private state token when possible, falling back cleanly to a
 * full `'reset'` whenever the file changed, a fork replay boundary is unsettled, timestamps backfill, or a newly
 * appended record retroactively touches earlier events.
 */
export function loadCodexIncremental(
  platform: SessionPlatform,
  ref: SessionRef,
  options: IncrementalLoadOptions = {}
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  return catchSessionRead(platform, ref.path, options.signal, async (guarded) => {
    const progress = readProgress(options.onProgress);
    const previous = stateStore.take(options.state, ref);
    if (previous !== undefined) {
      const resumed = await tryResume(guarded, ref, previous, options.signal, progress);
      if (resumed !== undefined) {
        return resumed;
      }
    }
    return fullReset(guarded, ref, options, progress);
  });
}
