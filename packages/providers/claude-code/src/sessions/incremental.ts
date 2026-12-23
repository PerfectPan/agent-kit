import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  advanceFileCheckpoint,
  catchIoFailure,
  checkpointFromBytes,
  createIncrementalStateStore,
  createTranscript,
  inheritTimes,
  mergeByTime,
  readBytes,
  readJsonlDelta,
  readProgress,
  sameFileIdentity,
  timedRecord,
  verifyFileCheckpoint
} from "@rivus/agent-kit-sessions/spi";
import type {
  AdapterTranscriptUpdate,
  FileCheckpoint,
  IncrementalLoadOptions,
  JsonlReadPosition,
  LoadOptions,
  ReadProgress,
  SessionPlatform,
  SessionReadError,
  SessionRef,
  SkippedRecord,
  SourcedRecord,
  StampedRecord,
  Transcript
} from "@rivus/agent-kit-sessions/spi";
import { CLAUDE_CODE_ID } from "../facts.js";
import type { ClaudeCodeAgentMeta } from "../layout.js";
import { claudeCodeTranslateOptions, listSubagentFiles, readSubagents, type SubagentFileStamp } from "../sessions.js";
import { capabilitiesFromFlags, claudeCodeCapabilities } from "./events.js";
import {
  buildAgentsFromState,
  buildSessionFromState,
  type ClaudeCodeTranslatorState,
  translateClaudeCodeDelta,
  translateClaudeCodeInitial
} from "./events-incremental.js";

const AGENT = CLAUDE_CODE_ID;
const INITIAL_POSITION: JsonlReadPosition = { offset: 0, line: 1, awaitingNewline: false };

interface ClaudeCodeIncrementalState {
  readonly path: string;
  readonly sessionId: string | undefined;
  readonly subagentDir: string;
  readonly subagentPaths: readonly string[];
  readonly subagentStamps: readonly SubagentFileStamp[];
  readonly subagentSkipped: readonly SkippedRecord[];
  readonly agentMeta: ReadonlyMap<string, ClaudeCodeAgentMeta>;
  readonly maxSubagentTs: number | undefined;
  mainCheckpoint: FileCheckpoint;
  mainPosition: JsonlReadPosition;
  mainLastObservedSize: number;
  mainTrailingSkip: SkippedRecord | undefined;
  mainJsonSkipped: SkippedRecord[];
  mainRecordCount: number;
  mainLastKnownTs: number | undefined;
  readonly translator: ClaudeCodeTranslatorState;
}
type FullLoader = (
  platform: SessionPlatform,
  ref: SessionRef,
  options?: LoadOptions
) => Promise<Result<Transcript, SessionReadError>>;

const stateStore = createIncrementalStateStore<ClaudeCodeIncrementalState>();

const buildSkippedList = (state: ClaudeCodeIncrementalState): SkippedRecord[] => [
  ...state.translator.translateSkipped,
  ...state.mainJsonSkipped,
  ...(state.mainTrailingSkip ? [state.mainTrailingSkip] : []),
  ...state.subagentSkipped
];

function makeAppend(
  state: ClaudeCodeIncrementalState,
  events: Extract<AdapterTranscriptUpdate, { kind: "append" }>["events"]
): AdapterTranscriptUpdate {
  return {
    kind: "append",
    agent: AGENT,
    ...definedFields({ agentVersion: state.translator.meta.agentVersion }),
    session: buildSessionFromState(state.translator),
    capabilities: capabilitiesFromFlags(state.translator.hasAnySystemPrompt, state.translator.hasAnyTools),
    agents: buildAgentsFromState(state.translator, state.agentMeta),
    events,
    skipped: buildSkippedList(state),
    state: stateStore.save(state)
  };
}

