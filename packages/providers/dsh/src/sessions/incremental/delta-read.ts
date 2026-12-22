import {
  type FileCheckpoint,
  type JsonlReadPosition,
  type SessionPlatform,
  type SessionRef,
  type SkippedRecord,
  type SourcedRecord,
  advanceFileCheckpoint
} from "@rivus/agent-kit-sessions/spi";

import { decodeDshFrame, isDshFramePrefix, scanDshFrames, startsDshFrame } from "../../records/zstd.js";
import { pushParsedDshLine } from "../read.js";
import type { DshIncrementalState } from "./state.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export interface PlainSplitPosition {
  readonly rawOffset: number;
  readonly decodedOffset: number;
  readonly line: number;
  readonly awaitingNewline: boolean;
}

export type PlainSplitResult =
  | { readonly status: "changed" }
  | {
      readonly status: "ok";
      readonly records: SourcedRecord[];
      readonly skipped: SkippedRecord[];
      readonly trailingSkip: SkippedRecord | undefined;
      readonly position: PlainSplitPosition;
    };

/**
 * Splits raw UTF-8 bytes of a plain `.jsonl` dsh log strictly on `\n` (matching `readDshText` + `splitDshRecords`:
 * strips UTF-8 BOM only at file byte offset 0 and never strips `\r`) while tracking raw byte offsets for
 * `FileCheckpoint`, decoded byte offsets for `SourcePointer`, and mid-write trailing lines.
 */
export function splitDshPlainBytes(
  bytes: Uint8Array,
  file: string,
  from: PlainSplitPosition,
  signal: AbortSignal | undefined
): PlainSplitResult {
  let cursor = 0;
  let committedRawOffset = from.rawOffset;
  let committedDecodedOffset = from.decodedOffset;
  let committedLine = from.line;
  let awaitingNewline = from.awaitingNewline;

  if (awaitingNewline) {
    if (bytes.byteLength === 0) {
      return { status: "ok", records: [], skipped: [], trailingSkip: undefined, position: from };
    }
    if (bytes[0] !== 0x0a) {
      // Any non-LF byte appended to an already-emitted unterminated JSON line alters that line's text or length.
      return { status: "changed" };
    }
    cursor = 1;
    committedRawOffset += 1;
    committedDecodedOffset += 1;
    committedLine += 1;
    awaitingNewline = false;
  }

  const records: SourcedRecord[] = [];
  const skipped: SkippedRecord[] = [];
  let trailingSkip: SkippedRecord | undefined;

  let lineStart = cursor;
  let lineRawOffset = committedRawOffset;
  let lineDecodedOffset = committedDecodedOffset;
  let lineNumber = committedLine;

  while (lineStart < bytes.byteLength) {
    signal?.throwIfAborted();
    let lineEnd = lineStart;
    while (lineEnd < bytes.byteLength && bytes[lineEnd] !== 0x0a) {
      lineEnd += 1;
    }
    const terminated = lineEnd < bytes.byteLength;
    const rawSegmentLength = lineEnd - lineStart;
    // Match `readDshText` (`new TextDecoder().decode(wholeFile)`): strip UTF-8 BOM only at byte offset 0.
    const stripBom =
      lineRawOffset === 0 &&
      rawSegmentLength >= 3 &&
      bytes[lineStart] === 0xef &&
      bytes[lineStart + 1] === 0xbb &&
      bytes[lineStart + 2] === 0xbf;
    const lineText = decoder.decode(bytes.subarray(stripBom ? lineStart + 3 : lineStart, lineEnd));
    const decodedLength = encoder.encode(lineText).byteLength;

    if (lineText.trim().length === 0) {
      if (terminated) {
        committedRawOffset = lineRawOffset + rawSegmentLength + 1;
        committedDecodedOffset = lineDecodedOffset + decodedLength + 1;
        committedLine = lineNumber + 1;
        awaitingNewline = false;
      }
      // Unterminated whitespace waits at the start of the line so offset/line stay exact if completed later.
    } else {
      const source = { file, offset: lineDecodedOffset, length: decodedLength, line: lineNumber };
      try {
        records.push({ ...source, value: JSON.parse(lineText) as unknown });
        if (terminated) {
          committedRawOffset = lineRawOffset + rawSegmentLength + 1;
          committedDecodedOffset = lineDecodedOffset + decodedLength + 1;
          committedLine = lineNumber + 1;
          awaitingNewline = false;
        } else {
          committedRawOffset = lineRawOffset + rawSegmentLength;
          committedDecodedOffset = lineDecodedOffset + decodedLength;
          committedLine = lineNumber;
          awaitingNewline = true;
        }
      } catch {
        const skip: SkippedRecord = { reason: "invalid-json", source };
        if (terminated) {
          skipped.push(skip);
          committedRawOffset = lineRawOffset + rawSegmentLength + 1;
          committedDecodedOffset = lineDecodedOffset + decodedLength + 1;
          committedLine = lineNumber + 1;
          awaitingNewline = false;
        } else {
          // Hold committed offsets before the torn trailing line so completing it later parses without a reset.
          trailingSkip = skip;
        }
      }
    }

    if (!terminated) {
      break;
    }
    lineStart = lineEnd + 1;
    lineRawOffset += rawSegmentLength + 1;
    lineDecodedOffset += decodedLength + 1;
    lineNumber += 1;
  }

  return {
    status: "ok",
    records,
    skipped,
    trailingSkip,
    position: {
      rawOffset: committedRawOffset,
      decodedOffset: committedDecodedOffset,
      line: committedLine,
      awaitingNewline
    }
  };
}

