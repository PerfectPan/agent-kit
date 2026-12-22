import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptUpdate,
  catchIoFailure,
  createTranscript,
  type IncrementalLoadOptions,
  type LoadOptions,
  type ReadProgress,
  readProgress,
  type SessionPlatform,
  type SessionReadError,
  type SessionRef,
  type SourcedRecord,
  type StampedRecord,
  type Transcript,
  verifyFileCheckpoint
} from "@rivus/agent-kit-sessions/spi";
import { CLAUDE_CODE_ID } from "../facts.js";
import {
  type ClaudeCodeAgentMeta,
  claudeCodeMetaPath,
  claudeCodeSubagentDir,
  claudeCodeSubagentFile
} from "../layout.js";
import { claudeCodeCapabilities } from "./events.js";
import { translateClaudeCodeDelta, translateClaudeCodeInitial } from "./events-incremental.js";
import { buildAgentsFromState, buildSessionFromState, capabilitiesFromFlags } from "./events-state.js";
import { collectDeltaBatch, commitDeltaBatch } from "./incremental-delta.js";
import {
  classifySubagentScan,
  type ClaudeCodeIncrementalState,
  listSubagentFiles,
  readFullJsonlFile,
  readMatchedMetaFile,
  readNewSubagentFile,
  statWholeFile,
  type TrackedMetaFile,
  type TrackedSubagentFile,
  type TrackedTranscriptFile,
  type TrackedWholeFile,
  verifyExistingSubagents
} from "./incremental-files.js";
import {
  buildSkippedList,
  isSafeMultiFileOrder,
  mergeStamped,
  recordStampedStats,
  stampNewRecords
} from "./incremental-order.js";

const AGENT = CLAUDE_CODE_ID;

const incrementalStates = new WeakMap<object, ClaudeCodeIncrementalState>();

function storeState(state: ClaudeCodeIncrementalState): object {
  const token = Object.freeze({});
  incrementalStates.set(token, state);
  return token;
}

function consumeState(token: unknown, ref: SessionRef): ClaudeCodeIncrementalState | undefined {
  // WeakMap bookkeeping guard: non-object keys cannot exist in the private token registry.
  if (typeof token !== "object" || token === null) {
    return undefined;
  }
  const state = incrementalStates.get(token);
  if (!state) {
    return undefined;
  }
  incrementalStates.delete(token);
  if (state.path !== ref.path || state.sessionId !== ref.sessionId) {
    return undefined;
  }
  return state;
}

type FullLoader = (
  platform: SessionPlatform,
  ref: SessionRef,
  options?: LoadOptions
) => Promise<Result<Transcript, SessionReadError>>;

async function fallbackWithoutState(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined,
  progress: ReadProgress,
  loadFull: FullLoader
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  let reported = 0;
  const full = await loadFull(
    platform,
    ref,
    definedFields({
      signal,
      onProgress: (bytes: number) => {
        if (bytes > reported) {
          progress.add(bytes - reported);
          reported = bytes;
        }
      }
    })
  );
  if (!full.ok) {
    return full;
  }
  return ok({ kind: "reset", transcript: full.value, state: undefined });
}

async function loadFullReset(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined,
  progress: ReadProgress,
  loadFull: FullLoader
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  const mainRead = await readFullJsonlFile(platform, ref.path, signal, progress);
  if (mainRead === undefined) {
    return fallbackWithoutState(platform, ref, signal, progress, loadFull);
  }
  const subagentDir = claudeCodeSubagentDir(ref.path);
  const files = await listSubagentFiles(platform, subagentDir, signal);

  const subagentTranscripts = new Map<string, TrackedSubagentFile>();
  const subagentMetas = new Map<string, TrackedMetaFile>();
  const subagentJournals = new Map<string, TrackedWholeFile>();
  const agentMeta = new Map<string, ClaudeCodeAgentMeta>();
  const nestedWalkOrder: string[] = [];
  const transcriptOrder: string[] = [];
  const unmatchedMetaOrder: string[] = [];
  const metaPathSet = new Set<string>();
  const rawGroups: { file: TrackedTranscriptFile; records: SourcedRecord[] }[] = [
    { file: mainRead.tracked, records: mainRead.records }
  ];

  for (const path of files) {
    const kind = claudeCodeSubagentFile(path.slice(path.lastIndexOf("/") + 1));
    if (kind === "transcript") {
      const subRead = await readNewSubagentFile(platform, path, signal, progress);
      if (subRead === undefined) {
        return fallbackWithoutState(platform, ref, signal, progress, loadFull);
      }
      subagentTranscripts.set(path, subRead.tracked);
      transcriptOrder.push(path);
      nestedWalkOrder.push(path);
      rawGroups.push({ file: subRead.tracked, records: subRead.records });
    } else if (kind === "meta") {
      metaPathSet.add(path);
    } else {
      subagentJournals.set(path, await statWholeFile(platform, path, "journal"));
      nestedWalkOrder.push(path);
    }
  }

  for (const path of transcriptOrder) {
    const sub = subagentTranscripts.get(path)!;
    const metaPath = claudeCodeMetaPath(path);
    if (!metaPathSet.delete(metaPath)) {
      continue;
    }
    const meta = await readMatchedMetaFile(platform, metaPath, path, sub.agentId, signal, progress);
    subagentMetas.set(metaPath, meta);
    if (meta.meta) {
      agentMeta.set(sub.agentId, meta.meta);
    }
  }

  for (const metaPath of metaPathSet) {
    const whole = await statWholeFile(platform, metaPath, "agent-meta");
    subagentMetas.set(metaPath, { kind: "unmatched", ...whole });
    unmatchedMetaOrder.push(metaPath);
  }

  const stampedGroups: StampedRecord[][] = [];
  for (const group of rawGroups) {
    const stamped = stampNewRecords(group.records, 0, undefined);
    if (stamped.status === "reset") {
      throw new Error("Unexpected reset while stamping initial read");
    }
    recordStampedStats(group.file, stamped.stamped, stamped.lastKnownTs, stamped.maxTs);
    stampedGroups.push(stamped.stamped);
  }

  const translated = translateClaudeCodeInitial(mergeStamped(stampedGroups), {
    sessionId: ref.sessionId,
    path: ref.path,
    agentForFile: (file) => subagentTranscripts.get(file)?.agentId,
    agentMeta
  });
  if (!translated.ok) {
    return translated;
  }

  const state: ClaudeCodeIncrementalState = {
    path: ref.path,
    sessionId: ref.sessionId,
    subagentDir,
    main: mainRead.tracked,
    subagentTranscripts,
    subagentMetas,
    subagentJournals,
    agentMeta,
    translator: translated.value.state,
    nestedWalkOrder,
    transcriptOrder,
    unmatchedMetaOrder
  };

  const { parsed } = translated.value;
  parsed.skipped.push(...buildSkippedList(state).slice(state.translator.translateSkipped.length));
  signal?.throwIfAborted();
  return ok({
    kind: "reset",
    transcript: createTranscript(AGENT, claudeCodeCapabilities(parsed.events), parsed),
    state: storeState(state)
  });
}

