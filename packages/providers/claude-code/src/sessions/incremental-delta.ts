import {
  advanceFileCheckpoint,
  readJsonlDelta,
  type ReadProgress,
  type SessionPlatform,
  type SessionRef,
  type StampedRecord
} from "@rivus/agent-kit-sessions/spi";
import { type ClaudeCodeAgentMeta, claudeCodeMetaPath } from "../layout.js";
import {
  type ClaudeCodeIncrementalState,
  type FileStat,
  findRecordAgentId,
  readMatchedMetaFile,
  readNewSubagentFile,
  statWholeFile,
  type SubagentDirectoryScan,
  type TrackedMetaFile,
  type TrackedSubagentFile,
  type TrackedTranscriptFile,
  type TrackedWholeFile
} from "./incremental-files.js";
import { recordStampedStats, stampNewRecords } from "./incremental-order.js";

export interface PendingDeltaBatch {
  commits: (() => void)[];
  stampedByPath: Map<string, { stamped: StampedRecord[]; lastKnownTs: number | undefined; maxTs: number | undefined }>;
  newSubagents: Map<string, TrackedSubagentFile>;
  newMetas: Map<string, TrackedMetaFile>;
  newJournals: Map<string, TrackedWholeFile>;
  updatedAgentMeta: Map<string, ClaudeCodeAgentMeta>;
  unmatchedMetaOrder: string[];
}

async function readGrowingTranscript(
  platform: SessionPlatform,
  tracked: TrackedTranscriptFile,
  stat: FileStat,
  signal: AbortSignal | undefined,
  progress: ReadProgress,
  subagent?: TrackedSubagentFile
): Promise<
  | { status: "reset" }
  | {
      status: "ok";
      stamped: { stamped: StampedRecord[]; lastKnownTs: number | undefined; maxTs: number | undefined };
      commit: () => void;
    }
> {
  const delta = await readJsonlDelta(platform, tracked.path, tracked.position, stat.size, { signal, progress });
  if (delta.status === "changed") {
    return { status: "reset" };
  }
  let nextAgentIdFromRecord = subagent?.agentIdFromRecord ?? true;
  if (subagent && !subagent.agentIdFromRecord) {
    const found = findRecordAgentId(delta.records);
    if (found !== undefined) {
      if (found !== subagent.agentId) {
        return { status: "reset" };
      }
      nextAgentIdFromRecord = true;
    }
  }
  const stamped = stampNewRecords(delta.records, tracked.recordCount, tracked.lastKnownTs);
  if (stamped.status === "reset") {
    return { status: "reset" };
  }
  const observedSize = tracked.checkpoint.offset + delta.rawBytes.byteLength;
  const nextCheckpoint = advanceFileCheckpoint(
    tracked.checkpoint,
    delta.rawBytes,
    delta.position.offset,
    observedSize,
    stat.identity
  );
  return {
    status: "ok",
    stamped,
    commit: () => {
      tracked.checkpoint = nextCheckpoint;
      tracked.position = delta.position;
      tracked.trailingSkip = delta.trailingSkip;
      tracked.lastObservedSize = observedSize;
      tracked.jsonSkipped.push(...delta.skipped);
      if (subagent) {
        subagent.agentIdFromRecord = nextAgentIdFromRecord;
      }
      recordStampedStats(tracked, stamped.stamped, stamped.lastKnownTs, stamped.maxTs);
    }
  };
}

export async function collectDeltaBatch(
  platform: SessionPlatform,
  ref: SessionRef,
  previous: ClaudeCodeIncrementalState,
  mainStat: FileStat,
  mainGrew: boolean,
  growingSubs: readonly [string, FileStat][],
  scan: SubagentDirectoryScan,
  signal: AbortSignal | undefined,
  progress: ReadProgress
): Promise<PendingDeltaBatch | undefined> {
  const batch: PendingDeltaBatch = {
    commits: [],
    stampedByPath: new Map(),
    newSubagents: new Map(),
    newMetas: new Map(),
    newJournals: new Map(),
    updatedAgentMeta: new Map(previous.agentMeta),
    unmatchedMetaOrder: []
  };

  if (mainGrew) {
    const read = await readGrowingTranscript(platform, previous.main, mainStat, signal, progress);
    if (read.status === "reset") {
      return undefined;
    }
    batch.stampedByPath.set(ref.path, read.stamped);
    batch.commits.push(read.commit);
  }
  for (const [path, stat] of growingSubs) {
    const tracked = previous.subagentTranscripts.get(path)!;
    const read = await readGrowingTranscript(platform, tracked, stat, signal, progress, tracked);
    if (read.status === "reset") {
      return undefined;
    }
    batch.stampedByPath.set(path, read.stamped);
    batch.commits.push(read.commit);
  }
  for (const path of scan.newTranscriptPaths) {
    const subRead = await readNewSubagentFile(platform, path, signal, progress);
    if (subRead === undefined) {
      return undefined;
    }
    const stamped = stampNewRecords(subRead.records, 0, undefined);
    if (stamped.status === "reset") {
      throw new Error("Unexpected reset while stamping new subagent file");
    }
    recordStampedStats(subRead.tracked, stamped.stamped, stamped.lastKnownTs, stamped.maxTs);
    batch.newSubagents.set(path, subRead.tracked);
    batch.stampedByPath.set(path, stamped);
  }
  for (const path of scan.newJournalPaths) {
    batch.newJournals.set(path, await statWholeFile(platform, path, "journal"));
  }

  const existingAgentIds = new Set<string>([...previous.subagentTranscripts.values()].map((sub) => sub.agentId));
  for (const path of scan.newTranscriptPaths) {
    const metaPath = claudeCodeMetaPath(path);
    if (!scan.newMetaPaths.delete(metaPath)) {
      continue;
    }
    const sub = batch.newSubagents.get(path)!;
    if (existingAgentIds.has(sub.agentId)) {
      return undefined;
    }
    const meta = await readMatchedMetaFile(platform, metaPath, path, sub.agentId, signal, progress);
    batch.newMetas.set(metaPath, meta);
    if (meta.meta) {
      batch.updatedAgentMeta.set(sub.agentId, meta.meta);
    }
  }
  for (const metaPath of scan.currentMetaPaths) {
    if (previous.subagentMetas.get(metaPath)?.kind === "unmatched") {
      batch.unmatchedMetaOrder.push(metaPath);
    } else if (scan.newMetaPaths.has(metaPath)) {
      const whole = await statWholeFile(platform, metaPath, "agent-meta");
      batch.newMetas.set(metaPath, { kind: "unmatched", ...whole });
      batch.unmatchedMetaOrder.push(metaPath);
    }
  }
  return batch;
}

export function commitDeltaBatch(
  previous: ClaudeCodeIncrementalState,
  batch: PendingDeltaBatch,
  scan: SubagentDirectoryScan
): void {
  for (const commit of batch.commits) {
    commit();
  }
  for (const [path, sub] of batch.newSubagents) {
    previous.subagentTranscripts.set(path, sub);
  }
  for (const [path, meta] of batch.newMetas) {
    previous.subagentMetas.set(path, meta);
  }
  for (const [path, journal] of batch.newJournals) {
    previous.subagentJournals.set(path, journal);
  }
  previous.agentMeta = batch.updatedAgentMeta;
  previous.nestedWalkOrder = scan.nestedWalkOrder;
  previous.transcriptOrder = scan.transcriptOrder;
  previous.unmatchedMetaOrder = batch.unmatchedMetaOrder;
}
