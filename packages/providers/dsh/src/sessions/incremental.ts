import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptUpdate,
  type Capability,
  type IncrementalLoadOptions,
  type ReadProgress,
  type SessionPlatform,
  type SessionReadError,
  type SessionRef,
  type SkippedRecord,
  type TranscriptEvent,
  type UnknownFormatGeneration,
  catchIoFailure,
  checkpointFromBytes,
  createTranscript,
  markOrphanToolResults,
  readBytes,
  readProgress,
  unknownFormatGeneration,
  verifyFileCheckpoint
} from "@rivus/agent-kit-sessions/spi";

import { DSH_ID } from "../facts.js";
import { dshIsCompressed, dshSessionIdOf } from "../layout.js";
import { type DshEventValue, dshCompactionOf, dshEventOf, dshHeaderOf } from "../records.js";
import { attachDshChildren, mergeDshEventGroups } from "./children.js";
import { createDshTranslation, dshCapabilities, dshInheritedSeedEndIndex } from "./events.js";
import {
  type ChildFileStamp,
  type DshIncrementalState,
  type ParsedDelta,
  type UnavailableChild,
  addDeltaCapabilities,
  buildAppendUpdate,
  decodeDeltaBytes,
  decodeInitialSource,
  dshStateStore,
  isLeadingSeedPrefix,
  orderedCapabilities,
  verifyChildrenUnchanged
} from "./incremental-delta.js";
import { appendAll } from "./summarize.js";

function requiresResetForEvent(
  event: DshEventValue | undefined,
  headerIsSeeded: boolean,
  headerCreatedAt: number | undefined,
  allSeedPrefix: boolean,
  allTimeless: boolean,
  seqLines: ReadonlyMap<number, number>,
  prevMaxLine: number
): boolean {
  if (event === undefined) {
    return false;
  }
  if (headerIsSeeded && event.type === "session/end-seed") {
    return true;
  }
  if (allSeedPrefix && headerCreatedAt !== undefined && event.time !== undefined && event.time < headerCreatedAt) {
    return true;
  }
  if (event.type === "subagent/catalog" || (allTimeless && event.time !== undefined && event.time > 0)) {
    return true;
  }
  if (event.type !== "compaction/prune" && event.type !== "compaction/summary") {
    return false;
  }
  const shadowed = dshCompactionOf(event.data)?.shadowedSeqs;
  return (
    shadowed !== undefined &&
    shadowed.some((seq) => {
      const targetLine = seq === event.seq ? undefined : seqLines.get(seq);
      return targetLine !== undefined && targetLine <= prevMaxLine;
    })
  );
}

