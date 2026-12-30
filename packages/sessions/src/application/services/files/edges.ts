import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/public";
import * as z from "zod/mini";

import type { ReadFailed } from "../../../domain/session/errors/session-read-error.js";
import type { SessionPlatform } from "../../spi.js";
import { catchIoFailure } from "./io-failure.js";
import { readBytes } from "./read-file.js";

/** Listing reads at most this many bytes from each end of a session file. */
export const EDGE_BYTES: number = 64 * 1024;

export interface FileEdges {
  /** The decoded head, for cheap format checks. */
  head: string;
  headBytes: Uint8Array;
  tailBytes: Uint8Array;
  /** File offset of `tailBytes[0]`. */
  tailStart: number;
  size: number;
  mtimeMs: number;
  /** `headBytes` holds the entire file. */
  whole: boolean;
}

const NEWLINE = 0x0a;

function textLines(bytes: Uint8Array): string[] {
  return new TextDecoder()
    .decode(bytes)
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
    .filter((line) => line.trim().length > 0);
}

/**
 * The first and last 64 KB of a file, `undefined` when `path` is not a file. A file between 64 KB and 128 KB is read
 * as two overlapping ranges.
 */
export async function readEdges(
  platform: SessionPlatform,
  path: string,
  options: { readonly signal?: AbortSignal } = {}
): Promise<FileEdges | undefined> {
  options.signal?.throwIfAborted();
  const info = await platform.fs.stat(path, { followSymlinks: true });
  if (info?.kind !== "file") {
    return undefined;
  }
  const whole = info.size <= EDGE_BYTES;
  const headBytes = await readBytes(platform, path, { start: 0, end: Math.min(info.size, EDGE_BYTES) }, options);
  const tailStart = whole ? info.size : info.size - EDGE_BYTES;
  options.signal?.throwIfAborted();
  const tailBytes = whole
    ? new Uint8Array(0)
    : await readBytes(platform, path, { start: tailStart, end: info.size }, options);
  const head = new TextDecoder().decode(headBytes);
  return { head, headBytes, tailBytes, tailStart, size: info.size, mtimeMs: info.mtimeMs, whole };
}

/**
 * `readEdges` for a `discover` that yields a file it cannot read as a failure item and goes on, as `discoverSessions`
 * does: `ok` with the edges, or with `undefined` when nothing is at `path` or it is gone since, and `err` with the
 * `ReadFailed` of `path`. An abort still rejects with `signal.reason`, and an error that is not a file system error
 * rejects as a defect.
 */
export async function readEdgesResult(
  platform: SessionPlatform,
  path: string,
  signal: AbortSignal | undefined
): Promise<Result<FileEdges | undefined, ReadFailed>> {
  const outcome = await catchIoFailure(platform, path, signal, (guarded) =>
    readEdges(guarded, path, definedFields({ signal }))
  );
  if (!outcome.ok) {
    return outcome.error._tag === "SessionNotFound" ? ok(undefined) : err(outcome.error);
  }
  return outcome;
}

/**
 * Complete lines from both ends. The head keeps lines up to its last newline. When the ranges overlap, the tail
 * starts right after that newline, so no line is lost; otherwise the tail drops its first, partial line.
 */
function edgeLines(edges: FileEdges): string[] {
  if (edges.whole) {
    return textLines(edges.headBytes);
  }
  const headCut = edges.headBytes.lastIndexOf(NEWLINE) + 1;
  let tailFrom: number;
  if (headCut > 0 && edges.tailStart <= headCut) {
    tailFrom = headCut - edges.tailStart;
  } else {
    const first = edges.tailBytes.indexOf(NEWLINE);
    tailFrom = first < 0 ? edges.tailBytes.length : first + 1;
  }
  return [...textLines(edges.headBytes.subarray(0, headCut)), ...textLines(edges.tailBytes.subarray(tailFrom))];
}

/** A JSON object. Arrays and `null` are not records. */
const jsonRecord = z.record(z.string(), z.unknown());

function headLines(edges: FileEdges): string[] {
  if (edges.whole) {
    return textLines(edges.headBytes);
  }
  const headCut = edges.headBytes.lastIndexOf(NEWLINE) + 1;
  return textLines(edges.headBytes.subarray(0, headCut));
}

function parseJsonRecords(lines: readonly string[]): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const line of lines) {
    try {
      const record = z.safeParse(jsonRecord, JSON.parse(line));
      if (record.success) {
        records.push(record.data);
      }
    } catch {
      // A line cut by the edge, or not JSON; the preview skips it.
    }
  }
  return records;
}

/** JSON object records from both ends; lines that are not JSON objects are left out. */
export function edgeRecords(edges: FileEdges): Record<string, unknown>[] {
  return parseJsonRecords(edgeLines(edges));
}

/** JSON object records from the head only; when the file is truncated, the last partial line is left out. */
export function headRecords(edges: FileEdges): Record<string, unknown>[] {
  return parseJsonRecords(headLines(edges));
}
