import {
  checkpointFromBytes,
  type FileCheckpoint,
  type JsonlReadPosition,
  readBytes,
  readJsonlDelta,
  type ReadProgress,
  sameFileIdentity,
  type SessionPlatform,
  type SkippedRecord,
  type SourcedRecord,
  verifyFileCheckpoint,
  walkFiles
} from "@rivus/agent-kit-sessions/spi";
import {
  CLAUDE_CODE_SUBAGENT_DEPTH,
  type ClaudeCodeAgentMeta,
  claudeCodeAgentIdFromFile,
  claudeCodeAgentIdOfRecord,
  claudeCodeAgentMeta,
  claudeCodeMetaPath,
  claudeCodeSubagentFile
} from "../layout.js";
import type { ClaudeCodeTranslatorState } from "./events-state.js";

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const INITIAL_POSITION: JsonlReadPosition = { offset: 0, line: 1, awaitingNewline: false };

export type FileStat = NonNullable<Awaited<ReturnType<SessionPlatform["fs"]["stat"]>>>;
type FileIdentity = FileStat["identity"];

export interface TrackedTranscriptFile {
  readonly path: string;
  checkpoint: FileCheckpoint;
  position: JsonlReadPosition;
  trailingSkip: SkippedRecord | undefined;
  lastObservedSize: number;
  recordCount: number;
  lastKnownTs: number | undefined;
  maxRecordTs: number | undefined;
  jsonSkipped: SkippedRecord[];
}

export interface TrackedSubagentFile extends TrackedTranscriptFile {
  agentId: string;
  agentIdFromRecord: boolean;
}

export interface TrackedMatchedMeta {
  readonly kind: "matched";
  readonly path: string;
  readonly transcriptPath: string;
  readonly agentId: string;
  readonly checkpoint: FileCheckpoint;
  readonly meta: ClaudeCodeAgentMeta | undefined;
  readonly skipped: SkippedRecord;
}

export interface TrackedWholeFile {
  readonly path: string;
  readonly size: number;
  readonly identity: FileIdentity | undefined;
  readonly skipped: SkippedRecord;
}

interface TrackedUnmatchedMeta extends TrackedWholeFile {
  readonly kind: "unmatched";
}

export type TrackedMetaFile = TrackedMatchedMeta | TrackedUnmatchedMeta;

export interface ClaudeCodeIncrementalState {
  readonly path: string;
  readonly sessionId: string | undefined;
  readonly subagentDir: string;
  main: TrackedTranscriptFile;
  subagentTranscripts: Map<string, TrackedSubagentFile>;
  subagentMetas: Map<string, TrackedMetaFile>;
  subagentJournals: Map<string, TrackedWholeFile>;
  agentMeta: Map<string, ClaudeCodeAgentMeta>;
  translator: ClaudeCodeTranslatorState;
  /** Exact `walkFiles` order of subagent transcripts and journals (controls `skipped` order). */
  nestedWalkOrder: string[];
  /** Exact `walkFiles` order of subagent transcripts (controls `mergeByTime` and matched meta skip order). */
  transcriptOrder: string[];
  /** Exact `walkFiles` order of unmatched meta files (controls trailing `skipped` order). */
  unmatchedMetaOrder: string[];
}

export function findRecordAgentId(records: readonly SourcedRecord[]): string | undefined {
  for (const record of records) {
    const id = claudeCodeAgentIdOfRecord(record.value);
    if (id) {
      return id;
    }
  }
  return undefined;
}

export async function statWholeFile(
  platform: SessionPlatform,
  path: string,
  reason: string
): Promise<TrackedWholeFile> {
  const stat = await platform.fs.stat(path);
  const size = stat?.size ?? 0;
  return {
    path,
    size,
    identity: stat?.identity,
    skipped: { reason, source: { file: path, offset: 0, length: size, line: 1 } }
  };
}

export async function readMatchedMetaFile(
  platform: SessionPlatform,
  metaPath: string,
  transcriptPath: string,
  agentId: string,
  signal: AbortSignal | undefined,
  progress: ReadProgress
): Promise<TrackedMatchedMeta> {
  const stat = await platform.fs.stat(metaPath, { followSymlinks: true });
  const bytes = await readBytes(platform, metaPath, undefined, { signal, progress });
  const size = stat?.size ?? bytes.byteLength;
  const checkpoint = checkpointFromBytes(metaPath, bytes, bytes.byteLength, size, stat?.identity);
  // Like `splitLines`, the pointer starts after a UTF-8 byte order mark, so it addresses exactly the JSON text.
  const start = UTF8_BOM.every((byte, at) => bytes[at] === byte) ? UTF8_BOM.length : 0;
  const source = { file: metaPath, offset: start, length: bytes.byteLength - start, line: 1 };
  try {
    const meta = claudeCodeAgentMeta(JSON.parse(new TextDecoder().decode(bytes.subarray(start))));
    return {
      kind: "matched",
      path: metaPath,
      transcriptPath,
      agentId,
      checkpoint,
      meta,
      skipped: { reason: "agent-meta", source }
    };
  } catch {
    return {
      kind: "matched",
      path: metaPath,
      transcriptPath,
      agentId,
      checkpoint,
      meta: undefined,
      skipped: { reason: "invalid-json", source }
    };
  }
}

