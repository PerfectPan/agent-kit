import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptUpdate,
  type Capability,
  type IncrementalLoadOptions,
  type LoadOptions,
  type ReadProgress,
  type SessionPlatform,
  type SessionReadError,
  type SessionRef,
  type SkippedRecord,
  type SourcedRecord,
  type Transcript,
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
import { dshSessionIdOf } from "../layout.js";
import { type DshEventValue, dshCompactionOf, dshEventOf, dshHeaderOf } from "../records.js";
import { type AttachDshChildrenHooks, attachDshChildren, mergeDshEventGroups } from "./children.js";
import { type DshTranslation, createDshTranslation, dshCapabilities, dshInheritedSeedEndIndex } from "./events.js";
import {
  type ChildFileStamp,
  type DshIncrementalState,
  type ParsedDelta,
  type UnavailableChild,
  buildAppendUpdate,
  decodeDeltaBytes,
  dshStateStore,
  isLeadingSeedPrefix,
  readInitialSource,
  verifyChildrenUnchanged
} from "./incremental-delta.js";
import { appendAll } from "./summarize.js";

interface StepCursor {
  lastTime: number | undefined;
  allTimeless: boolean;
  allSeedPrefix: boolean;
  maxLine: number;
}

function requiresResetForEvent(
  event: DshEventValue | undefined,
  headerIsSeeded: boolean,
  headerCreatedAt: number | undefined,
  cursor: StepCursor,
  seqLines: ReadonlyMap<number, number>,
  prevMaxLine: number
): boolean {
  if (event === undefined) {
    return false;
  }
  if (
    (headerIsSeeded && event.type === "session/end-seed") ||
    (cursor.allSeedPrefix &&
      headerCreatedAt !== undefined &&
      event.time !== undefined &&
      event.time < headerCreatedAt) ||
    event.type === "subagent/catalog" ||
    (cursor.allTimeless && event.time !== undefined && event.time > 0)
  ) {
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

function breaksMergedOrder(prev: DshIncrementalState, events: readonly TranscriptEvent[]): boolean {
  // Main lane is group 0 in `mergeLaneEvents`, so ties favor main over child lanes; require strictly greater `ts`.
  return (
    prev.hasMergedEvents &&
    events.some((ev) => ev.ts <= 0 || (prev.maxChildEventTs !== undefined && ev.ts <= prev.maxChildEventTs))
  );
}

function advanceCursorTime(
  cursor: StepCursor,
  eventTime: number | undefined,
  headerCreatedAt: number | undefined
): number {
  const ts = eventTime ?? cursor.lastTime ?? 1;
  cursor.lastTime = ts;
  if (eventTime !== undefined && eventTime > 0) {
    cursor.allTimeless = false;
  }
  cursor.allSeedPrefix =
    cursor.allSeedPrefix && eventTime !== undefined && headerCreatedAt !== undefined && eventTime < headerCreatedAt;
  return ts;
}

function stepDshRecords(
  records: readonly SourcedRecord[],
  translation: DshTranslation,
  cursor: StepCursor,
  signal: AbortSignal | undefined,
  delta?: { readonly prev: DshIncrementalState; readonly seqLines: Map<number, number> }
): Result<"ok" | "reset", UnknownFormatGeneration> {
  const headerIsSeeded = delta?.prev.translation.header?.isSeeded === true;
  const headerCreatedAt = delta?.prev.translation.header?.createdAt;
  for (const record of records) {
    signal?.throwIfAborted();
    const event = dshEventOf(record.value);
    if (
      delta !== undefined &&
      requiresResetForEvent(event, headerIsSeeded, headerCreatedAt, cursor, delta.seqLines, delta.prev.maxLine)
    ) {
      return ok("reset");
    }
    const stepped = translation.step(record, advanceCursorTime(cursor, event?.time, headerCreatedAt));
    if (!stepped.ok) {
      return stepped;
    }
    if (delta !== undefined) {
      if (dshHeaderOf(record.value) === undefined && event?.seq !== undefined) {
        delta.seqLines.set(event.seq, record.line);
      }
      if (breaksMergedOrder(delta.prev, stepped.value)) {
        return ok("reset");
      }
    }
    cursor.maxLine = Math.max(cursor.maxLine, record.line);
  }
  return ok("ok");
}

function childStampHooks(
  platform: SessionPlatform,
  signal: AbortSignal | undefined,
  childFiles: ChildFileStamp[],
  unavailableChildren: UnavailableChild[]
): AttachDshChildrenHooks {
  return {
    onMissing: (parentPath, childId) => unavailableChildren.push({ parentPath, childId }),
    onResolvedPath: async (parentPath, childPath, childId) => {
      const s = await platform.fs
        .stat(childPath, { followSymlinks: true })
        .catch(() => (signal?.throwIfAborted(), undefined));
      if (s?.kind === "file") {
        childFiles.push({ path: childPath, size: s.size, mtimeMs: s.mtimeMs, identity: s.identity });
      } else {
        unavailableChildren.push({ parentPath, childId });
      }
    }
  };
}

async function loadDshCore(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined,
  collectState: boolean,
  progress: ReadProgress
): Promise<Result<{ readonly transcript: Transcript; readonly state?: DshIncrementalState }, SessionReadError>> {
  signal?.throwIfAborted();
  const initial = await readInitialSource(platform, ref, signal, collectState, progress);
  if (!initial.ok) {
    return initial;
  }
  const { bytes, identity, compressed, decoded: source } = initial.value;
  if (source.records.length === 0) {
    return err(unknownFormatGeneration(DSH_ID, { file: ref.path, offset: 0, length: 0, line: 1 }));
  }
  const inheritedSeedEndIndex = dshInheritedSeedEndIndex(source.records);
  const translation = createDshTranslation(
    definedFields({ retain: true, sessionId: ref.sessionId, inheritedSeedEndIndex })
  );
  const cursor: StepCursor = { lastTime: undefined, allTimeless: true, allSeedPrefix: false, maxLine: 0 };
  const ran = stepDshRecords(source.records, translation, cursor, signal);
  if (!ran.ok) {
    return ran;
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
    collectState ? childStampHooks(platform, signal, childFiles, unavailableChildren) : undefined
  );
  appendAll(parsed.skipped, childSkipped);
  const maxChildEventTs = mergeDshEventGroups(parsed, eventGroups);
  const capabilities = dshCapabilities(parsed);
  const transcript = createTranscript(DSH_ID, capabilities, parsed);
  if (!collectState) {
    return ok({ transcript });
  }
  const seenToolCalls = new Set<string>();
  for (const ev of parsed.events) {
    if (ev.kind === "tool_call" && ev.agentId === undefined && ev.payload.callId) {
      seenToolCalls.add(`\0${ev.payload.callId}`);
    }
  }
  return ok({
    transcript,
    state: {
      path: ref.path,
      sessionId: ref.sessionId,
      compressed,
      mainCheckpoint: checkpointFromBytes(ref.path, bytes, source.rawOffset, bytes.byteLength, identity),
      mainLastObservedSize: bytes.byteLength,
      decodedOffset: source.decodedOffset,
      nextLine: source.nextLine,
      endedWithoutNewline: source.endedWithoutNewline,
      translation: translation.snapshot(),
      inheritedSeedEndIndex,
      ...cursor,
      allSeedPrefix: isLeadingSeedPrefix(source.records, inheritedSeedEndIndex),
      seenToolCalls,
      eventCount: parsed.events.length,
      hasMergedEvents: eventGroups.length > 1,
      maxChildEventTs,
      mergedEndedAt: parsed.session.endedAt,
      capabilitySet: new Set<Capability>(capabilities),
      agents: parsed.agents.map((lane) => ({ ...lane })),
      mainTranslateSkipped,
      mainJsonSkipped: source.skipped,
      trailingSkip: source.trailingSkip,
      childSkipped,
      childFiles,
      unavailableChildren
    }
  });
}

export async function loadDsh(
  platform: SessionPlatform,
  ref: SessionRef,
  options: LoadOptions = {}
): Promise<Result<Transcript, SessionReadError>> {
  const loaded = await loadDshCore(platform, ref, options.signal, false, readProgress(options.onProgress));
  return loaded.ok ? ok(loaded.value.transcript) : loaded;
}

function applyDeltaRecords(
  ref: SessionRef,
  prev: DshIncrementalState,
  delta: ParsedDelta,
  observedSize: number,
  signal: AbortSignal | undefined
):
  | { status: "reset" }
  | { status: "error"; error: UnknownFormatGeneration }
  | { status: "ok"; state: DshIncrementalState; events: TranscriptEvent[] } {
  const translation = createDshTranslation({
    retain: true,
    sessionId: ref.sessionId,
    inheritedSeedEndIndex: prev.inheritedSeedEndIndex,
    initial: prev.translation
  });
  const cursor: StepCursor = {
    lastTime: prev.lastTime,
    allTimeless: prev.allTimeless,
    allSeedPrefix: prev.allSeedPrefix,
    maxLine: prev.maxLine
  };
  const stepped = stepDshRecords(delta.records, translation, cursor, signal, {
    prev,
    seqLines: new Map(prev.translation.seqLines)
  });
  if (!stepped.ok) {
    return { status: "error", error: stepped.error };
  }
  if (stepped.value === "reset") {
    return { status: "reset" };
  }
  const events = translation.events;
  const seenToolCalls = new Set<string>(prev.seenToolCalls);
  markOrphanToolResults(events, seenToolCalls);
  for (let i = 0; i < events.length; i += 1) {
    events[i]!.seq = prev.eventCount + i;
  }
  const nextSnapshot = translation.snapshot();
  const capabilitySet = new Set<Capability>([
    ...prev.capabilitySet,
    ...dshCapabilities({
      events,
      agents: prev.agents,
      session: { systemPrompt: nextSnapshot.systemPrompt, tools: nextSnapshot.tools }
    })
  ]);
  const translateSkipped = translation.skipped.map(({ reason, record }) => ({ reason, source: record }));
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
      ...cursor,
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
  const full = async (): Promise<Result<AdapterTranscriptUpdate, SessionReadError>> => {
    const loaded = await loadDshCore(platform, ref, signal, true, progress);
    return loaded.ok
      ? ok({ kind: "reset", transcript: loaded.value.transcript, state: dshStateStore.save(loaded.value.state!) })
      : loaded;
  };
  const prev = dshStateStore.take(options.state, ref);
  if (prev === undefined) {
    return full();
  }
  const verify = await catchIoFailure(platform, ref.path, signal, (g) =>
    verifyFileCheckpoint(g, prev.mainCheckpoint, { signal })
  );
  if (!verify.ok) {
    return verify;
  }
  if (verify.value.status === "missing") {
    return err({ _tag: "SessionNotFound", path: ref.path });
  }
  if (
    verify.value.status === "changed" ||
    !(await verifyChildrenUnchanged(platform, prev, signal)) ||
    verify.value.stat.size < prev.mainLastObservedSize
  ) {
    return full();
  }
  const stat = verify.value.stat;
  // Only short-circuit with zero reads when there are no uncommitted trailing bytes (torn line/frame).
  if (stat.size === prev.mainCheckpoint.offset) {
    return ok(buildAppendUpdate(prev, [], ref.sessionId));
  }
  const startOffset = prev.mainCheckpoint.offset;
  const readResult = await catchIoFailure(platform, ref.path, signal, (g) =>
    readBytes(g, ref.path, { start: startOffset, end: stat.size }, { signal, progress })
  );
  if (!readResult.ok) {
    return readResult;
  }
  const newBytes = readResult.value;
  if (newBytes.byteLength < stat.size - startOffset) {
    return full();
  }
  const observedSize = startOffset + newBytes.byteLength;
  const decoded = decodeDeltaBytes(platform, ref, prev, newBytes, stat.identity, signal);
  if (decoded.status === "idle") {
    return ok(buildAppendUpdate({ ...prev, mainLastObservedSize: observedSize }, [], ref.sessionId));
  }
  if (decoded.status === "reset") {
    return full();
  }
  const applied = applyDeltaRecords(ref, prev, decoded.delta, observedSize, signal);
  if (applied.status === "error") {
    return err(applied.error);
  }
  return applied.status === "reset" ? full() : ok(buildAppendUpdate(applied.state, applied.events, ref.sessionId));
}
