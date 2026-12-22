import { definedFields } from "@rivus/agent-kit-catalog/public";
import { type FileIdentity, type FileStat, splitLines } from "@rivus/agent-kit-platform/public";

import type { SkippedRecord, SourcedRecord } from "../../../domain/transcript/value-objects/source-pointer.js";
import type { SessionPlatform } from "../../spi.js";
import { type ReadOptions, readBytes } from "./read-file.js";

/** Number of leading raw bytes sampled to detect in-place header/prefix rewrites. */
export const CHECKPOINT_PREFIX_BYTES = 256;

/** Number of trailing raw bytes before `offset` sampled to detect in-place tail rewrites. */
export const CHECKPOINT_TAIL_BYTES = 64;

/**
 * Lightweight file integrity checkpoint used by incremental transcript readers to verify that a file has only
 * grown since the previous read and has not been truncated, replaced, or rewritten in place.
 */
export interface FileCheckpoint {
  readonly path: string;
  /** Raw byte offset up to which complete content has been committed. */
  readonly offset: number;
  /** Total raw file size observed when this checkpoint was captured. */
  readonly size: number;
  readonly identity?: FileIdentity;
  /** First `<= CHECKPOINT_PREFIX_BYTES` raw bytes of the file, bounded by `offset`. */
  readonly prefix: Uint8Array;
  /** Last `<= CHECKPOINT_TAIL_BYTES` raw bytes immediately before `offset`. */
  readonly tail: Uint8Array;
}

export type FileCheckpointVerification =
  | { readonly status: "missing" }
  | { readonly status: "changed" }
  | { readonly status: "ok"; readonly stat: FileStat };

export function sameFileIdentity(a: FileIdentity | undefined, b: FileIdentity | undefined): boolean {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  for (let index = 0; index < a.byteLength; index += 1) {
    if (a[index] !== b[index]) {
      return false;
    }
  }
  return true;
}

/** Builds a `FileCheckpoint` directly from raw file bytes already in memory, with zero extra I/O. */
export function checkpointFromBytes(
  path: string,
  bytes: Uint8Array,
  offset: number,
  size: number,
  identity: FileIdentity | undefined
): FileCheckpoint {
  const clamped = Math.max(0, Math.min(offset, bytes.byteLength));
  const prefixLen = Math.min(clamped, CHECKPOINT_PREFIX_BYTES);
  const tailStart = Math.max(0, clamped - CHECKPOINT_TAIL_BYTES);
  return definedFields({
    path,
    offset: clamped,
    size,
    identity,
    prefix: Uint8Array.prototype.slice.call(bytes, 0, prefixLen),
    tail: Uint8Array.prototype.slice.call(bytes, tailStart, clamped)
  });
}

/**
 * Advances a checkpoint after reading `appendedBytes` starting at `previous.offset`, without re-reading the file.
 * `newOffset` must be `>= previous.offset` and `<= previous.offset + appendedBytes.byteLength`.
 */
export function advanceFileCheckpoint(
  previous: FileCheckpoint,
  appendedBytes: Uint8Array,
  newOffset: number,
  newSize: number,
  identity: FileIdentity | undefined
): FileCheckpoint {
  const consumedLen = Math.max(0, Math.min(newOffset - previous.offset, appendedBytes.byteLength));
  const consumed = appendedBytes.subarray(0, consumedLen);

  let prefix: Uint8Array;
  if (previous.prefix.byteLength >= CHECKPOINT_PREFIX_BYTES || consumedLen === 0) {
    prefix = previous.prefix;
  } else {
    const needed = Math.min(CHECKPOINT_PREFIX_BYTES - previous.prefix.byteLength, consumedLen);
    prefix = new Uint8Array(previous.prefix.byteLength + needed);
    prefix.set(previous.prefix, 0);
    prefix.set(consumed.subarray(0, needed), previous.prefix.byteLength);
  }

  let tail: Uint8Array;
  if (consumedLen === 0) {
    tail = previous.tail;
  } else if (consumedLen >= CHECKPOINT_TAIL_BYTES) {
    tail = Uint8Array.prototype.slice.call(consumed, consumedLen - CHECKPOINT_TAIL_BYTES);
  } else {
    const combinedLen = previous.tail.byteLength + consumedLen;
    const keepFromPrev = Math.max(0, Math.min(previous.tail.byteLength, CHECKPOINT_TAIL_BYTES - consumedLen));
    const prevStart = previous.tail.byteLength - keepFromPrev;
    tail = new Uint8Array(Math.min(combinedLen, CHECKPOINT_TAIL_BYTES));
    tail.set(previous.tail.subarray(prevStart), 0);
    tail.set(consumed, keepFromPrev);
  }

  return definedFields({
    path: previous.path,
    offset: previous.offset + consumedLen,
    size: newSize,
    identity,
    prefix,
    tail
  });
}

