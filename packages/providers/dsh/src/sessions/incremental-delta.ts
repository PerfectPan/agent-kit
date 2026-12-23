import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptAppend,
  type Capability,
  type FileCheckpoint,
  type IncrementalStateStore,
  type Lane,
  type ReadProgress,
  type SessionPlatform,
  type SessionReadError,
  type SessionRef,
  type SkippedRecord,
  type SourcedRecord,
  advanceFileCheckpoint,
  catchIoFailure,
  createIncrementalStateStore,
  readBytes,
  readFailed,
  sameFileIdentity
} from "@rivus/agent-kit-sessions/spi";

import { DSH_ID } from "../facts.js";
import { dshIsCompressed, resolveDshChildPath } from "../layout.js";
import { dshEventOf, dshHeaderOf } from "../records.js";
import { decodeDshFrame, isDshFramePrefix, scanDshFrames } from "../records/zstd.js";
import { DSH_CAPABILITIES, type DshTranslationSnapshot } from "./events.js";
import { splitDshRecords } from "./read.js";
import { appendAll, undecodable } from "./summarize.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export interface ChildFileStamp {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly identity: FileCheckpoint["identity"];
}
export interface UnavailableChild {
  readonly parentPath: string;
  readonly childId: string;
}
export interface DshIncrementalState {
  readonly path: string;
  readonly sessionId: string | undefined;
  readonly compressed: boolean;
  readonly mainCheckpoint: FileCheckpoint;
  readonly mainLastObservedSize: number;
  readonly decodedOffset: number;
  readonly nextLine: number;
  /** True when the last committed plain line or zstd frame lacked a trailing `\n`; further growth triggers reset. */
  readonly endedWithoutNewline: boolean;
  readonly translation: DshTranslationSnapshot;
  readonly inheritedSeedEndIndex: number;
  readonly allSeedPrefix: boolean;
  readonly maxLine: number;
  readonly lastTime: number | undefined;
  readonly allTimeless: boolean;
  readonly seenToolCalls: ReadonlySet<string>;
  readonly eventCount: number;
  readonly hasMergedEvents: boolean;
  readonly maxChildEventTs: number | undefined;
  readonly mergedEndedAt: number | undefined;
  readonly capabilitySet: ReadonlySet<Capability>;
  readonly agents: readonly Lane[];
  readonly mainTranslateSkipped: readonly SkippedRecord[];
  readonly mainJsonSkipped: readonly SkippedRecord[];
  readonly trailingSkip: SkippedRecord | undefined;
  readonly childSkipped: readonly SkippedRecord[];
  readonly childFiles: readonly ChildFileStamp[];
  readonly unavailableChildren: readonly UnavailableChild[];
}
export interface DecodedChunk {
  readonly records: SourcedRecord[];
  readonly skipped: SkippedRecord[];
  readonly trailingSkip: SkippedRecord | undefined;
  readonly rawOffset: number;
  readonly decodedOffset: number;
  readonly nextLine: number;
  readonly endedWithoutNewline: boolean;
}
export interface ParsedDelta extends DecodedChunk {
  readonly checkpoint: FileCheckpoint;
}
export type DecodeDeltaResult =
  | { readonly status: "reset" }
  | { readonly status: "idle" }
  | { readonly status: "ok"; readonly delta: ParsedDelta };

export const dshStateStore: IncrementalStateStore<DshIncrementalState> =
  createIncrementalStateStore<DshIncrementalState>();

export function buildAppendUpdate(
  state: DshIncrementalState,
  events: AdapterTranscriptAppend["events"],
  fallbackId: string | undefined
): AdapterTranscriptAppend {
  const { translation: snap, hasMergedEvents, mergedEndedAt } = state;
  const endedAt =
    hasMergedEvents && mergedEndedAt !== undefined
      ? Math.max(snap.endedAt ?? mergedEndedAt, mergedEndedAt)
      : snap.endedAt;
  const skipped: SkippedRecord[] = [...state.mainTranslateSkipped, ...state.mainJsonSkipped];
  if (state.trailingSkip !== undefined) {
    skipped.push(state.trailingSkip);
  }
  appendAll(skipped, state.childSkipped);
  return {
    kind: "append",
    agent: DSH_ID,
    session: definedFields({
      id: snap.header?.id ?? fallbackId ?? "unknown",
      title: snap.title,
      cwd: snap.header?.cwd,
      startedAt: snap.startedAt,
      endedAt,
      systemPrompt: snap.systemPrompt,
      tools: snap.tools === undefined ? undefined : [...snap.tools]
    }),
    capabilities: DSH_CAPABILITIES.filter((cap) => state.capabilitySet.has(cap)),
    agents: state.agents.map((lane) => ({ ...lane })),
    events,
    skipped,
    state: dshStateStore.save(state)
  };
}

