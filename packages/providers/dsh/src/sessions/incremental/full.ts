import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptUpdate,
  type Capability,
  type IncrementalLoadOptions,
  type JsonlReadPosition,
  type ReadProgress,
  type SessionPlatform,
  type SessionReadError,
  type SessionRef,
  type SkippedRecord,
  type SourcedRecord,
  type TranscriptEvent,
  catchIoFailure,
  checkpointFromBytes,
  createTranscript,
  readBytes,
  readFailed,
  unknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";

import { DSH_ID } from "../../facts.js";
import { dshIsCompressed, dshSessionIdOf } from "../../layout.js";
import { type DshSubagentCatalogValue, dshEventOf } from "../../records.js";
import { decodeDshFrame, scanDshFrames } from "../../records/zstd.js";
import { attachDshChildren, mergeDshEventGroups } from "../children.js";
import { createDshTranslation, dshCapabilities, dshInheritedSeedEndIndex } from "../events.js";
import { splitDshRecords } from "../read.js";
import { appendAll, undecodable } from "../summarize.js";
import { splitDshPlainBytes, trackZstdPosition } from "./delta-read.js";
import {
  type ChildFileStamp,
  type DshIncrementalState,
  type UnavailableChild,
  isLeadingSeedPrefix,
  issueToken,
  orderedCapabilities
} from "./state.js";

interface DecodedInitialSource {
  readonly records: SourcedRecord[];
  readonly mainJsonSkipped: SkippedRecord[];
  readonly trailingSkip: SkippedRecord | undefined;
  readonly mainRawOffset: number;
  readonly decodedOffset: number;
  readonly nextLine: number;
  readonly frameEndedWithoutNewline: boolean;
  readonly plainPos: JsonlReadPosition;
  readonly plainDecodedOffset: number;
}

function decodeInitialSource(
  platform: SessionPlatform,
  ref: SessionRef,
  bytes: Uint8Array,
  compressed: boolean,
  signal: AbortSignal | undefined
): Result<DecodedInitialSource, SessionReadError> {
  if (compressed) {
    const frames = scanDshFrames(bytes);
    if (frames === undefined || frames.length === 0) {
      return err(readFailed(ref.path, "the session file could not be decoded"));
    }
    if (platform.decompress === undefined) {
      return err(undecodable(ref.path, "no-decompressor"));
    }
    const pieces: string[] = [];
    for (const frame of frames) {
      signal?.throwIfAborted();
      const piece = decodeDshFrame(platform, bytes, frame);
      if (piece === undefined) {
        return err(undecodable(ref.path, "decode-failed"));
      }
      pieces.push(piece);
    }
    const tracked = trackZstdPosition(pieces);
    const split = splitDshRecords(pieces.join(""), ref.path, "zstd");
    return ok({
      records: split.records,
      mainJsonSkipped: split.skipped,
      trailingSkip: undefined,
      mainRawOffset: frames[frames.length - 1]!.end,
      decodedOffset: tracked.decodedOffset,
      nextLine: tracked.nextLine,
      frameEndedWithoutNewline: tracked.endedWithoutNewline,
      plainPos: { offset: 0, line: 1, awaitingNewline: false },
      plainDecodedOffset: 0
    });
  }

  const split = splitDshPlainBytes(
    bytes,
    ref.path,
    { rawOffset: 0, decodedOffset: 0, line: 1, awaitingNewline: false },
    signal
  );
  if (split.status === "changed") {
    return err(readFailed(ref.path, "the session file could not be decoded"));
  }
  return ok({
    records: split.records,
    mainJsonSkipped: split.skipped,
    trailingSkip: split.trailingSkip,
    mainRawOffset: split.position.rawOffset,
    decodedOffset: 0,
    nextLine: 1,
    frameEndedWithoutNewline: false,
    plainPos: {
      offset: split.position.rawOffset,
      line: split.position.line,
      awaitingNewline: split.position.awaitingNewline
    },
    plainDecodedOffset: split.position.decodedOffset
  });
}