export async function readFullJsonlFile(
  platform: SessionPlatform,
  path: string,
  signal: AbortSignal | undefined,
  progress: ReadProgress
): Promise<{ tracked: TrackedTranscriptFile; records: SourcedRecord[]; stat: FileStat } | undefined> {
  const stat = await platform.fs.stat(path, { followSymlinks: true });
  if (stat === undefined) {
    // Trigger the same SessionNotFound / ReadFailed path as `readJsonlRecords`.
    await readBytes(platform, path, undefined, { signal, progress });
    throw new Error(`Expected stat for readable file: ${path}`);
  }
  const delta = await readJsonlDelta(platform, path, INITIAL_POSITION, stat.size, { signal, progress });
  if (delta.status === "changed") {
    return undefined;
  }
  const observedSize = delta.rawBytes.byteLength;
  const checkpoint = checkpointFromBytes(path, delta.rawBytes, delta.position.offset, observedSize, stat.identity);
  return {
    tracked: {
      path,
      checkpoint,
      position: delta.position,
      trailingSkip: delta.trailingSkip,
      lastObservedSize: observedSize,
      recordCount: 0,
      lastKnownTs: undefined,
      maxRecordTs: undefined,
      jsonSkipped: delta.skipped
    },
    records: delta.records,
    stat
  };
}

export async function readNewSubagentFile(
  platform: SessionPlatform,
  path: string,
  signal: AbortSignal | undefined,
  progress: ReadProgress
): Promise<{ readonly tracked: TrackedSubagentFile; readonly records: SourcedRecord[] } | undefined> {
  const subRead = await readFullJsonlFile(platform, path, signal, progress);
  if (subRead === undefined) {
    return undefined;
  }
  const fromRecord = findRecordAgentId(subRead.records);
  return {
    tracked: {
      ...subRead.tracked,
      agentId: fromRecord ?? claudeCodeAgentIdFromFile(path, []),
      agentIdFromRecord: fromRecord !== undefined
    },
    records: subRead.records
  };
}

export async function listSubagentFiles(
  platform: SessionPlatform,
  dir: string,
  signal: AbortSignal | undefined,
  match: (name: string) => boolean = () => true
): Promise<string[]> {
  if ((await platform.fs.stat(dir, { followSymlinks: true }))?.kind !== "dir") {
    return [];
  }
  return walkFiles(platform, dir, { match, maxDepth: CLAUDE_CODE_SUBAGENT_DEPTH }, { signal });
}

function sameWholeFile(tracked: TrackedWholeFile, stat: FileStat | undefined): boolean {
  return (
    stat !== undefined &&
    stat.kind === "file" &&
    stat.size === tracked.size &&
    sameFileIdentity(tracked.identity, stat.identity)
  );
}

export interface SubagentDirectoryScan {
  nestedWalkOrder: string[];
  transcriptOrder: string[];
  newTranscriptPaths: string[];
  newJournalPaths: string[];
  currentMetaPaths: Set<string>;
  newMetaPaths: Set<string>;
}

export function classifySubagentScan(
  previous: ClaudeCodeIncrementalState,
  currentFiles: readonly string[]
): SubagentDirectoryScan | undefined {
  const currentSet = new Set(currentFiles);
  for (const path of previous.subagentTranscripts.keys()) {
    if (!currentSet.has(path)) {
      return undefined;
    }
  }
  for (const path of previous.subagentMetas.keys()) {
    if (!currentSet.has(path)) {
      return undefined;
    }
  }
  for (const path of previous.subagentJournals.keys()) {
    if (!currentSet.has(path)) {
      return undefined;
    }
  }

  const scan: SubagentDirectoryScan = {
    nestedWalkOrder: [],
    transcriptOrder: [],
    newTranscriptPaths: [],
    newJournalPaths: [],
    currentMetaPaths: new Set(),
    newMetaPaths: new Set()
  };
  for (const path of currentFiles) {
    const kind = claudeCodeSubagentFile(path.slice(path.lastIndexOf("/") + 1));
    if (kind === "transcript") {
      scan.nestedWalkOrder.push(path);
      scan.transcriptOrder.push(path);
      if (!previous.subagentTranscripts.has(path)) {
        scan.newTranscriptPaths.push(path);
      }
    } else if (kind === "meta") {
      scan.currentMetaPaths.add(path);
      if (!previous.subagentMetas.has(path)) {
        scan.newMetaPaths.add(path);
      }
    } else {
      scan.nestedWalkOrder.push(path);
      if (!previous.subagentJournals.has(path)) {
        scan.newJournalPaths.push(path);
      }
    }
  }

  for (const metaPath of scan.newMetaPaths) {
    if ([...previous.subagentTranscripts.keys()].some((tp) => claudeCodeMetaPath(tp) === metaPath)) {
      return undefined;
    }
  }
  for (const transcriptPath of scan.newTranscriptPaths) {
    if (previous.subagentMetas.get(claudeCodeMetaPath(transcriptPath))?.kind === "unmatched") {
      return undefined;
    }
  }
  return scan;
}

export async function verifyExistingSubagents(
  platform: SessionPlatform,
  previous: ClaudeCodeIncrementalState,
  signal: AbortSignal | undefined
): Promise<Map<string, FileStat> | undefined> {
  const existingSubStats = new Map<string, FileStat>();
  for (const [path, tracked] of previous.subagentTranscripts) {
    const check = await verifyFileCheckpoint(platform, tracked.checkpoint, { signal });
    if (check.status !== "ok" || check.stat.size < tracked.lastObservedSize) {
      return undefined;
    }
    existingSubStats.set(path, check.stat);
  }
  for (const tracked of previous.subagentMetas.values()) {
    if (tracked.kind === "matched") {
      const check = await verifyFileCheckpoint(platform, tracked.checkpoint, { signal });
      if (check.status !== "ok" || check.stat.size !== tracked.checkpoint.size) {
        return undefined;
      }
    } else if (!sameWholeFile(tracked, await platform.fs.stat(tracked.path))) {
      return undefined;
    }
  }
  for (const tracked of previous.subagentJournals.values()) {
    if (!sameWholeFile(tracked, await platform.fs.stat(tracked.path))) {
      return undefined;
    }
  }
  return existingSubStats;
}