async function loadDshFull(
  platform: SessionPlatform,
  ref: SessionRef,
  options: IncrementalLoadOptions,
  progress: ReadProgress
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  const signal = options.signal;
  signal?.throwIfAborted();
  const statResult = await catchIoFailure(platform, ref.path, signal, (guarded) =>
    guarded.fs.stat(ref.path, { followSymlinks: true })
  );
  if (!statResult.ok) {
    return statResult;
  }
  const stat = statResult.value;
  if (stat === undefined) {
    return err({ _tag: "SessionNotFound", path: ref.path });
  }
  const bytesResult = await catchIoFailure(platform, ref.path, signal, (guarded) =>
    readBytes(guarded, ref.path, { start: 0 }, { signal, progress })
  );
  if (!bytesResult.ok) {
    return bytesResult;
  }
  const bytes = bytesResult.value;
  const compressed = dshIsCompressed(ref.path);
  const decoded = decodeInitialSource(platform, ref, bytes, compressed, signal);
  if (!decoded.ok) {
    return decoded;
  }
  const source = decoded.value;
  if (source.records.length === 0) {
    return err(unknownFormatGeneration(DSH_ID, { file: ref.path, offset: 0, length: 0, line: 1 }));
  }

  const inheritedSeedEndIndex = dshInheritedSeedEndIndex(source.records);
  const allSeedPrefix = isLeadingSeedPrefix(source.records, inheritedSeedEndIndex);
  const translation = createDshTranslation(
    definedFields({ retain: true, sessionId: ref.sessionId, inheritedSeedEndIndex })
  );
  let lastTime: number | undefined;
  let allTimeless = true;
  let maxLine = 0;
  for (const record of source.records) {
    signal?.throwIfAborted();
    const event = dshEventOf(record.value);
    if (event?.time !== undefined && event.time > 0) {
      allTimeless = false;
    }
    lastTime = event?.time ?? lastTime ?? 1;
    maxLine = Math.max(maxLine, record.line);
    const stepped = translation.step(record, lastTime);
    if (!stepped.ok) {
      return stepped;
    }
  }

  const parsed = translation.finish();
  const mainTranslateSkipped: SkippedRecord[] = [...parsed.skipped];
  appendAll(parsed.skipped, source.skipped);
  if (source.trailingSkip !== undefined) {
    parsed.skipped.push(source.trailingSkip);
  }
  const visited = new Set<string>([parsed.session.id, dshSessionIdOf(ref.path)]);
  const eventGroups: (readonly TranscriptEvent[])[] = [parsed.events];
  const childSkipped: SkippedRecord[] = [];
  const childFiles: ChildFileStamp[] = [];
  const unavailableChildren: UnavailableChild[] = [];
  await attachDshChildren(
    platform,
    ref.path,
    translation.subagents(),
    visited,
    parsed.agents,
    eventGroups,
    childSkipped,
    signal,
    {
      onMissing: (parentPath, childId) => {
        unavailableChildren.push({ parentPath, childId });
      },
      onResolvedPath: async (parentPath, childPath, childId) => {
        const childStat = await platform.fs.stat(childPath, { followSymlinks: true }).catch(() => {
          signal?.throwIfAborted();
          return undefined;
        });
        if (childStat?.kind === "file") {
          childFiles.push({
            path: childPath,
            size: childStat.size,
            mtimeMs: childStat.mtimeMs,
            identity: childStat.identity
          });
        } else {
          unavailableChildren.push({ parentPath, childId });
        }
      }
    }
  );
  appendAll(parsed.skipped, childSkipped);

  const hasMergedEvents = eventGroups.length > 1;
  const maxChildEventTs = mergeDshEventGroups(parsed, eventGroups);
  const seenToolCalls = new Set<string>();
  for (const event of parsed.events) {
    if (event.kind === "tool_call" && event.agentId === undefined && event.payload.callId) {
      seenToolCalls.add(`\0${event.payload.callId}`);
    }
  }
  const capabilitySet = new Set<Capability>(dshCapabilities(parsed));
  const nextState: DshIncrementalState = {
    path: ref.path,
    sessionId: ref.sessionId,
    compressed,
    mainCheckpoint: checkpointFromBytes(ref.path, bytes, source.rawOffset, bytes.byteLength, stat.identity),
    mainLastObservedSize: bytes.byteLength,
    decodedOffset: source.decodedOffset,
    nextLine: source.nextLine,
    endedWithoutNewline: source.endedWithoutNewline,
    translation: translation.snapshot(),
    inheritedSeedEndIndex,
    allSeedPrefix,
    maxLine,
    lastTime,
    allTimeless,
    seenToolCalls,
    eventCount: parsed.events.length,
    hasMergedEvents,
    maxChildEventTs,
    mergedEndedAt: parsed.session.endedAt,
    capabilitySet,
    agents: parsed.agents.map((lane) => ({ ...lane })),
    mainTranslateSkipped,
    mainJsonSkipped: source.skipped,
    trailingSkip: source.trailingSkip,
    childSkipped,
    childFiles,
    unavailableChildren
  };
  return ok({
    kind: "reset",
    transcript: createTranscript(DSH_ID, orderedCapabilities(capabilitySet), parsed),
    state: dshStateStore.save(nextState)
  });
}

type ApplyDeltaResult =
  | { readonly status: "reset" }
  | { readonly status: "error"; readonly error: UnknownFormatGeneration }
  | { readonly status: "ok"; readonly state: DshIncrementalState; readonly events: TranscriptEvent[] };

