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

const stateStore = createIncrementalStateStore<CodexIncrementalState>();
const combineSkipped = (
  a: readonly SkippedRecord[],
  b: readonly SkippedRecord[],
  tail: SkippedRecord | undefined
): SkippedRecord[] => (tail === undefined ? [...a, ...b] : [...a, ...b, tail]);

function buildAppendResponse(state: CodexIncrementalState, events: TranscriptEvent[]): AdapterTranscriptUpdate {
  const session = buildCodexSession(state.session, state.path);
  const { agents, agentByPath } = state.translation;
  return {
    kind: "append",
    agent: CODEX_ID,
    ...definedFields({ agentVersion: state.session.agentVersion || undefined }),
    session,
    capabilities: codexCapabilitiesFromFlags(session, state.flags),
    agents: applySpawnLinks(agents, agentByPath, state.spawnCalls, state.spawnCandidates),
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
): Result<AdapterTranscriptUpdate, SessionReadError> | undefined {
  const observedSize = previous.checkpoint.offset + delta.rawBytes.byteLength;
  const checkpoint = advanceFileCheckpoint(
    previous.checkpoint,
    delta.rawBytes,
    delta.position.offset,
    observedSize,
    stat.identity
  );
  const jsonSkipped = delta.skipped.length > 0 ? [...previous.jsonSkipped, ...delta.skipped] : previous.jsonSkipped;
  const fileState = {
    checkpoint,
    position: delta.position,
    lastObservedSize: observedSize,
    jsonSkipped,
    trailingSkip: delta.trailingSkip
  };
  if (delta.records.length === 0) {
    return ok(buildAppendResponse({ ...previous, ...fileState }, []));
  }

  const timed = delta.records.map(timedRecord);
  if (previous.allTimeless && timed.some((entry) => entry.time !== undefined)) {
    return undefined;
  }

  const baseEventCount = previous.translation.eventCount;
  const translation = createCodexTranslation({ retain: true, initial: previous.translation, rejectRetroactive: true });
  const session: CodexSessionFields = { ...previous.session };
  let lastTime = previous.lastTime;
  for (const entry of timed) {
    signal?.throwIfAborted();
    lastTime = entry.time ?? lastTime;
    const ts = lastTime ?? 1;
    const outcome = translation.step(entry.record, ts, { replayed: false, justEnded: false });
    if (!outcome.ok) {
      return err(unknownFormatGeneration(AGENT, entry.record));
    }
    if (outcome.retroactive === true || (baseEventCount > 0 && outcome.parts.some((p) => p.kind === "compaction"))) {
      return undefined;
    }
    applyCodexSessionMeta(session, outcome, ts);
  }

  const { events: newEvents, emitted } = buildCodexEvents(translation.parts);
  if (baseEventCount === 0 && newEvents.some((event) => event.kind === "compaction")) {
    shadowCompactions(newEvents, emitted);
  }
  const spawnCalls = new Map(previous.spawnCalls);
  const spawnCandidates = [...previous.spawnCandidates];
  collectSpawnData(newEvents, emitted, spawnCalls, spawnCandidates);
  const flags = { ...previous.flags };
  collectEventMetadata(newEvents, session, flags);
  const seenToolCalls = new Set(previous.seenToolCalls);
  markOrphanToolResults(newEvents, seenToolCalls);
  newEvents.forEach((event, index) => {
    event.seq = baseEventCount + index;
  });
  const addedSkipped = translation.skipped.map(({ reason, record }) => ({ reason, source: sourceOf(record) }));
  const translateSkipped =
    addedSkipped.length > 0 ? [...previous.translateSkipped, ...addedSkipped] : previous.translateSkipped;

  signal?.throwIfAborted();
  return ok(
    buildAppendResponse(
      {
        ...previous,
        ...fileState,
        allTimeless: lastTime === undefined,
        lastTime,
        translation: translation.snapshot(),
        session,
        flags,
        spawnCalls,
        spawnCandidates,
        seenToolCalls,
        translateSkipped
      },
      newEvents
    )
  );
}

async function fullReset(
  guarded: SessionPlatform,
  ref: SessionRef,
  options: IncrementalLoadOptions,
  progress: ReadProgress
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  const { signal } = options;
  signal?.throwIfAborted();
  const stat = await guarded.fs.stat(ref.path, { followSymlinks: true });
  if (stat === undefined) {
    return err({ _tag: "SessionNotFound", path: ref.path });
  }
  if (stat.kind !== "file") {
    await readBytes(guarded, ref.path, { start: 0 }, { signal, progress });
  }
  const delta = await readJsonlDelta(guarded, ref.path, INITIAL_POSITION, stat.size, { signal, progress });
  const okDelta = delta.status === "ok" ? delta : undefined;
  const source = okDelta ?? (await readJsonlRecords(guarded, ref.path, { signal, progress }));
  const timed = source.records.map(timedRecord);
  const lastTime = timed.findLast((entry) => entry.time !== undefined)?.time;
  const translated = translateCodexWithState(
    mergeByTime([timed]),
    definedFields({ sessionId: ref.sessionId, path: ref.path }),
    signal,
    okDelta !== undefined
  );
  if (!translated.ok) {
    return translated;
  }
  const { parsed, capabilities, state: core } = translated.value;
  const skipped = combineSkipped(parsed.skipped, source.skipped, okDelta?.trailingSkip);
  const transcript = createTranscript(AGENT, capabilities, { ...parsed, skipped });

  signal?.throwIfAborted();
  if (okDelta === undefined || core === undefined) {
    return ok({ kind: "reset", transcript, state: undefined });
  }
  const observedSize = okDelta.rawBytes.byteLength;
  const checkpoint = checkpointFromBytes(
    ref.path,
    okDelta.rawBytes,
    okDelta.position.offset,
    observedSize,
    stat.identity
  );
  return ok({
    kind: "reset",
    transcript,
    state: stateStore.save({
      path: ref.path,
      sessionId: ref.sessionId,
      checkpoint,
      position: okDelta.position,
      lastObservedSize: observedSize,
      ...core,
      allTimeless: lastTime === undefined,
      lastTime,
      translateSkipped: parsed.skipped,
      jsonSkipped: [...okDelta.skipped],
      trailingSkip: okDelta.trailingSkip
    })
  });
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
  return delta.status === "ok" ? stepIncremental(previous, delta, check.stat, signal) : undefined;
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