function stampMainRecords(
  records: readonly SourcedRecord[],
  prevCount: number,
  prevTs: number | undefined,
  maxSubagentTs: number | undefined
): { status: "reset" } | { status: "ok"; stamped: StampedRecord[]; lastKnownTs: number | undefined } {
  if (records.length === 0) {
    return { status: "ok", stamped: [], lastKnownTs: prevTs };
  }
  const timed = records.map(timedRecord);
  if (prevTs === undefined && prevCount > 0 && timed.some((e) => e.time !== undefined)) {
    return { status: "reset" };
  }
  const inherited = prevTs === undefined ? inheritTimes(timed.map((e) => e.time)) : undefined;
  let lastKnownTs = prevTs;
  const stamped: StampedRecord[] = [];
  for (let i = 0; i < timed.length; i += 1) {
    lastKnownTs = timed[i]!.time ?? lastKnownTs;
    const ts = inherited ? inherited[i]! : lastKnownTs!;
    // Main is group 0 in `mergeByTime`, so ties sort main before subagent records; require strictly greater `ts`.
    if (maxSubagentTs !== undefined && ts <= maxSubagentTs) {
      return { status: "reset" };
    }
    stamped.push({ record: timed[i]!.record, ts });
  }
  return { status: "ok", stamped, lastKnownTs };
}

// Relies on directory listing + file stat (size/mtimeMs/identity) rather than re-reading subagent bytes on every poll;
// same-size, same-inode in-place overwrites within a single mtime tick are not detected.
async function verifySubagentsUnchanged(
  platform: SessionPlatform,
  prev: ClaudeCodeIncrementalState,
  signal: AbortSignal | undefined
): Promise<boolean> {
  const paths = await listSubagentFiles(platform, prev.subagentDir, signal);
  if (paths.length !== prev.subagentPaths.length || paths.some((value, i) => value !== prev.subagentPaths[i])) {
    return false;
  }
  for (const entry of prev.subagentStamps) {
    signal?.throwIfAborted();
    const stat = await platform.fs.stat(entry.path, entry.followSymlinks ? { followSymlinks: true } : undefined);
    const prevStat = entry.stat;
    if (
      stat?.kind !== prevStat?.kind ||
      (stat?.size ?? 0) !== (prevStat?.size ?? 0) ||
      stat?.mtimeMs !== prevStat?.mtimeMs ||
      !sameFileIdentity(prevStat?.identity, stat?.identity)
    ) {
      return false;
    }
  }
  return true;
}

async function fallbackFull(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined,
  progress: ReadProgress,
  loadFull: FullLoader
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  let reported = 0;
  const onProgress = (bytes: number): void => {
    if (bytes > reported) {
      progress.add(bytes - reported);
      reported = bytes;
    }
  };
  const full = await loadFull(platform, ref, definedFields({ signal, onProgress }));
  return full.ok ? ok({ kind: "reset", transcript: full.value, state: undefined }) : full;
}

async function loadFullReset(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined,
  progress: ReadProgress,
  loadFull: FullLoader
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  const stat = await platform.fs.stat(ref.path, { followSymlinks: true });
  if (stat?.kind !== "file") {
    // Trigger the same SessionNotFound / ReadFailed path as `readJsonlRecords`.
    await readBytes(platform, ref.path, undefined, { signal, progress });
    throw new Error(`Expected stat for readable file: ${ref.path}`);
  }
  const mainRead = await readJsonlDelta(platform, ref.path, INITIAL_POSITION, stat.size, { signal, progress });
  if (mainRead.status === "changed") {
    return fallbackFull(platform, ref, signal, progress, loadFull);
  }
  const nested = await readSubagents(platform, ref.path, signal, progress, true);
  const mainTimed = mainRead.records.map(timedRecord);
  let mainLastKnownTs: number | undefined;
  for (const entry of mainTimed) {
    mainLastKnownTs = entry.time ?? mainLastKnownTs;
  }
  const merged = mergeByTime([mainTimed, ...nested.groups.map((records) => records.map(timedRecord))]);
  let maxSubagentTs: number | undefined;
  for (const entry of merged) {
    if (entry.record.file !== ref.path) {
      maxSubagentTs = maxSubagentTs === undefined ? entry.ts : Math.max(maxSubagentTs, entry.ts);
    }
  }
  const translated = translateClaudeCodeInitial(merged, claudeCodeTranslateOptions(ref, nested));
  if (!translated.ok) {
    return translated;
  }
  const observedSize = mainRead.rawBytes.byteLength;
  const state: ClaudeCodeIncrementalState = {
    path: ref.path,
    sessionId: ref.sessionId,
    subagentDir: nested.subagentDir,
    subagentPaths: nested.subagentPaths,
    subagentStamps: nested.fileStamps,
    subagentSkipped: nested.skipped,
    agentMeta: nested.metas,
    maxSubagentTs,
    mainCheckpoint: checkpointFromBytes(
      ref.path,
      mainRead.rawBytes,
      mainRead.position.offset,
      observedSize,
      stat.identity
    ),
    mainPosition: mainRead.position,
    mainLastObservedSize: observedSize,
    mainTrailingSkip: mainRead.trailingSkip,
    mainJsonSkipped: [...mainRead.skipped],
    mainRecordCount: mainRead.records.length,
    mainLastKnownTs,
    translator: translated.value.state
  };
  const { parsed } = translated.value;
  parsed.skipped.push(
    ...mainRead.skipped,
    ...(mainRead.trailingSkip ? [mainRead.trailingSkip] : []),
    ...nested.skipped
  );
  signal?.throwIfAborted();
  return ok({
    kind: "reset",
    transcript: createTranscript(AGENT, claudeCodeCapabilities(parsed.events), parsed),
    state: stateStore.save(state)
  });
}

