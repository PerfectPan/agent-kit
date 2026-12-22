import { err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptUpdate,
  type Capability,
  type IncrementalLoadOptions,
  type SessionPlatform,
  type SessionReadError,
  type SessionRef,
  type SkippedRecord,
  type TranscriptEvent,
  type UnknownFormatGeneration,
  catchIoFailure,
  readBytes,
  readProgress,
  verifyFileCheckpoint
} from "@rivus/agent-kit-sessions/spi";

import { type DshEventValue, dshCompactionOf, dshEventOf, dshHeaderOf } from "../records.js";
import { createDshTranslation } from "./events.js";
import { type ParsedDelta, decodeDeltaBytes } from "./incremental/delta-read.js";
import { loadDshFull } from "./incremental/full.js";
import {
  type DshIncrementalState,
  addDeltaCapabilities,
  buildAppendUpdate,
  lookupState,
  verifyChildrenUnchanged
} from "./incremental/state.js";

function shadowsPriorLine(
  event: DshEventValue,
  workingSeqLines: ReadonlyMap<number, number>,
  prevMaxLine: number
): boolean {
  const shadowedSeqs = dshCompactionOf(event.data)?.shadowedSeqs;
  if (shadowedSeqs === undefined) {
    return false;
  }
  for (const seq of shadowedSeqs) {
    if (seq === event.seq) {
      continue;
    }
    const targetLine = workingSeqLines.get(seq);
    if (targetLine !== undefined && targetLine <= prevMaxLine) {
      return true;
    }
  }
  return false;
}

function requiresResetForEvent(
  event: DshEventValue | undefined,
  headerIsSeeded: boolean,
  headerCreatedAt: number | undefined,
  workingAllSeedPrefix: boolean,
  workingAllTimeless: boolean,
  workingSeqLines: ReadonlyMap<number, number>,
  prevMaxLine: number
): boolean {
  if (event === undefined) {
    return false;
  }
  if (headerIsSeeded && event.type === "session/end-seed") {
    return true;
  }
  if (
    workingAllSeedPrefix &&
    headerCreatedAt !== undefined &&
    event.time !== undefined &&
    event.time < headerCreatedAt
  ) {
    return true;
  }
  if (event.type === "subagent/catalog") {
    return true;
  }
  if (workingAllTimeless && event.time !== undefined && event.time > 0) {
    return true;
  }
  if (event.type === "compaction/prune" || event.type === "compaction/summary") {
    return shadowsPriorLine(event, workingSeqLines, prevMaxLine);
  }
  return false;
}

function violatesMergedOrder(events: readonly TranscriptEvent[], maxChildEventTs: number | undefined): boolean {
  for (const emitted of events) {
    if (emitted.ts <= 0) {
      return true;
    }
    // Main lane is group 0 in `mergeLaneEvents`, so ties favor main over child lanes; require strictly greater `ts`.
    if (maxChildEventTs !== undefined && emitted.ts <= maxChildEventTs) {
      return true;
    }
  }
  return false;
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
  let workingMaxLine = prev.maxLine;
  let workingLastTime = prev.lastTime;
  let workingAllTimeless = prev.allTimeless;
  let workingAllSeedPrefix = prev.allSeedPrefix;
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
        workingAllSeedPrefix,
        workingAllTimeless,
        workingSeqLines,
        prev.maxLine
      )
    ) {
      return { status: "reset" };
    }

    const ts = event?.time ?? workingLastTime ?? 1;
    workingLastTime = ts;
    if (event?.time !== undefined && event.time > 0) {
      workingAllTimeless = false;
    }
    if (
      workingAllSeedPrefix &&
      (event?.time === undefined || (headerCreatedAt !== undefined && event.time >= headerCreatedAt))
    ) {
      workingAllSeedPrefix = false;
    }

    const stepped = translation.step(record, ts);
    if (!stepped.ok) {
      return { status: "error", error: stepped.error };
    }
    if (dshHeaderOf(record.value) === undefined && event?.seq !== undefined) {
      workingSeqLines.set(event.seq, record.line);
    }
    if (record.line > workingMaxLine) {
      workingMaxLine = record.line;
    }
    if (prev.hasMergedEvents && violatesMergedOrder(stepped.value, prev.maxChildEventTs)) {
      return { status: "reset" };
    }
  }

  const deltaEvents = translation.events;
  const nextSeenToolCalls = new Set<string>(prev.seenToolCalls);
  for (let i = 0; i < deltaEvents.length; i += 1) {
    const ev = deltaEvents[i]!;
    ev.seq = prev.eventCount + i;
    if (ev.kind === "tool_call" && ev.payload.callId) {
      nextSeenToolCalls.add(ev.payload.callId);
    } else if (ev.kind === "tool_result" && !nextSeenToolCalls.has(ev.payload.callId)) {
      ev.payload.orphan = true;
    }
  }

  const nextSnapshot = translation.snapshot();
  const nextCapabilities = new Set<Capability>(prev.capabilitySet);
  addDeltaCapabilities(nextCapabilities, deltaEvents, nextSnapshot);
  const deltaTranslateSkipped: SkippedRecord[] = translation.skipped.map(({ reason, record }) => ({
    reason,
    source: record
  }));

  return {
    status: "ok",
    events: deltaEvents,
    state: {
      path: ref.path,
      sessionId: ref.sessionId,
      compressed: prev.compressed,
      mainCheckpoint: delta.checkpoint,
      mainLastObservedSize: observedSize,
      decodedOffset: delta.decodedOffset,
      nextLine: delta.nextLine,
      frameEndedWithoutNewline: delta.frameEndedWithoutNewline,
      plainPos: delta.plainPos,
      plainDecodedOffset: delta.plainDecodedOffset,
      translation: nextSnapshot,
      inheritedSeedEndIndex: prev.inheritedSeedEndIndex,
      allSeedPrefix: workingAllSeedPrefix,
      maxLine: workingMaxLine,
      lastTime: workingLastTime,
      allTimeless: workingAllTimeless,
      seenToolCalls: nextSeenToolCalls,
      eventCount: prev.eventCount + deltaEvents.length,
      hasMergedEvents: prev.hasMergedEvents,
      maxChildEventTs: prev.maxChildEventTs,
      mergedEndedAt: prev.mergedEndedAt,
      capabilitySet: nextCapabilities,
      agents: prev.agents,
      mainTranslateSkipped: [...prev.mainTranslateSkipped, ...deltaTranslateSkipped],
      mainJsonSkipped: [...prev.mainJsonSkipped, ...delta.jsonSkipped],
      trailingSkip: delta.trailingSkip,
      childSkipped: prev.childSkipped,
      childFiles: prev.childFiles,
      unavailableChildren: prev.unavailableChildren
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

  const prev = lookupState(options.state, ref);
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

  if (!(await verifyChildrenUnchanged(platform, prev, signal))) {
    return loadDshFull(platform, ref, options, progress);
  }
  if (stat.size < prev.mainLastObservedSize) {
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
