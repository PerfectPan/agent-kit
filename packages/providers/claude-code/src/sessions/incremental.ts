import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  advanceFileCheckpoint,
  catchIoFailure,
  createIncrementalStateStore,
  createTranscript,
  readJsonlDelta,
  readProgress,
  sameFileIdentity,
  verifyFileCheckpoint
} from "@rivus/agent-kit-sessions/spi";
import type {
  AdapterTranscriptUpdate,
  IncrementalLoadOptions,
  LoadOptions,
  ReadProgress,
  SessionPlatform,
  SessionReadError,
  SessionRef,
  SkippedRecord,
  SourcedRecord,
  Transcript
} from "@rivus/agent-kit-sessions/spi";
import { CLAUDE_CODE_ID } from "../facts.js";
import type { ClaudeCodeAgentMeta } from "../layout.js";
import {
  findRecordAgentId,
  listSubagentFiles,
  type NestedSkipEntry,
  readSubagents,
  readTrackedJsonl,
  type SessionFileStat,
  type StaticFileCheck,
  type TrackedTranscriptRead
} from "../sessions.js";
import { capabilitiesFromFlags, claudeCodeCapabilities } from "./events.js";
import {
  buildAgentsFromState,
  buildSessionFromState,
  type ClaudeCodeTranslatorState,
  isSafeMultiFileOrder,
  mergeStamped,
  type StampedBatch,
  stampNewRecords,
  translateClaudeCodeDelta,
  translateClaudeCodeInitial
} from "./events-incremental.js";

const AGENT = CLAUDE_CODE_ID;

interface TrackedFile {
  readonly path: string;
  checkpoint: TrackedTranscriptRead["checkpoint"];
  position: TrackedTranscriptRead["position"];
  trailingSkip: SkippedRecord | undefined;
  lastObservedSize: number;
  recordCount: number;
  lastKnownTs: number | undefined;
  maxRecordTs: number | undefined;
  jsonSkipped: SkippedRecord[];
}
interface TrackedSubagent extends TrackedFile {
  readonly agentId: string;
  agentIdFromRecord: boolean;
}
interface ClaudeCodeIncrementalState {
  readonly path: string;
  readonly sessionId: string | undefined;
  readonly subagentDir: string;
  readonly subagentPaths: readonly string[];
  readonly main: TrackedFile;
  readonly subagents: ReadonlyMap<string, TrackedSubagent>;
  readonly transcriptOrder: readonly string[];
  readonly nestedOrder: readonly NestedSkipEntry[];
  readonly staticChecks: readonly StaticFileCheck[];
  readonly staticTrailingSkipped: readonly SkippedRecord[];
  readonly agentMeta: ReadonlyMap<string, ClaudeCodeAgentMeta>;
  readonly translator: ClaudeCodeTranslatorState;
}
type FullLoader = (
  platform: SessionPlatform,
  ref: SessionRef,
  options?: LoadOptions
) => Promise<Result<Transcript, SessionReadError>>;

const stateStore = createIncrementalStateStore<ClaudeCodeIncrementalState>();

const toTrackedFile = (r: TrackedTranscriptRead): TrackedFile => ({
  path: r.path,
  checkpoint: r.checkpoint,
  position: r.position,
  trailingSkip: r.trailingSkip,
  lastObservedSize: r.lastObservedSize,
  jsonSkipped: [...r.jsonSkipped],
  recordCount: 0,
  lastKnownTs: undefined,
  maxRecordTs: undefined
});

function recordStats(file: TrackedFile, batch: StampedBatch): void {
  file.recordCount += batch.stamped.length;
  file.lastKnownTs = batch.lastKnownTs;
  if (batch.maxTs !== undefined) {
    file.maxRecordTs = file.maxRecordTs === undefined ? batch.maxTs : Math.max(file.maxRecordTs, batch.maxTs);
  }
}

function buildSkippedList(state: ClaudeCodeIncrementalState): SkippedRecord[] {
  const out: SkippedRecord[] = [...state.translator.translateSkipped];
  const pushFile = (file: TrackedFile): void => {
    out.push(...file.jsonSkipped);
    if (file.trailingSkip) {
      out.push(file.trailingSkip);
    }
  };
  pushFile(state.main);
  for (const entry of state.nestedOrder) {
    if (entry.kind === "transcript") {
      pushFile(state.subagents.get(entry.path)!);
    } else {
      out.push(entry.skipped);
    }
  }
  out.push(...state.staticTrailingSkipped);
  return out;
}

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

