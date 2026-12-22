import { definedFields } from "@rivus/agent-kit-catalog/public";
import type { ByteRange } from "@rivus/agent-kit-platform/public";
import {
  applyTranscriptUpdate,
  loadTranscript,
  loadTranscriptIncremental,
  type SessionAdapter,
  type SessionPlatform,
  type SessionRef,
  type Transcript,
  type TranscriptCursor
} from "@rivus/agent-kit-sessions/public";
import { isEqual } from "es-toolkit";

import { check, type ConformanceSession } from "./session-adapter-conformance.js";
import { okValue } from "./session-transcript-checks.js";

async function readWholeFile(platform: SessionPlatform, path: string): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  for await (const chunk of platform.fs.read(path)) {
    chunks.push(Uint8Array.prototype.slice.call(chunk));
    totalLength += chunk.byteLength;
  }
  const fullBytes = new Uint8Array(totalLength);
  let at = 0;
  for (const chunk of chunks) {
    fullBytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return fullBytes;
}

function isZstdBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd;
}

function sampledPrefixCutPoints(bytes: Uint8Array): number[] {
  const lineEnds: number[] = [];
  for (let index = 0; index < bytes.byteLength; index += 1) {
    if (bytes[index] === 0x0a) {
      lineEnds.push(index + 1);
    }
  }
  if (lineEnds.at(-1) !== bytes.byteLength && bytes.byteLength > 0) {
    lineEnds.push(bytes.byteLength);
  }
  if (lineEnds.length < 2) {
    return [];
  }
  const step = Math.max(1, Math.floor(lineEnds.length / 6));
  const cutPoints: number[] = [];
  for (let index = 0; index < lineEnds.length - 1; index += step) {
    cutPoints.push(lineEnds[index]!);
  }
  cutPoints.push(bytes.byteLength);
  return cutPoints;
}

async function verifyGrowingPrefixes(
  adapter: SessionAdapter,
  platform: SessionPlatform,
  session: ConformanceSession,
  ref: SessionRef
): Promise<void> {
  if (session.recordKeys !== undefined || (session.files ?? [session.path]).length !== 1) {
    return;
  }
  const fullBytes = await readWholeFile(platform, session.path);
  // Skip compressed binary fixtures here; multi-frame compressed growth is tested directly by compressed adapters.
  if (isZstdBytes(fullBytes)) {
    return;
  }
  const cutPoints = sampledPrefixCutPoints(fullBytes);
  if (cutPoints.length === 0) {
    return;
  }
  const baseStat = await platform.fs.stat(session.path, { followSymlinks: true });
  const normalizedPath = platform.os === "win32" ? session.path.replaceAll("\\", "/") : session.path;
  const isTarget = (path: string): boolean => path === session.path || path === normalizedPath;
  let prefixLength = 0;
  const growingFs: SessionPlatform["fs"] = {
    stat: async (path, options) => {
      if (isTarget(path)) {
        return definedFields({
          kind: "file" as const,
          size: prefixLength,
          mtimeMs: baseStat?.mtimeMs ?? 1000,
          identity: baseStat?.identity
        });
      }
      return platform.fs.stat(path, options);
    },
    list: (dir) => platform.fs.list(dir),
    async *read(path: string, range?: ByteRange) {
      if (isTarget(path)) {
        const start = range?.start ?? 0;
        const end = Math.min(range?.end ?? prefixLength, prefixLength);
        if (end > start) {
          yield fullBytes.subarray(start, end);
        }
        return;
      }
      yield* platform.fs.read(path, range);
    }
  };
  const growingPlatform: SessionPlatform = definedFields({
    fs: growingFs,
    sqlite: platform.sqlite,
    decompress: platform.decompress,
    os: platform.os
  });
  const providers = { sessions: { [adapter.agent]: adapter }, identity: {} };

  let cursor: TranscriptCursor | undefined;
  let current: Transcript | undefined;
  for (const cut of cutPoints) {
    prefixLength = cut;
    const fullResult = await loadTranscript(growingPlatform, ref, { providers });
    const incResult = await loadTranscriptIncremental(growingPlatform, ref, definedFields({ providers, from: cursor }));
    check(
      incResult.ok === fullResult.ok,
      `${session.path} @ ${cut}B: incremental ok=${String(incResult.ok)} differs from load() ok=${String(fullResult.ok)}`
    );
    if (!incResult.ok || !fullResult.ok) {
      continue;
    }
    cursor = incResult.value.cursor;
    current = applyTranscriptUpdate(current, incResult.value);
    check(
      isEqual(current, fullResult.value),
      `${session.path} @ ${cut}B (${incResult.value.kind}): incremental transcript differs from load()`
    );
  }
}

export async function verifyIncrementalEquivalence(
  adapter: SessionAdapter,
  platform: SessionPlatform,
  session: ConformanceSession,
  ref: SessionRef
): Promise<void> {
  const providers = { sessions: { [adapter.agent]: adapter }, identity: {} };
  // Compare through `loadTranscript` so Windows `\` path normalization matches `loadTranscriptIncremental`.
  const expected = okValue(await loadTranscript(platform, ref, { providers }), `loadTranscript ${session.path}`);
  const first = okValue(
    await loadTranscriptIncremental(platform, ref, { providers }),
    `loadTranscriptIncremental(initial) ${session.path}`
  );
  check(first.kind === "reset", `${session.path}: initial incremental load returned ${first.kind}, expected reset`);
  check(isEqual(first.transcript, expected), `${session.path}: initial incremental transcript differs from load()`);

  const second = okValue(
    await loadTranscriptIncremental(platform, ref, { providers, from: first.cursor }),
    `loadTranscriptIncremental(steady) ${session.path}`
  );
  if (adapter.loadIncremental === undefined) {
    check(
      second.kind === "reset",
      `${session.path}: adapter without loadIncremental returned ${second.kind}, expected reset`
    );
    check(isEqual(second.transcript, expected), `${session.path}: fallback reset transcript differs from load()`);
    return;
  }
  check(second.kind === "append", `${session.path}: steady-state unchanged refresh returned ${second.kind}`);
  check(
    second.events.length === 0,
    `${session.path}: steady-state unchanged refresh emitted ${second.events.length} events`
  );
  check(
    isEqual(applyTranscriptUpdate(first.transcript, second), expected),
    `${session.path}: steady-state incremental transcript differs from load()`
  );

  await verifyGrowingPrefixes(adapter, platform, session, ref);
}