async function attachChildrenWithStamps(
  platform: SessionPlatform,
  rootPath: string,
  rootEntries: readonly DshSubagentCatalogValue[],
  visited: Set<string>,
  parsedAgents: ReturnType<ReturnType<typeof createDshTranslation>["finish"]>["agents"],
  eventGroups: (readonly TranscriptEvent[])[],
  childSkipped: SkippedRecord[],
  childFiles: ChildFileStamp[],
  unavailableChildren: UnavailableChild[],
  signal: AbortSignal | undefined
): Promise<void> {
  await attachDshChildren(platform, rootPath, rootEntries, visited, parsedAgents, eventGroups, childSkipped, signal, {
    onMissing: (parentPath, childId) => {
      unavailableChildren.push({ parentPath, childId });
    },
    onResolvedPath: async (parentPath, childPath, childId) => {
      let childStat;
      try {
        childStat = await platform.fs.stat(childPath, { followSymlinks: true });
      } catch {
        signal?.throwIfAborted();
        childStat = undefined;
      }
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
  });
}

export async function loadDshFull(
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
    definedFields({
      retain: true,
      sessionId: ref.sessionId,
      inheritedSeedEndIndex
    })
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
    const ts = event?.time ?? lastTime ?? 1;
    lastTime = ts;
    if (record.line > maxLine) {
      maxLine = record.line;
    }
    const stepped = translation.step(record, ts);
    if (!stepped.ok) {
      return stepped;
    }
  }

  const parsed = translation.finish();
  const mainTranslateSkipped: SkippedRecord[] = [...parsed.skipped];
  appendAll(parsed.skipped, source.mainJsonSkipped);
  if (source.trailingSkip !== undefined) {
    parsed.skipped.push(source.trailingSkip);
  }

  const visited = new Set<string>([parsed.session.id, dshSessionIdOf(ref.path)]);
  const eventGroups: (readonly TranscriptEvent[])[] = [parsed.events];
  const childSkipped: SkippedRecord[] = [];
  const childFiles: ChildFileStamp[] = [];
  const unavailableChildren: UnavailableChild[] = [];
  await attachChildrenWithStamps(
    platform,
    ref.path,
    translation.subagents(),
    visited,
    parsed.agents,
    eventGroups,
    childSkipped,
    childFiles,
    unavailableChildren,
    signal
  );
  appendAll(parsed.skipped, childSkipped);

  const hasMergedEvents = eventGroups.length > 1;
  const maxChildEventTs = mergeDshEventGroups(parsed, eventGroups);

  const seenToolCalls = new Set<string>();
  for (const event of parsed.events) {
    if (event.kind === "tool_call" && event.agentId === undefined && event.payload.callId) {
      seenToolCalls.add(event.payload.callId);
    }
  }

  const capabilitySet = new Set<Capability>(dshCapabilities(parsed));
  const transcript = createTranscript(DSH_ID, orderedCapabilities(capabilitySet), parsed);
  const nextState: DshIncrementalState = {
    path: ref.path,
    sessionId: ref.sessionId,
    compressed,
    mainCheckpoint: checkpointFromBytes(ref.path, bytes, source.mainRawOffset, bytes.byteLength, stat.identity),
    mainLastObservedSize: bytes.byteLength,
    decodedOffset: source.decodedOffset,
    nextLine: source.nextLine,
    frameEndedWithoutNewline: source.frameEndedWithoutNewline,
    plainPos: source.plainPos,
    plainDecodedOffset: source.plainDecodedOffset,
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
    mainJsonSkipped: source.mainJsonSkipped,
    trailingSkip: source.trailingSkip,
    childSkipped,
    childFiles,
    unavailableChildren
  };

  return ok({ kind: "reset", transcript, state: issueToken(nextState) });
}