async function verifyStaticCheck(
  platform: SessionPlatform,
  entry: StaticFileCheck,
  signal?: AbortSignal
): Promise<boolean> {
  if (entry.kind === "checkpoint") {
    const check = await verifyFileCheckpoint(platform, entry.checkpoint, { signal });
    return check.status === "ok" && check.stat.size === entry.checkpoint.size;
  }
  const stat = await platform.fs.stat(entry.path);
  return stat?.kind === "file" && stat.size === entry.size && sameFileIdentity(entry.identity, stat.identity);
}

async function verifySubagents(
  platform: SessionPlatform,
  prev: ClaudeCodeIncrementalState,
  signal: AbortSignal | undefined
): Promise<Map<string, SessionFileStat> | undefined> {
  const paths = await listSubagentFiles(platform, prev.subagentDir, signal);
  if (paths.length !== prev.subagentPaths.length || paths.some((value, i) => value !== prev.subagentPaths[i])) {
    return undefined;
  }
  const subStats = new Map<string, SessionFileStat>();
  for (const [path, tracked] of prev.subagents) {
    const check = await verifyFileCheckpoint(platform, tracked.checkpoint, { signal });
    if (check.status !== "ok" || check.stat.size < tracked.lastObservedSize) {
      return undefined;
    }
    subStats.set(path, check.stat);
  }
  for (const entry of prev.staticChecks) {
    if (!(await verifyStaticCheck(platform, entry, signal))) {
      return undefined;
    }
  }
  return subStats;
}

async function readGrowingTranscript(
  platform: SessionPlatform,
  tracked: TrackedFile,
  stat: SessionFileStat,
  signal: AbortSignal | undefined,
  progress: ReadProgress,
  sub?: TrackedSubagent
): Promise<{ status: "reset" } | { status: "ok"; batch: StampedBatch; commit: () => void }> {
  const delta = await readJsonlDelta(platform, tracked.path, tracked.position, stat.size, { signal, progress });
  if (delta.status === "changed") {
    return { status: "reset" };
  }
  let nextFromRecord = sub?.agentIdFromRecord ?? true;
  if (sub && !sub.agentIdFromRecord) {
    const found = findRecordAgentId(delta.records);
    if (found !== undefined && found !== sub.agentId) {
      return { status: "reset" };
    }
    nextFromRecord = found !== undefined;
  }
  const batch = stampNewRecords(delta.records, tracked.recordCount, tracked.lastKnownTs);
  if (batch.status === "reset") {
    return { status: "reset" };
  }
  const observedSize = tracked.checkpoint.offset + delta.rawBytes.byteLength;
  const nextCheckpoint = advanceFileCheckpoint(
    tracked.checkpoint,
    delta.rawBytes,
    delta.position.offset,
    observedSize,
    stat.identity
  );
  return {
    status: "ok",
    batch,
    commit: () => {
      Object.assign(tracked, {
        checkpoint: nextCheckpoint,
        position: delta.position,
        trailingSkip: delta.trailingSkip,
        lastObservedSize: observedSize
      });
      tracked.jsonSkipped.push(...delta.skipped);
      if (sub) {
        sub.agentIdFromRecord = nextFromRecord;
      }
      recordStats(tracked, batch);
    }
  };
}

