import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptUpdate,
  advanceFileCheckpoint,
  catchSessionRead,
  checkpointFromBytes,
  createTranscript,
  type FileCheckpoint,
  type IncrementalLoadOptions,
  type JsonlDeltaResult,
  type JsonlReadPosition,
  mergeByTime,
  readBytes,
  readJsonlDelta,
  readProgress,
  type ReadProgress,
  readSessionJsonl,
  type SessionPlatform,
  type SessionReadError,
  type SessionRef,
  sourceOf,
  timedRecord,
  unknownFormatGeneration,
  verifyFileCheckpoint
} from "@rivus/agent-kit-sessions/spi";
import { CODEX_ID } from "../facts.js";
import { FORK_REPLAY_START, stepForkReplay, trackForkReplayEnd } from "../records/fork-replay.js";
import { codexPayload, codexRecord } from "../records/record.js";
import {
  applyCodexSessionMeta,
  buildCodexSession,
  codexCapabilitiesFromFlags,
  emptyCodexSessionFields,
  shadowCompactions
} from "./events.js";
import {
  applyOrphanToolResults,
  applySpawnLinks,
  buildAppendResponse,
  buildEventsFromParts,
  cloneSessionFields,
  type CodexIncrementalState,
  type CodexSpawnCandidate,
  collectEventMetadata,
  combineSkipped,
  readState,
  recordSpawnData,
  saveState
} from "./incremental-state.js";
import { createCodexTranslation } from "./translation.js";

const AGENT = CODEX_ID;
const INITIAL_POSITION: JsonlReadPosition = { offset: 0, line: 1, awaitingNewline: false };

type SessionFileStat = NonNullable<Awaited<ReturnType<SessionPlatform["fs"]["stat"]>>>;

type DeltaStepResult =
  | { readonly status: "reset" }
  | { readonly status: "result"; readonly value: Result<AdapterTranscriptUpdate, SessionReadError> };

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
    const nextState: CodexIncrementalState = {
      ...previous,
      checkpoint: nextCheckpoint,
      position: delta.position,
      lastObservedSize: observedSize,
      jsonSkipped: nextJsonSkipped,
      trailingSkip: delta.trailingSkip
    };
    return { status: "result", value: ok(buildAppendResponse(nextState, [])) };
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
  const nextSession = cloneSessionFields(previous.session);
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

  const { events: newEvents, emitted } = buildEventsFromParts(translation.parts);
  if (baseEventCount === 0 && newEvents.some((event) => event.kind === "compaction")) {
    shadowCompactions(newEvents, emitted);
  }

  const nextSpawnCalls = new Map(previous.spawnCalls);
  const nextSpawnCandidates = [...previous.spawnCandidates];
  for (const event of newEvents) {
    const info = emitted.get(event);
    if (info !== undefined) {
      recordSpawnData(event, info, nextSpawnCalls, nextSpawnCandidates);
    }
  }

  const nextFlags = { ...previous.flags };
  collectEventMetadata(newEvents, nextSession, nextFlags);

  const nextSeenToolCalls = new Set(previous.seenToolCalls);
  applyOrphanToolResults(newEvents, nextSeenToolCalls);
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
    refPath: previous.refPath,
    refSessionId: previous.refSessionId,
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
  let lastTime: number | undefined;
  for (const entry of timed) {
    if (entry.time !== undefined) {
      lastTime = entry.time;
    }
  }
  const stamped = mergeByTime([timed]);

  let forkState = FORK_REPLAY_START;
  const forkEndTracker = trackForkReplayEnd();
  for (const [index, { record, ts }] of stamped.entries()) {
    const rec = codexRecord(record.value);
    const payload = codexPayload(rec?.payload);
    const forkStep = stepForkReplay(forkState, rec, payload, ts);
    forkEndTracker.step(forkStep, index);
    forkState = forkStep.state;
  }
  const forkEnd = forkEndTracker.end(stamped.length, forkState);
  const forkDecided = forkEndTracker.isDecided();

  const translation = createCodexTranslation({ retain: true });
  const sessionFields = emptyCodexSessionFields(ref.sessionId);

  for (const [index, { record, ts }] of stamped.entries()) {
    signal?.throwIfAborted();
    const outcome = translation.step(record, ts, { replayed: index < forkEnd, justEnded: index === forkEnd });
    if (!outcome.ok) {
      return err(unknownFormatGeneration(AGENT, record));
    }
    applyCodexSessionMeta(sessionFields, outcome, ts);
  }

  const { events, emitted } = buildEventsFromParts(translation.parts);
  shadowCompactions(events, emitted);

  const spawnCalls = new Map<string, string>();
  const spawnCandidates: CodexSpawnCandidate[] = [];
  for (const event of events) {
    const info = emitted.get(event);
    if (info !== undefined) {
      recordSpawnData(event, info, spawnCalls, spawnCandidates);
    }
  }
  const agents = applySpawnLinks(translation.agents, translation.agentByPath, spawnCalls, spawnCandidates);

  const flags = { hasToolSnapshot: false, hasHooks: false, hasCompactionTokens: false };
  collectEventMetadata(events, sessionFields, flags);

  const seenToolCalls = new Set<string>();
  applyOrphanToolResults(events, seenToolCalls);
  for (let index = 0; index < events.length; index += 1) {
    events[index]!.seq = index;
  }

  const translateSkipped = translation.skipped.map(({ reason, record }) => ({ reason, source: sourceOf(record) }));
  const skipped = combineSkipped(translateSkipped, delta.skipped, delta.trailingSkip);
  const session = buildCodexSession(sessionFields, ref.path);
  const capabilities = codexCapabilitiesFromFlags(session, flags);
  const transcript = createTranscript(AGENT, capabilities, {
    events,
    skipped,
    session,
    agents,
    ...definedFields({ agentVersion: sessionFields.agentVersion || undefined })
  });

  signal?.throwIfAborted();
  if (tracking === undefined) {
    return ok({ kind: "reset", transcript, state: undefined });
  }

  const state: CodexIncrementalState = {
    refPath: ref.path,
    refSessionId: ref.sessionId,
    checkpoint: tracking.checkpoint,
    position: delta.position,
    lastObservedSize: tracking.observedSize,
    forkDecided,
    allTimeless: lastTime === undefined,
    lastTime,
    translation: translation.snapshot(),
    session: sessionFields,
    flags,
    spawnCalls,
    spawnCandidates,
    seenToolCalls,
    translateSkipped,
    jsonSkipped: [...delta.skipped],
    trailingSkip: delta.trailingSkip
  };

  return ok({ kind: "reset", transcript, state: saveState(state) });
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
    const read = await readSessionJsonl(guarded, ref.path, options);
    if (!read.ok) {
      return read;
    }
    const { records, skipped } = read.value;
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
    const previous = readState(options.state, ref);
    if (previous !== undefined) {
      const resumed = await tryResume(guarded, ref, previous, options.signal, progress);
      if (resumed !== undefined) {
        return resumed;
      }
    }
    return fullReset(guarded, ref, options, progress);
  });
}
