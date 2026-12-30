import { EDGE_BYTES, readBytes, type SessionPlatform } from "@rivus/agent-kit-sessions/spi";

import { dshIsCompressed } from "../layout.js";

/** The Zstandard frame magic, little endian. */
const MAGIC = 0xfd2fb528;

export interface DshFrame {
  /** Inclusive start of the frame in the file. */
  start: number;
  /** Exclusive end of the frame. */
  end: number;
}

interface DshText {
  text: string;
  codec?: "zstd";
}

/** Why a compressed source cannot be read: the host has no decompressor, or the bytes do not decode. */
type DshUndecodable = "no-decompressor" | "decode-failed";

/** A whole-file read: the decoded text, or why a compressed file cannot be read. */
export type DshTextRead = DshText | { readonly undecodable: DshUndecodable } | undefined;

/** A head-slice read: the decoded prefix, or what a compressed head without previewable text holds. */
export type DshHeadRead =
  | { readonly text: string }
  | { readonly zstd: true }
  | { readonly undecodable: DshUndecodable }
  | undefined;

function u32(bytes: Uint8Array, at: number): number {
  return (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
}

/** The end of the frame starting at `start`, or undefined when the bytes end inside it. */
function frameEnd(bytes: Uint8Array, start: number): number | undefined {
  let at = start + 4;
  if (at >= bytes.length) {
    return undefined;
  }
  const descriptor = bytes[at++]!;
  if ((descriptor & 0x08) !== 0) {
    return undefined;
  }
  const contentSizeFlag = descriptor >> 6;
  const singleSegment = (descriptor >> 5) & 1;
  const checksum = (descriptor >> 2) & 1;
  const dictionaryFlag = descriptor & 3;
  if (singleSegment === 0) {
    at += 1;
  }
  at += dictionaryFlag === 3 ? 4 : dictionaryFlag;
  if (contentSizeFlag === 0) {
    if (singleSegment === 1) {
      at += 1;
    }
  } else if (contentSizeFlag === 1) {
    at += 2;
  } else if (contentSizeFlag === 2) {
    at += 4;
  } else {
    at += 8;
  }
  if (at > bytes.length) {
    return undefined;
  }
  for (;;) {
    if (at + 3 > bytes.length) {
      return undefined;
    }
    const header = bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
    at += 3;
    const last = header & 1;
    const type = (header >> 1) & 3;
    const size = header >>> 3;
    if (type === 3) {
      return undefined;
    }
    at += type === 1 ? 1 : size;
    if (at > bytes.length) {
      return undefined;
    }
    if (last === 1) {
      break;
    }
  }
  if (checksum === 1) {
    at += 4;
  }
  return at <= bytes.length ? at : undefined;
}

/**
 * Complete frames at the start of `bytes`, in order. An incomplete final frame is omitted, so a head slice decodes
 * every frame it fully holds; bytes that are not a frame at all give undefined.
 */
export function scanDshFrames(bytes: Uint8Array): DshFrame[] | undefined {
  const frames: DshFrame[] = [];
  let at = 0;
  while (at < bytes.length) {
    if (at + 4 > bytes.length || u32(bytes, at) !== MAGIC) {
      return frames.length === 0 ? undefined : frames;
    }
    const end = frameEnd(bytes, at);
    if (end === undefined) {
      return frames;
    }
    frames.push({ start: at, end });
    at = end;
  }
  return frames;
}

/** Whether `bytes` start at a frame: at least the magic number. A torn frame may still fail to complete. */
export function startsDshFrame(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && u32(bytes, 0) === MAGIC;
}

/** The frame magic as bytes, little endian. */
const MAGIC_BYTES = [0x28, 0xb5, 0x2f, 0xfd];

/** Whether `bytes` are the first 1-3 bytes of a frame the writer just started appending: a torn magic prefix. */
export function isDshFramePrefix(bytes: Uint8Array): boolean {
  if (bytes.length === 0 || bytes.length >= 4) {
    return false;
  }
  for (let at = 0; at < bytes.length; at++) {
    if (bytes[at] !== MAGIC_BYTES[at]) {
      return false;
    }
  }
  return true;
}

/**
 * The text one complete frame decodes to, one frame per `decompress` call, so a caller that advances frame by frame
 * gets each frame's own decoded length; the frames are never combined. Undefined when the host cannot decode it.
 * The writer appends one frame per durable event batch and never splits a JSONL line across frames, so a frame's
 * text is whole lines.
 */
function decodeDshFrameBytes(platform: SessionPlatform, bytes: Uint8Array, frame: DshFrame): Uint8Array | undefined {
  const decompress = platform.decompress;
  if (decompress === undefined) {
    return undefined;
  }
  try {
    return decompress("zstd", bytes.subarray(frame.start, frame.end));
  } catch {
    return undefined;
  }
}

export function decodeDshFrame(platform: SessionPlatform, bytes: Uint8Array, frame: DshFrame): string | undefined {
  const decoded = decodeDshFrameBytes(platform, bytes, frame);
  return decoded === undefined ? undefined : new TextDecoder().decode(decoded);
}

/**
 * The whole text the complete frames decode to, joined. A failure tells the caller why: the platform has no
 * decompressor at all, or the decompressor rejected the bytes, so a caller can report each case honestly.
 */
function decodeFrames(
  platform: SessionPlatform,
  bytes: Uint8Array,
  frames: readonly DshFrame[]
): { ok: true; text: string } | { ok: false; reason: DshUndecodable } {
  if (platform.decompress === undefined) {
    return { ok: false, reason: "no-decompressor" };
  }
  const texts: string[] = [];
  for (const frame of frames) {
    const text = decodeDshFrame(platform, bytes, frame);
    if (text === undefined) {
      return { ok: false, reason: "decode-failed" };
    }
    texts.push(text);
  }
  return { ok: true, text: texts.join("") };
}

/** The whole file's text, with `codec` set when it was compressed. Undefined when the head is no zstd frame at all. */
export async function readDshText(
  platform: SessionPlatform,
  path: string,
  options: { readonly signal?: AbortSignal } = {}
): Promise<DshTextRead> {
  const bytes = await readBytes(platform, path, { start: 0 }, options);
  if (!dshIsCompressed(path)) {
    return { text: new TextDecoder().decode(bytes) };
  }
  const frames = scanDshFrames(bytes);
  if (frames === undefined || frames.length === 0) {
    return undefined;
  }
  const decoded = decodeFrames(platform, bytes, frames);
  return decoded.ok ? { text: decoded.text, codec: "zstd" } : { undecodable: decoded.reason };
}

/**
 * The decoded-byte ceiling of a compressed head slice. A plain-file head previews at most `EDGE_BYTES` (64 KB) of
 * text, so a compressed head must not let the same 64 KB of input expand without bound: a crafted head of a few
 * thousand minimal RLE frames (each decoding to 128 KB) would otherwise make discovery allocate hundreds of
 * megabytes from a 64 KB read. The same `EDGE_BYTES` ceiling keeps the compressed preview no larger than the plain
 * one; when a frame crosses it, only complete lines fitting within the ceiling are kept.
 */
const HEAD_DECODED_BYTES = EDGE_BYTES;

/** Complete newline-terminated lines from `text` plus any prefix of `pieceBytes` fitting inside `remaining` bytes. */
function completeHeadLines(text: string, pieceBytes: Uint8Array, remaining: number): string | undefined {
  let complete = text;
  if (remaining > 0) {
    // Search on UTF-8 bytes so cutting at `0x0a` never splits a multi-byte character.
    const lastNewline = pieceBytes.lastIndexOf(0x0a, remaining - 1);
    if (lastNewline !== -1) {
      complete += new TextDecoder().decode(pieceBytes.subarray(0, lastNewline + 1));
    }
  }
  const end = complete.lastIndexOf("\n");
  const lines = end === -1 ? "" : complete.slice(0, end + 1);
  return lines.trim().length > 0 ? lines : undefined;
}

/**
 * As much text as the frames in the file's first 64 KB decode to, capped at `HEAD_DECODED_BYTES`. Discovery reads
 * only this; a caller that needs every record calls `readDshText`. When decoding crosses the ceiling, complete lines
 * fitting within it are returned so the header and early metadata stay recoverable. A compressed head that holds no
 * complete frame, or no complete non-empty line within `HEAD_DECODED_BYTES`, comes back as `{ zstd: true }`.
 */
export async function readDshHead(
  platform: SessionPlatform,
  path: string,
  size: number,
  options: { readonly signal?: AbortSignal } = {}
): Promise<DshHeadRead> {
  if (!dshIsCompressed(path)) {
    const bytes = await readBytes(platform, path, { start: 0, end: Math.min(size, EDGE_BYTES) }, options);
    return { text: new TextDecoder().decode(bytes) };
  }
  const head = await readBytes(platform, path, { start: 0, end: Math.min(size, EDGE_BYTES) }, options);
  const frames = scanDshFrames(head);
  if (frames === undefined) {
    return undefined;
  }
  if (frames.length === 0) {
    return { zstd: true };
  }
  if (platform.decompress === undefined) {
    return { undecodable: "no-decompressor" };
  }
  const decoder = new TextDecoder();
  let text = "";
  let decodedBytes = 0;
  for (const frame of frames) {
    const pieceBytes = decodeDshFrameBytes(platform, head, frame);
    if (pieceBytes === undefined) {
      return { undecodable: "decode-failed" };
    }
    if (decodedBytes + pieceBytes.byteLength > HEAD_DECODED_BYTES) {
      const complete = completeHeadLines(text, pieceBytes, HEAD_DECODED_BYTES - decodedBytes);
      return complete !== undefined ? { text: complete } : { zstd: true };
    }
    text += decoder.decode(pieceBytes);
    decodedBytes += pieceBytes.byteLength;
  }
  return { text };
}