async function loadFullReset(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined,
  progress: ReadProgress,
  loadFull: FullLoader
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  const mainRead = await readTrackedJsonl(platform, ref.path, signal, progress);
  const nested = mainRead ? await readSubagents(platform, ref.path, signal, progress, true) : undefined;
  if (!mainRead || !nested) {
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
  const main = toTrackedFile(mainRead);
  const subagents = new Map<string, TrackedSubagent>(
    nested.subagents.map((s) => [
      s.tracked.path,
      { ...toTrackedFile(s.tracked), agentId: s.agentId, agentIdFromRecord: s.fromRecord }
    ])
  );
  const rawGroups: { file: TrackedFile; records: SourcedRecord[] }[] = [
    { file: main, records: mainRead.records },
    ...nested.subagents.map((s) => ({ file: subagents.get(s.tracked.path)!, records: s.tracked.records }))
  ];
  const stampedGroups = rawGroups.map((group) => {
    const batch = stampNewRecords(group.records, 0, undefined);
    if (batch.status === "reset") {
      throw new Error("Unexpected reset while stamping initial read");
    }
    recordStats(group.file, batch);
    return batch.stamped;
  });
  const translated = translateClaudeCodeInitial(mergeStamped(stampedGroups), {
    sessionId: ref.sessionId,
    path: ref.path,
    agentForFile: (file) => subagents.get(file)?.agentId,
    agentMeta: nested.metas
  });
  if (!translated.ok) {
    return translated;
  }
  const state: ClaudeCodeIncrementalState = {
    path: ref.path,
    sessionId: ref.sessionId,
    subagentDir: nested.subagentDir,
    subagentPaths: nested.subagentPaths,
    main,
    subagents,
    transcriptOrder: [...subagents.keys()],
    nestedOrder: nested.nestedOrder,
    staticChecks: nested.staticChecks,
    staticTrailingSkipped: nested.staticTrailingSkipped,
    agentMeta: nested.metas,
    translator: translated.value.state
  };
  const { parsed } = translated.value;
  parsed.skipped.push(...buildSkippedList(state).slice(state.translator.translateSkipped.length));
  signal?.throwIfAborted();
  return ok({
    kind: "reset",
    transcript: createTranscript(AGENT, claudeCodeCapabilities(parsed.events), parsed),
    state: stateStore.save(state)
  });
}

/**
 * Incremental load for Claude Code sessions: appends new tail bytes on the main file and existing subagent
 * transcripts without re-reading prior content, and resets on structural changes (added/removed subagent files,
 * modified meta/journal files, truncation, rewrite, reordering, compaction, parent backfill, or request updates).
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
      const mainCheck = await verifyFileCheckpoint(guarded, prev.main.checkpoint, { signal });
      if (mainCheck.status === "missing") {
        return err({ _tag: "SessionNotFound", path: ref.path });
      }
      const subStats =
        mainCheck.status === "ok" && mainCheck.stat.size >= prev.main.lastObservedSize
          ? await verifySubagents(guarded, prev, signal)
          : undefined;
      if (!subStats || mainCheck.status !== "ok") {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      // Idle short-circuit only when `stat.size === checkpoint.offset` so same-size torn tails are re-read.
      const mainGrew = mainCheck.stat.size > prev.main.checkpoint.offset;
      const growingSubs = [...subStats.entries()].filter(
        ([path, stat]) => stat.size > prev.subagents.get(path)!.checkpoint.offset
      );
      if (!mainGrew && growingSubs.length === 0) {
        signal?.throwIfAborted();
        return ok(makeAppend(prev, []));
      }
      const reads: { file: TrackedFile; stat: SessionFileStat; sub?: TrackedSubagent }[] = mainGrew
        ? [{ file: prev.main, stat: mainCheck.stat }]
        : [];
      for (const [path, stat] of growingSubs) {
        const sub = prev.subagents.get(path)!;
        reads.push({ file: sub, stat, sub });
      }
      const commits: (() => void)[] = [];
      const stampedByPath = new Map<string, StampedBatch>();
      for (const item of reads) {
        const read = await readGrowingTranscript(guarded, item.file, item.stat, signal, progress, item.sub);
        if (read.status === "reset") {
          return loadFullReset(guarded, ref, signal, progress, loadFull);
        }
        stampedByPath.set(item.file.path, read.batch);
        commits.push(read.commit);
      }
      const groupOrder = [ref.path, ...prev.transcriptOrder];
      const prevMax = new Map<string, number | undefined>([[ref.path, prev.main.maxRecordTs]]);
      for (const [path, tracked] of prev.subagents) {
        prevMax.set(path, tracked.maxRecordTs);
      }
      if (!isSafeMultiFileOrder(groupOrder, stampedByPath, prevMax)) {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      const translated = translateClaudeCodeDelta(
        prev.translator,
        mergeStamped(groupOrder.map((path) => stampedByPath.get(path)?.stamped ?? [])),
        {
          sessionId: ref.sessionId,
          path: ref.path,
          agentForFile: (file) => prev.subagents.get(file)?.agentId,
          agentMeta: prev.agentMeta
        }
      );
      if (!translated.ok) {
        return translated;
      }
      if (translated.value.kind === "reset") {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      for (const commit of commits) {
        commit();
      }
      signal?.throwIfAborted();
      return ok(makeAppend(prev, translated.value.events));
    }
  );
  return result.ok ? result.value : result;
}