interface ZstdFrameSplit {
  readonly records: SourcedRecord[];
  readonly skipped: SkippedRecord[];
  readonly decodedOffset: number;
  readonly nextLine: number;
  readonly endedWithoutNewline: boolean;
}

function splitDshFramePieces(
  pieces: readonly string[],
  file: string,
  startDecodedOffset: number,
  startLine: number,
  previouslyEndedWithoutNewline: boolean,
  signal: AbortSignal | undefined
): ZstdFrameSplit | undefined {
  let decodedOffset = startDecodedOffset;
  let nextLine = startLine;
  let endedWithoutNewline = previouslyEndedWithoutNewline;
  const records: SourcedRecord[] = [];
  const skipped: SkippedRecord[] = [];

  for (const piece of pieces) {
    signal?.throwIfAborted();
    if (piece.length === 0) {
      continue;
    }
    if (endedWithoutNewline) {
      // A previous frame did not end in `\n`, so this frame continues that line in full `readDshText`.
      return undefined;
    }
    const endsWithNewline = piece.endsWith("\n");
    const lines = piece.split("\n");
    const limit = endsWithNewline ? lines.length - 1 : lines.length;
    for (let i = 0; i < limit; i += 1) {
      const line = lines[i]!;
      const length = encoder.encode(line).byteLength;
      if (line.trim().length > 0) {
        const source = { file, offset: decodedOffset, length, line: nextLine, codec: "zstd" as const };
        pushParsedDshLine(line, source, records, skipped);
      }
      if (i < lines.length - 1) {
        decodedOffset += length + 1;
        nextLine += 1;
      } else {
        decodedOffset += length;
        endedWithoutNewline = true;
      }
    }
  }

  return { records, skipped, decodedOffset, nextLine, endedWithoutNewline };
}

export function trackZstdPosition(pieces: readonly string[]): {
  decodedOffset: number;
  nextLine: number;
  endedWithoutNewline: boolean;
} {
  let decodedOffset = 0;
  let nextLine = 1;
  let endedWithoutNewline = false;
  for (const piece of pieces) {
    if (piece.length === 0) {
      continue;
    }
    endedWithoutNewline = !piece.endsWith("\n");
    decodedOffset += encoder.encode(piece).byteLength;
    for (let i = 0; i < piece.length; i += 1) {
      if (piece.charCodeAt(i) === 0x0a) {
        nextLine += 1;
      }
    }
  }
  return { decodedOffset, nextLine, endedWithoutNewline };
}