/**
 * Incremental load for Claude Code sessions: appends new tail bytes on the main file when all subagent files are
 * unchanged, and resets on any subagent change, truncation, rewrite, cross-lane reordering, compaction, parent
 * backfill, timeless-to-timed transition, or request update.
 */
export async function loadClaudeCodeIncremental(
  platform: SessionPlatform,
  ref: SessionRef,
  options: IncrementalLoadOptions,
  loadFull: FullLoader
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  const prev = stateStore.take(options.state, ref);
  const result = await catchIoFailure(
    platform,
    ref.path,
    options.signal,
    async (guarded): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> => {
      const progress = readProgress(options.onProgress);
      const signal = options.signal;
      if (!prev) {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      const mainCheck = await verifyFileCheckpoint(guarded, prev.mainCheckpoint, { signal });
      if (mainCheck.status === "missing") {
        return err({ _tag: "SessionNotFound", path: ref.path });
      }
      if (
        mainCheck.status !== "ok" ||
        mainCheck.stat.size < prev.mainLastObservedSize ||
        !(await verifySubagentsUnchanged(guarded, prev, signal))
      ) {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      // Idle short-circuit only when `stat.size === mainCheckpoint.offset` so same-size torn tails are re-read.
      if (mainCheck.stat.size === prev.mainCheckpoint.offset) {
        signal?.throwIfAborted();
        return ok(makeAppend(prev, []));
      }
      const delta = await readJsonlDelta(guarded, ref.path, prev.mainPosition, mainCheck.stat.size, {
        signal,
        progress
      });
      if (delta.status === "changed") {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      const batch = stampMainRecords(delta.records, prev.mainRecordCount, prev.mainLastKnownTs, prev.maxSubagentTs);
      if (batch.status === "reset") {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      const translated = translateClaudeCodeDelta(prev.translator, batch.stamped, {
        sessionId: ref.sessionId,
        path: ref.path,
        agentMeta: prev.agentMeta
      });
      if (!translated.ok) {
        return translated;
      }
      if (translated.value.kind === "reset") {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      const observedSize = prev.mainCheckpoint.offset + delta.rawBytes.byteLength;
      prev.mainCheckpoint = advanceFileCheckpoint(
        prev.mainCheckpoint,
        delta.rawBytes,
        delta.position.offset,
        observedSize,
        mainCheck.stat.identity
      );
      prev.mainPosition = delta.position;
      prev.mainTrailingSkip = delta.trailingSkip;
      prev.mainLastObservedSize = observedSize;
      prev.mainJsonSkipped.push(...delta.skipped);
      prev.mainRecordCount += delta.records.length;
      prev.mainLastKnownTs = batch.lastKnownTs;
      signal?.throwIfAborted();
      return ok(makeAppend(prev, translated.value.events));
    }
  );
  return result.ok ? result.value : result;
}