/**
 * Verifies that `checkpoint.path` still exists as the same file with unmodified prefix and previous tail bytes,
 * and has not shrunk below `checkpoint.offset`. Reads at most 320 bytes.
 */
export async function verifyFileCheckpoint(
  platform: SessionPlatform,
  checkpoint: FileCheckpoint,
  options: { readonly signal?: AbortSignal } = {}
): Promise<FileCheckpointVerification> {
  options.signal?.throwIfAborted();
  const stat = await platform.fs.stat(checkpoint.path, { followSymlinks: true });
  if (stat === undefined) {
    return { status: "missing" };
  }
  if (stat.kind !== "file" || stat.size < checkpoint.offset) {
    return { status: "changed" };
  }
  if (!sameFileIdentity(checkpoint.identity, stat.identity)) {
    return { status: "changed" };
  }
  if (checkpoint.offset === 0) {
    return { status: "ok", stat };
  }
  const prefix = await readBytes(platform, checkpoint.path, { start: 0, end: checkpoint.prefix.byteLength }, options);
  if (!bytesEqual(prefix, checkpoint.prefix)) {
    return { status: "changed" };
  }
  const tailStart = checkpoint.offset - checkpoint.tail.byteLength;
  if (checkpoint.offset <= checkpoint.prefix.byteLength) {
    if (!bytesEqual(prefix.subarray(tailStart, checkpoint.offset), checkpoint.tail)) {
      return { status: "changed" };
    }
  } else if (checkpoint.tail.byteLength > 0) {
    const tail = await readBytes(platform, checkpoint.path, { start: tailStart, end: checkpoint.offset }, options);
    if (!bytesEqual(tail, checkpoint.tail)) {
      return { status: "changed" };
    }
  }
  return { status: "ok", stat };
}

/** Read position inside an append-only JSONL file (UTF-8, `\n` or `\r\n`, optional BOM at offset 0). */
export interface JsonlReadPosition {
  /** Committed byte offset (after the last complete line terminator, or after an unterminated valid JSON line). */
  readonly offset: number;
  /** 1-based line number at `offset` (or the line number of the unterminated valid line when `awaitingNewline`). */
  readonly line: number;
  /** True when the last committed line was valid JSON without a trailing newline yet. */
  readonly awaitingNewline: boolean;
  /** True when that unterminated valid JSON line ended with a bare `\r` that a later `\n` would turn into CRLF. */
  readonly trailingCarriageReturn?: boolean;
}

export type JsonlDeltaResult =
  | { readonly status: "changed" }
  | {
      readonly status: "ok";
      readonly records: SourcedRecord[];
      /** Complete (terminated) lines that failed `JSON.parse`. */
      readonly skipped: SkippedRecord[];
      /** Unterminated final line that failed `JSON.parse`; kept separate because a later append may complete it. */
      readonly trailingSkip: SkippedRecord | undefined;
      readonly position: JsonlReadPosition;
      /** Raw bytes read from `[startOffset, endSize)` so callers can advance `FileCheckpoint` without re-reading. */
      readonly rawBytes: Uint8Array;
    };

async function* singleChunk(bytes: Uint8Array): AsyncGenerator<Uint8Array, void, undefined> {
  if (bytes.byteLength > 0) {
    yield bytes;
  }
}