export interface ParsedDelta {
  readonly records: SourcedRecord[];
  readonly jsonSkipped: SkippedRecord[];
  readonly trailingSkip: SkippedRecord | undefined;
  readonly checkpoint: FileCheckpoint;
  readonly decodedOffset: number;
  readonly nextLine: number;
  readonly frameEndedWithoutNewline: boolean;
  readonly plainPos: JsonlReadPosition;
  readonly plainDecodedOffset: number;
}

export type DecodeDeltaResult =
  | { readonly status: "reset" }
  | { readonly status: "idle" }
  | { readonly status: "ok"; readonly delta: ParsedDelta };

export function decodeDeltaBytes(
  platform: SessionPlatform,
  ref: SessionRef,
  prev: DshIncrementalState,
  newBytes: Uint8Array,
  identity: FileCheckpoint["identity"],
  signal: AbortSignal | undefined
): DecodeDeltaResult {
  const startOffset = prev.mainCheckpoint.offset;
  const observedSize = startOffset + newBytes.byteLength;

  if (!prev.compressed) {
    const split = splitDshPlainBytes(
      newBytes,
      ref.path,
      {
        rawOffset: startOffset,
        decodedOffset: prev.plainDecodedOffset,
        line: prev.plainPos.line,
        awaitingNewline: prev.plainPos.awaitingNewline
      },
      signal
    );
    if (split.status === "changed") {
      return { status: "reset" };
    }
    return {
      status: "ok",
      delta: {
        records: split.records,
        jsonSkipped: split.skipped,
        trailingSkip: split.trailingSkip,
        checkpoint: advanceFileCheckpoint(
          prev.mainCheckpoint,
          newBytes,
          split.position.rawOffset,
          observedSize,
          identity
        ),
        decodedOffset: prev.decodedOffset,
        nextLine: prev.nextLine,
        frameEndedWithoutNewline: prev.frameEndedWithoutNewline,
        plainPos: {
          offset: split.position.rawOffset,
          line: split.position.line,
          awaitingNewline: split.position.awaitingNewline
        },
        plainDecodedOffset: split.position.decodedOffset
      }
    };
  }

  if (isDshFramePrefix(newBytes)) {
    return { status: "idle" };
  }
  if (!startsDshFrame(newBytes)) {
    return { status: "reset" };
  }
  const frames = scanDshFrames(newBytes);
  if (frames === undefined) {
    return { status: "reset" };
  }
  if (frames.length === 0) {
    return { status: "idle" };
  }
  if (platform.decompress === undefined) {
    return { status: "reset" };
  }
  const pieces: string[] = [];
  for (const frame of frames) {
    signal?.throwIfAborted();
    const piece = decodeDshFrame(platform, newBytes, frame);
    if (piece === undefined) {
      return { status: "reset" };
    }
    pieces.push(piece);
  }
  const split = splitDshFramePieces(
    pieces,
    ref.path,
    prev.decodedOffset,
    prev.nextLine,
    prev.frameEndedWithoutNewline,
    signal
  );
  if (split === undefined) {
    return { status: "reset" };
  }
  const newRawOffset = startOffset + frames[frames.length - 1]!.end;
  return {
    status: "ok",
    delta: {
      records: split.records,
      jsonSkipped: split.skipped,
      trailingSkip: undefined,
      checkpoint: advanceFileCheckpoint(prev.mainCheckpoint, newBytes, newRawOffset, observedSize, identity),
      decodedOffset: split.decodedOffset,
      nextLine: split.nextLine,
      frameEndedWithoutNewline: split.endedWithoutNewline,
      plainPos: prev.plainPos,
      plainDecodedOffset: prev.plainDecodedOffset
    }
  };
}
