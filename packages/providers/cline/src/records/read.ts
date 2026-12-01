import { err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  catchIoFailure,
  readBytes,
  type ReadProgress,
  type SessionPlatform,
  type SessionReadError,
  type SourcedRecord
} from "@rivus/agent-kit-sessions/spi";
import { CLINE_ID } from "../facts.js";
import { clineManifestOf, clineSnapshotOf, type ClineManifest, type ClineSnapshot } from "../records.js";

export interface ClineFile {
  snapshot: ClineSnapshot;
  record: SourcedRecord;
}

async function readJson(
  platform: SessionPlatform,
  path: string,
  signal: AbortSignal | undefined,
  progress: ReadProgress | undefined
): Promise<Result<SourcedRecord, SessionReadError>> {
  const read = await catchIoFailure(platform, path, signal, async (io) => {
    const bytes = await readBytes(io, path, undefined, { signal, progress });
    return { text: new TextDecoder().decode(bytes), length: bytes.length };
  });
  if (!read.ok) {
    return read;
  }
  try {
    return ok({
      file: path,
      offset: 0,
      line: 1,
      length: read.value.length,
      value: JSON.parse(read.value.text) as unknown
    });
  } catch {
    return err({
      _tag: "ReadFailed",
      path,
      message: "Incomplete or malformed Cline JSON snapshot; retry after the writer finishes."
    });
  }
}

export async function readClineSnapshot(
  platform: SessionPlatform,
  path: string,
  signal: AbortSignal | undefined,
  progress?: ReadProgress
): Promise<Result<ClineFile, SessionReadError>> {
  const read = await readJson(platform, path, signal, progress);
  if (!read.ok) {
    return read;
  }
  const snapshot = clineSnapshotOf(read.value.value);
  if (snapshot?.version !== 1) {
    return err({ _tag: "UnknownFormatGeneration", agent: CLINE_ID, file: path, line: 1 });
  }
  return ok({ snapshot, record: read.value });
}

export async function readClineManifest(
  platform: SessionPlatform,
  path: string,
  signal: AbortSignal | undefined,
  progress?: ReadProgress
): Promise<Result<ClineManifest | undefined, SessionReadError>> {
  const read = await readJson(platform, path, signal, progress);
  if (!read.ok) {
    return read.error._tag === "SessionNotFound" ? ok(undefined) : read;
  }
  const manifest = clineManifestOf(read.value.value);
  return manifest === undefined
    ? err({ _tag: "UnknownFormatGeneration", agent: CLINE_ID, file: path, line: 1 })
    : ok(manifest);
}