/**
 * Reads newly appended JSONL bytes in `[from.offset, endSize)` and returns parsed records, complete-line skips,
 * any unterminated trailing `invalid-json` skip, and the next committed read position.
 */
export async function readJsonlDelta(
  platform: SessionPlatform,
  path: string,
  from: JsonlReadPosition,
  endSize: number,
  options: ReadOptions = {}
): Promise<JsonlDeltaResult> {
  if (endSize <= from.offset) {
    return {
      status: "ok",
      records: [],
      skipped: [],
      trailingSkip: undefined,
      position: from,
      rawBytes: new Uint8Array(0)
    };
  }

  const rawBytes = await readBytes(platform, path, { start: from.offset, end: endSize }, options);
  if (rawBytes.byteLength < endSize - from.offset) {
    // Concurrent truncation shrank the file between `stat` and `readBytes`.
    return { status: "changed" };
  }
  let slice = rawBytes;
  let startOffset = from.offset;
  let startLine = from.line;
  let awaitingNewline = from.awaitingNewline;
  let trailingCarriageReturn = from.trailingCarriageReturn === true;

  if (awaitingNewline) {
    const first = rawBytes[0];
    if (first === 0x0a) {
      if (trailingCarriageReturn) {
        // Appending `\n` onto a bare `\r` turns it into CRLF, shortening the previous line's `source.length` by 1.
        return { status: "changed" };
      }
      slice = rawBytes.subarray(1);
      startOffset += 1;
      startLine += 1;
      awaitingNewline = false;
      trailingCarriageReturn = false;
    } else if (first === 0x0d) {
      if (rawBytes.byteLength < 2 || rawBytes[1] !== 0x0a) {
        // A lone `\r` (without `\n` yet) extends the previous line's `source.length` in full `splitLines`.
        return { status: "changed" };
      }
      slice = rawBytes.subarray(2);
      startOffset += 2;
      startLine += 1;
      awaitingNewline = false;
      trailingCarriageReturn = false;
    } else {
      // Non-newline bytes appended onto an already-emitted unterminated JSON line mutate that line.
      return { status: "changed" };
    }
  }

  const records: SourcedRecord[] = [];
  const skipped: SkippedRecord[] = [];
  let trailingSkip: SkippedRecord | undefined;
  let committedOffset = startOffset;
  let committedLine = startLine;

  for await (const line of splitLines(singleChunk(slice), { startOffset, startLine })) {
    options.signal?.throwIfAborted();
    const terminated = line.terminator.length > 0;
    if (!line.text.trim()) {
      if (terminated) {
        committedOffset = line.offset + line.byteLength + line.terminator.length;
        committedLine = line.lineNumber + 1;
      }
      // Unterminated trailing whitespace waits at the start of the line so line numbers stay exact if completed later.
      continue;
    }
    const source = { file: path, offset: line.offset, length: line.byteLength, line: line.lineNumber };
    try {
      const value = JSON.parse(line.text) as unknown;
      records.push({ ...source, value });
      if (terminated) {
        committedOffset = line.offset + line.byteLength + line.terminator.length;
        committedLine = line.lineNumber + 1;
        trailingCarriageReturn = false;
      } else {
        committedOffset = line.offset + line.byteLength;
        committedLine = line.lineNumber;
        awaitingNewline = true;
        trailingCarriageReturn = line.text.endsWith("\r");
      }
    } catch {
      const skip: SkippedRecord = { reason: "invalid-json", source };
      if (terminated) {
        skipped.push(skip);
        committedOffset = line.offset + line.byteLength + line.terminator.length;
        committedLine = line.lineNumber + 1;
      } else {
        // Hold committed offset before the torn trailing line so completing it later parses cleanly without reset.
        trailingSkip = skip;
      }
    }
  }

  return {
    status: "ok",
    records,
    skipped,
    trailingSkip,
    position: definedFields({
      offset: committedOffset,
      line: committedLine,
      awaitingNewline,
      trailingCarriageReturn: trailingCarriageReturn ? true : undefined
    }),
    rawBytes
  };
}