export function isLeadingSeedPrefix(records: readonly SourcedRecord[], inheritedSeedEndIndex: number): boolean {
  const header = records[0] === undefined ? undefined : dshHeaderOf(records[0].value);
  if (header?.isSeeded !== true || header.createdAt === undefined || inheritedSeedEndIndex !== records.length - 1) {
    return false;
  }
  return records.slice(1).every((record) => dshEventOf(record.value)?.type !== "session/end-seed");
}

// Relies on child file stat (size/mtimeMs/identity) rather than re-reading child bytes on every poll;
// same-size, same-inode in-place overwrites within a single mtime tick are not detected.
export async function verifyChildrenUnchanged(
  platform: SessionPlatform,
  state: DshIncrementalState,
  signal: AbortSignal | undefined
): Promise<boolean> {
  try {
    for (const child of state.childFiles) {
      signal?.throwIfAborted();
      const s = await platform.fs.stat(child.path, { followSymlinks: true });
      if (
        s?.kind !== "file" ||
        s.size !== child.size ||
        s.mtimeMs !== child.mtimeMs ||
        !sameFileIdentity(child.identity, s.identity)
      ) {
        return false;
      }
    }
    for (const missing of state.unavailableChildren) {
      signal?.throwIfAborted();
      if ((await resolveDshChildPath(platform, missing.parentPath, missing.childId, signal)) !== undefined) {
        return false;
      }
    }
    return true;
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

function shiftRecords(
  records: readonly SourcedRecord[],
  skipped: readonly SkippedRecord[],
  startDecoded: number,
  startLine: number
): void {
  if (startDecoded === 0 && startLine === 1) {
    return;
  }
  const lineDelta = startLine - 1;
  for (const record of records) {
    record.offset += startDecoded;
    record.line += lineDelta;
  }
  for (const skip of skipped) {
    skip.source.offset += startDecoded;
    skip.source.line += lineDelta;
  }
}

/**
 * Splits raw UTF-8 bytes of a plain `.jsonl` dsh log strictly on `\n` (matching `readDshText` + `splitDshRecords`:
 * strips UTF-8 BOM only at byte offset 0 and never strips `\r`). Complete lines go through `splitDshRecords`; at most
 * one unterminated trailing line is parsed separately so torn invalid JSON stays uncommitted for retry.
 */
function splitDshPlainBytes(
  bytes: Uint8Array,
  file: string,
  startRaw: number,
  startDecoded: number,
  startLine: number
): DecodedChunk {
  const bom =
    startRaw === 0 && bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const body = bom === 0 ? bytes : bytes.subarray(bom);
  const lastNl = body.lastIndexOf(0x0a);

  let records: SourcedRecord[] = [];
  let skipped: SkippedRecord[] = [];
  let rawOffset = startRaw;
  let decodedOffset = startDecoded;
  let nextLine = startLine;

  if (lastNl !== -1) {
    const completeText = decoder.decode(body.subarray(0, lastNl));
    const complete = splitDshRecords(completeText, file, undefined);
    shiftRecords(complete.records, complete.skipped, startDecoded, startLine);
    records = complete.records;
    skipped = complete.skipped;
    rawOffset = startRaw + bom + lastNl + 1;
    decodedOffset = startDecoded + encoder.encode(completeText).byteLength + 1;
    nextLine = startLine + completeText.split("\n").length;
  }

  let trailingSkip: SkippedRecord | undefined;
  let endedWithoutNewline = false;
  const tailText = decoder.decode(lastNl === -1 ? body : body.subarray(lastNl + 1));
  if (tailText.trim().length > 0) {
    const decodedLen = encoder.encode(tailText).byteLength;
    const source = { file, offset: decodedOffset, length: decodedLen, line: nextLine };
    try {
      records.push({ ...source, value: JSON.parse(tailText) as unknown });
      rawOffset = startRaw + bytes.byteLength;
      decodedOffset += decodedLen;
      endedWithoutNewline = true;
    } catch {
      trailingSkip = { reason: "invalid-json", source };
    }
  }
  return { records, skipped, trailingSkip, rawOffset, decodedOffset, nextLine, endedWithoutNewline };
}

type ZstdDecode =
  | { readonly status: "invalid" | "empty" }
  | { readonly status: "error"; readonly error: SessionReadError }
  | { readonly status: "ok"; readonly pieces: string[]; readonly endOffset: number };

function decodeZstdFrames(
  platform: SessionPlatform,
  path: string,
  bytes: Uint8Array,
  signal: AbortSignal | undefined
): ZstdDecode {
  const frames = scanDshFrames(bytes);
  if (frames === undefined || frames.length === 0) {
    return { status: frames === undefined ? "invalid" : "empty" };
  }
  if (platform.decompress === undefined) {
    return { status: "error", error: undecodable(path, "no-decompressor") };
  }
  const pieces: string[] = [];
  for (const frame of frames) {
    signal?.throwIfAborted();
    const piece = decodeDshFrame(platform, bytes, frame);
    if (piece === undefined) {
      return { status: "error", error: undecodable(path, "decode-failed") };
    }
    pieces.push(piece);
  }
  return { status: "ok", pieces, endOffset: frames[frames.length - 1]!.end };
}

function splitZstdPieces(
  pieces: readonly string[],
  file: string,
  rawOffset: number,
  startDecoded: number,
  startLine: number,
  wasUnterminated: boolean,
  requireFrameNewlines: boolean
): DecodedChunk | undefined {
  const nonEmpty = pieces.filter((piece) => piece.length > 0);
  if (nonEmpty.length === 0) {
    return {
      records: [],
      skipped: [],
      trailingSkip: undefined,
      rawOffset,
      decodedOffset: startDecoded,
      nextLine: startLine,
      endedWithoutNewline: wasUnterminated
    };
  }
  // Full `readDshText` joins frames verbatim, so any frame lacking `\n` followed by another frame alters that line.
  if (requireFrameNewlines && (wasUnterminated || nonEmpty.slice(0, -1).some((piece) => !piece.endsWith("\n")))) {
    return undefined;
  }
  const text = nonEmpty.join("");
  const split = splitDshRecords(text, file, "zstd");
  shiftRecords(split.records, split.skipped, startDecoded, startLine);
  return {
    records: split.records,
    skipped: split.skipped,
    trailingSkip: undefined,
    rawOffset,
    decodedOffset: startDecoded + encoder.encode(text).byteLength,
    nextLine: startLine + text.split("\n").length - 1,
    endedWithoutNewline: !nonEmpty.at(-1)!.endsWith("\n")
  };
}

export async function readInitialSource(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined,
  collectState: boolean,
  progress: ReadProgress
): Promise<
  Result<
    { bytes: Uint8Array; identity: FileCheckpoint["identity"]; compressed: boolean; decoded: DecodedChunk },
    SessionReadError
  >
> {
  let identity: FileCheckpoint["identity"];
  if (collectState) {
    const stat = await catchIoFailure(platform, ref.path, signal, (g) => g.fs.stat(ref.path, { followSymlinks: true }));
    if (!stat.ok) {
      return stat;
    }
    if (stat.value === undefined) {
      return err({ _tag: "SessionNotFound", path: ref.path });
    }
    identity = stat.value.identity;
  }
  const bytes = await catchIoFailure(platform, ref.path, signal, (g) =>
    readBytes(g, ref.path, { start: 0 }, definedFields({ signal, progress }))
  );
  if (!bytes.ok) {
    return bytes;
  }
  const compressed = dshIsCompressed(ref.path);
  if (!compressed) {
    return ok({
      bytes: bytes.value,
      identity,
      compressed,
      decoded: splitDshPlainBytes(bytes.value, ref.path, 0, 0, 1)
    });
  }
  const zstd = decodeZstdFrames(platform, ref.path, bytes.value, signal);
  if (zstd.status !== "ok") {
    return err(zstd.status === "error" ? zstd.error : readFailed(ref.path, "the session file could not be decoded"));
  }
  return ok({
    bytes: bytes.value,
    identity,
    compressed,
    decoded: splitZstdPieces(zstd.pieces, ref.path, zstd.endOffset, 0, 1, false, false)!
  });
}

export function decodeDeltaBytes(
  platform: SessionPlatform,
  ref: SessionRef,
  prev: DshIncrementalState,
  newBytes: Uint8Array,
  identity: FileCheckpoint["identity"],
  signal: AbortSignal | undefined
): DecodeDeltaResult {
  const startOffset = prev.mainCheckpoint.offset;
  let split: DecodedChunk | undefined;
  if (!prev.compressed) {
    if (prev.endedWithoutNewline) {
      return { status: "reset" };
    }
    split = splitDshPlainBytes(newBytes, ref.path, startOffset, prev.decodedOffset, prev.nextLine);
  } else {
    if (isDshFramePrefix(newBytes)) {
      return { status: "idle" };
    }
    const zstd = decodeZstdFrames(platform, ref.path, newBytes, signal);
    if (zstd.status !== "ok") {
      return { status: zstd.status === "empty" ? "idle" : "reset" };
    }
    split = splitZstdPieces(
      zstd.pieces,
      ref.path,
      startOffset + zstd.endOffset,
      prev.decodedOffset,
      prev.nextLine,
      prev.endedWithoutNewline,
      true
    );
  }
  if (split === undefined) {
    return { status: "reset" };
  }
  const checkpoint = advanceFileCheckpoint(
    prev.mainCheckpoint,
    newBytes,
    split.rawOffset,
    startOffset + newBytes.byteLength,
    identity
  );
  return { status: "ok", delta: { ...split, checkpoint } };
}