function applyDeltaRecords(
  ref: SessionRef,
  prev: DshIncrementalState,
  delta: ParsedDelta,
  observedSize: number,
  signal: AbortSignal | undefined
): ApplyDeltaResult {
  const translation = createDshTranslation({
    retain: true,
    sessionId: ref.sessionId,
    inheritedSeedEndIndex: prev.inheritedSeedEndIndex,
    initial: prev.translation
  });
  const workingSeqLines = new Map<number, number>(prev.translation.seqLines);
  let { maxLine, lastTime, allTimeless, allSeedPrefix } = prev;
  const headerIsSeeded = prev.translation.header?.isSeeded === true;
  const headerCreatedAt = prev.translation.header?.createdAt;

  for (const record of delta.records) {
    signal?.throwIfAborted();
    const event = dshEventOf(record.value);
    if (
      requiresResetForEvent(
        event,
        headerIsSeeded,
        headerCreatedAt,
        allSeedPrefix,
        allTimeless,
        workingSeqLines,
        prev.maxLine
      )
    ) {
      return { status: "reset" };
    }
    lastTime = event?.time ?? lastTime ?? 1;
    if (event?.time !== undefined && event.time > 0) {
      allTimeless = false;
    }
    if (
      allSeedPrefix &&
      (event?.time === undefined || (headerCreatedAt !== undefined && event.time >= headerCreatedAt))
    ) {
      allSeedPrefix = false;
    }
    const stepped = translation.step(record, lastTime);
    if (!stepped.ok) {
      return { status: "error", error: stepped.error };
    }
    if (dshHeaderOf(record.value) === undefined && event?.seq !== undefined) {
      workingSeqLines.set(event.seq, record.line);
    }
    maxLine = Math.max(maxLine, record.line);
    // Main lane is group 0 in `mergeLaneEvents`, so ties favor main over child lanes; require strictly greater `ts`.
    if (
      prev.hasMergedEvents &&
      stepped.value.some((ev) => ev.ts <= 0 || (prev.maxChildEventTs !== undefined && ev.ts <= prev.maxChildEventTs))
    ) {
      return { status: "reset" };
    }
  }

  const events = translation.events;
  const seenToolCalls = new Set<string>(prev.seenToolCalls);
  markOrphanToolResults(events, seenToolCalls);
  for (let i = 0; i < events.length; i += 1) {
    events[i]!.seq = prev.eventCount + i;
  }
  const nextSnapshot = translation.snapshot();
  const capabilitySet = new Set<Capability>(prev.capabilitySet);
  addDeltaCapabilities(capabilitySet, events, nextSnapshot);
  const translateSkipped: SkippedRecord[] = translation.skipped.map(({ reason, record }) => ({
    reason,
    source: record
  }));

  return {
    status: "ok",
    events,
    state: {
      ...prev,
      mainCheckpoint: delta.checkpoint,
      mainLastObservedSize: observedSize,
      decodedOffset: delta.decodedOffset,
      nextLine: delta.nextLine,
      endedWithoutNewline: delta.endedWithoutNewline,
      translation: nextSnapshot,
      allSeedPrefix,
      maxLine,
      lastTime,
      allTimeless,
      seenToolCalls,
      eventCount: prev.eventCount + events.length,
      capabilitySet,
      mainTranslateSkipped: [...prev.mainTranslateSkipped, ...translateSkipped],
      mainJsonSkipped: [...prev.mainJsonSkipped, ...delta.skipped],
      trailingSkip: delta.trailingSkip
    }
  };
}

export async function loadDshIncremental(
  platform: SessionPlatform,
  ref: SessionRef,
  options: IncrementalLoadOptions = {}
): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> {
  const signal = options.signal;
  signal?.throwIfAborted();
  const progress = readProgress(options.onProgress);
  const prev = dshStateStore.take(options.state, ref);
  if (prev === undefined) {
    return loadDshFull(platform, ref, options, progress);
  }
  const verify = await catchIoFailure(platform, ref.path, signal, (guarded) =>
    verifyFileCheckpoint(guarded, prev.mainCheckpoint, { signal })
  );
  if (!verify.ok) {
    return verify;
  }
  if (verify.value.status === "missing") {
    return err({ _tag: "SessionNotFound", path: ref.path });
  }
  if (verify.value.status === "changed") {
    return loadDshFull(platform, ref, options, progress);
  }
  const stat = verify.value.stat;
  if (!(await verifyChildrenUnchanged(platform, prev, signal)) || stat.size < prev.mainLastObservedSize) {
    return loadDshFull(platform, ref, options, progress);
  }
  // Only short-circuit with zero reads when there are no uncommitted trailing bytes (torn line/frame).
  if (stat.size === prev.mainCheckpoint.offset) {
    return ok(buildAppendUpdate(prev, [], ref.sessionId));
  }

  const startOffset = prev.mainCheckpoint.offset;
  const readResult = await catchIoFailure(platform, ref.path, signal, (guarded) =>
    readBytes(guarded, ref.path, { start: startOffset, end: stat.size }, { signal, progress })
  );
  if (!readResult.ok) {
    return readResult;
  }
  const newBytes = readResult.value;
  if (newBytes.byteLength < stat.size - startOffset) {
    return loadDshFull(platform, ref, options, progress);
  }
  const observedSize = startOffset + newBytes.byteLength;
  const decoded = decodeDeltaBytes(platform, ref, prev, newBytes, stat.identity, signal);
  if (decoded.status === "idle") {
    return ok(buildAppendUpdate({ ...prev, mainLastObservedSize: observedSize }, [], ref.sessionId));
  }
  if (decoded.status === "reset") {
    return loadDshFull(platform, ref, options, progress);
  }
  const applied = applyDeltaRecords(ref, prev, decoded.delta, observedSize, signal);
  if (applied.status === "error") {
    return err(applied.error);
  }
  if (applied.status === "reset") {
    return loadDshFull(platform, ref, options, progress);
  }
  return ok(buildAppendUpdate(applied.state, applied.events, ref.sessionId));
}
