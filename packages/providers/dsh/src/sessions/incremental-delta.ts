import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type AdapterTranscriptAppend,
  type Capability,
  type FileCheckpoint,
  type IncrementalStateStore,
  type Lane,
  type SessionPlatform,
  type SessionReadError,
  type SessionRef,
  type SkippedRecord,
  type SourcedRecord,
  type TranscriptEvent,
  advanceFileCheckpoint,
  createIncrementalStateStore,
  detectEventCapabilities,
  readFailed,
  sameFileIdentity
} from "@rivus/agent-kit-sessions/spi";

import { DSH_ID } from "../facts.js";
import { resolveDshChildPath } from "../layout.js";
import { dshEventOf, dshHeaderOf } from "../records.js";
import { decodeDshFrame, isDshFramePrefix, scanDshFrames } from "../records/zstd.js";
import type { DshTranslationSnapshot } from "./events.js";
import { splitDshRecords } from "./read.js";
import { appendAll, undecodable } from "./summarize.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
/** Exact capability ordering produced by `dshCapabilities` (`detectEventCapabilities` followed by dsh extras). */
const CAPABILITY_ORDER: readonly Capability[] = [
  "requests",
  "usage",
  "reasoning",
  "compaction",
  "compactionTokens",
  "durations",
  "subagents",
  "hooks",
  "systemPrompt",
  "toolSchemas"
];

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

export function orderedCapabilities(set: ReadonlySet<Capability>): Capability[] {
  return CAPABILITY_ORDER.filter((cap) => set.has(cap));
}

export function addDeltaCapabilities(
  target: Set<Capability>,
  events: readonly TranscriptEvent[],
  snapshot: DshTranslationSnapshot
): void {
  for (const cap of detectEventCapabilities(events)) {
    target.add(cap);
  }
  if (events.some((event) => event.kind === "request" && event.payload.durationMs !== undefined)) {
    target.add("durations");
  }
  if (events.some((event) => event.kind === "hook")) {
    target.add("hooks");
  }
  if (snapshot.systemPrompt !== undefined) {
    target.add("systemPrompt");
  }
  if (snapshot.tools !== undefined) {
    target.add("toolSchemas");
  }
}

export function buildAppendUpdate(
  state: DshIncrementalState,
  events: TranscriptEvent[],
  fallbackId: string | undefined
): AdapterTranscriptAppend {
  const { translation: snap, hasMergedEvents, mergedEndedAt } = state;
  const endedAt =
    hasMergedEvents && mergedEndedAt !== undefined
      ? snap.endedAt === undefined
        ? mergedEndedAt
        : Math.max(snap.endedAt, mergedEndedAt)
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
    capabilities: orderedCapabilities(state.capabilitySet),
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

/**
 * Splits raw UTF-8 bytes of a plain `.jsonl` dsh log strictly on `\n` (matching `readDshText` + `splitDshRecords`:
 * strips UTF-8 BOM only at byte offset 0 and never strips `\r`). Callers reset on growth after an unterminated
 * valid JSON line, while keeping torn invalid JSON uncommitted for retry.
 */
function splitDshPlainBytes(
  bytes: Uint8Array,
  file: string,
  startRaw: number,
  startDecoded: number,
  startLine: number,
  signal: AbortSignal | undefined
): DecodedChunk {
  const records: SourcedRecord[] = [];
  const skipped: SkippedRecord[] = [];
  let trailingSkip: SkippedRecord | undefined;
  let [rawOffset, decodedOffset, nextLine, endedWithoutNewline, lineStart] = [
    startRaw,
    startDecoded,
    startLine,
    false,
    0
  ];

  while (lineStart < bytes.byteLength) {
    signal?.throwIfAborted();
    const nl = bytes.indexOf(0x0a, lineStart);
    const terminated = nl !== -1;
    const lineEnd = terminated ? nl : bytes.byteLength;
    const rawLen = lineEnd - lineStart;
    // Match `readDshText` (`new TextDecoder().decode(wholeFile)`): strip UTF-8 BOM only at byte offset 0.
    const bom = rawOffset === 0 && rawLen >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    const text = decoder.decode(bytes.subarray(bom ? lineStart + 3 : lineStart, lineEnd));
    const decodedLen = encoder.encode(text).byteLength;

    if (text.trim().length > 0) {
      const source = { file, offset: decodedOffset, length: decodedLen, line: nextLine };
      try {
        records.push({ ...source, value: JSON.parse(text) as unknown });
        if (!terminated) {
          rawOffset += rawLen;
          decodedOffset += decodedLen;
          endedWithoutNewline = true;
          break;
        }
      } catch {
        const skip: SkippedRecord = { reason: "invalid-json", source };
        if (!terminated) {
          trailingSkip = skip;
          break;
        }
        skipped.push(skip);
      }
    }
    if (!terminated) {
      break;
    }
    lineStart = lineEnd + 1;
    rawOffset += rawLen + 1;
    decodedOffset += decodedLen + 1;
    nextLine += 1;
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
  if (requireFrameNewlines) {
    // Full `readDshText` joins frames verbatim, so any frame lacking `\n` followed by another frame alters that line.
    if (wasUnterminated || nonEmpty.slice(0, -1).some((piece) => !piece.endsWith("\n"))) {
      return undefined;
    }
  }
  const text = nonEmpty.join("");
  const split = splitDshRecords(text, file, "zstd");
  const shift = startDecoded !== 0 || startLine !== 1;
  if (shift) {
    for (const ptr of [...split.records, ...split.skipped.map((s) => s.source)]) {
      ptr.offset += startDecoded;
      ptr.line += startLine - 1;
    }
  }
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

export function decodeInitialSource(
  platform: SessionPlatform,
  ref: SessionRef,
  bytes: Uint8Array,
  compressed: boolean,
  signal: AbortSignal | undefined
): Result<DecodedChunk, SessionReadError> {
  if (!compressed) {
    return ok(splitDshPlainBytes(bytes, ref.path, 0, 0, 1, signal));
  }
  const zstd = decodeZstdFrames(platform, ref.path, bytes, signal);
  if (zstd.status !== "ok") {
    return err(zstd.status === "error" ? zstd.error : readFailed(ref.path, "the session file could not be decoded"));
  }
  return ok(splitZstdPieces(zstd.pieces, ref.path, zstd.endOffset, 0, 1, false, false)!);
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
    split = splitDshPlainBytes(newBytes, ref.path, startOffset, prev.decodedOffset, prev.nextLine, signal);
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