function buildIdleAppend(state: ClaudeCodeIncrementalState): AdapterTranscriptUpdate {
  return {
    kind: "append",
    agent: AGENT,
    ...definedFields({ agentVersion: state.translator.agentVersion }),
    session: buildSessionFromState(state.translator),
    capabilities: capabilitiesFromFlags(state.translator.hasAnySystemPrompt, state.translator.hasAnyTools),
    agents: buildAgentsFromState(state.translator, state.agentMeta),
    events: [],
    skipped: buildSkippedList(state),
    state: storeState(state)
  };
}

/**
 * Incremental load for Claude Code sessions: verifies tracked checkpoints without re-reading prior bytes, reads only
 * newly appended JSONL ranges and newly appeared subagent files, and falls back to a full `'reset'` whenever a
 * change could affect previously emitted events, lane ids, metadata, or record ordering.
 */
export async function loadClaudeCodeIncremental(
  platform: SessionPlatform,
  ref: SessionRef,
  options: IncrementalLoadOptions,
  loadFull: FullLoader
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  const previous = consumeState(options.state, ref);
  const result = await catchIoFailure(
    platform,
    ref.path,
    options.signal,
    async (guarded): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> => {
      const progress = readProgress(options.onProgress);
      const signal = options.signal;
      if (!previous) {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      const mainCheck = await verifyFileCheckpoint(guarded, previous.main.checkpoint, { signal });
      if (mainCheck.status === "missing") {
        return err({ _tag: "SessionNotFound", path: ref.path });
      }
      if (mainCheck.status === "changed" || mainCheck.stat.size < previous.main.lastObservedSize) {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      const scan = classifySubagentScan(previous, await listSubagentFiles(guarded, previous.subagentDir, signal));
      const existingSubStats = scan ? await verifyExistingSubagents(guarded, previous, signal) : undefined;
      if (!scan || !existingSubStats) {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }

      // Re-read any file that grew OR still holds uncommitted trailing bytes (e.g. a torn line that may have changed in place).
      const mainGrew = mainCheck.stat.size > previous.main.checkpoint.offset;
      const growingSubs = [...existingSubStats.entries()].filter(
        ([path, stat]) => stat.size > previous.subagentTranscripts.get(path)!.checkpoint.offset
      );
      const hasNewFiles =
        scan.newTranscriptPaths.length > 0 || scan.newJournalPaths.length > 0 || scan.newMetaPaths.size > 0;
      if (!mainGrew && growingSubs.length === 0 && !hasNewFiles) {
        signal?.throwIfAborted();
        return ok(buildIdleAppend(previous));
      }

      const batch = await collectDeltaBatch(
        guarded,
        ref,
        previous,
        mainCheck.stat,
        mainGrew,
        growingSubs,
        scan,
        signal,
        progress
      );
      if (!batch) {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }
      const groupOrder = [ref.path, ...scan.transcriptOrder];
      const prevMaxByPath = new Map<string, number | undefined>([[ref.path, previous.main.maxRecordTs]]);
      for (const [path, tracked] of previous.subagentTranscripts) {
        prevMaxByPath.set(path, tracked.maxRecordTs);
      }
      if (!isSafeMultiFileOrder(groupOrder, batch.stampedByPath, prevMaxByPath)) {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }

      const mergedDelta = mergeStamped(groupOrder.map((path) => batch.stampedByPath.get(path)?.stamped ?? []));
      const translated = translateClaudeCodeDelta(previous.translator, mergedDelta, {
        sessionId: ref.sessionId,
        path: ref.path,
        agentForFile: (file) =>
          batch.newSubagents.get(file)?.agentId ?? previous.subagentTranscripts.get(file)?.agentId,
        agentMeta: batch.updatedAgentMeta
      });
      if (!translated.ok) {
        return translated;
      }
      if (translated.value.kind === "reset") {
        return loadFullReset(guarded, ref, signal, progress, loadFull);
      }

      commitDeltaBatch(previous, batch, scan);
      signal?.throwIfAborted();
      return ok({
        kind: "append",
        agent: AGENT,
        ...definedFields({ agentVersion: translated.value.agentVersion }),
        session: translated.value.session,
        capabilities: translated.value.capabilities,
        agents: translated.value.agents,
        events: translated.value.events,
        skipped: buildSkippedList(previous),
        state: storeState(previous)
      });
    }
  );
  return result.ok ? result.value : result;
}
