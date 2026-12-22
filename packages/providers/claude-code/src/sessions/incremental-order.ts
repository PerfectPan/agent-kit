import {
  inheritTimes,
  type SkippedRecord,
  type SourcedRecord,
  type StampedRecord,
  timedRecord
} from "@rivus/agent-kit-sessions/spi";
import { claudeCodeMetaPath } from "../layout.js";
import type { ClaudeCodeIncrementalState, TrackedTranscriptFile } from "./incremental-files.js";

export function stampNewRecords(
  records: readonly SourcedRecord[],
  prevRecordCount: number,
  prevLastKnownTs: number | undefined
):
  | { status: "reset" }
  | { status: "ok"; stamped: StampedRecord[]; lastKnownTs: number | undefined; maxTs: number | undefined } {
  if (records.length === 0) {
    return { status: "ok", stamped: [], lastKnownTs: prevLastKnownTs, maxTs: undefined };
  }
  const timed = records.map(timedRecord);
  let lastKnownTs = prevLastKnownTs;
  const stamped: StampedRecord[] = [];
  let maxTs: number | undefined;

  if (prevLastKnownTs === undefined) {
    if (prevRecordCount > 0 && timed.some((entry) => entry.time !== undefined)) {
      return { status: "reset" };
    }
    const inherited = inheritTimes(timed.map((entry) => entry.time));
    for (let index = 0; index < timed.length; index++) {
      const entry = timed[index]!;
      if (entry.time !== undefined) {
        lastKnownTs = entry.time;
      }
      const ts = inherited[index]!;
      if (maxTs === undefined || ts > maxTs) {
        maxTs = ts;
      }
      stamped.push({ record: entry.record, ts });
    }
  } else {
    let current = prevLastKnownTs;
    for (const entry of timed) {
      if (entry.time !== undefined) {
        current = entry.time;
      }
      if (maxTs === undefined || current > maxTs) {
        maxTs = current;
      }
      stamped.push({ record: entry.record, ts: current });
    }
    lastKnownTs = current;
  }

  return { status: "ok", stamped, lastKnownTs, maxTs };
}

export function mergeStamped(groups: readonly (readonly StampedRecord[])[]): StampedRecord[] {
  const cursor = groups.map(() => 0);
  const out: StampedRecord[] = [];
  for (;;) {
    let pick = -1;
    for (let index = 0; index < groups.length; index++) {
      const group = groups[index]!;
      const at = cursor[index]!;
      if (at >= group.length) {
        continue;
      }
      if (pick < 0 || group[at]!.ts < groups[pick]![cursor[pick]!]!.ts) {
        pick = index;
      }
    }
    if (pick < 0) {
      return out;
    }
    const at = cursor[pick]!;
    out.push(groups[pick]![at]!);
    cursor[pick] = at + 1;
  }
}

export function recordStampedStats(
  file: TrackedTranscriptFile,
  stamped: readonly StampedRecord[],
  lastKnownTs: number | undefined,
  maxTs: number | undefined
): void {
  file.recordCount += stamped.length;
  file.lastKnownTs = lastKnownTs;
  if (maxTs !== undefined) {
    file.maxRecordTs = file.maxRecordTs === undefined ? maxTs : Math.max(file.maxRecordTs, maxTs);
  }
}

function appendFileSkipped(out: SkippedRecord[], file: TrackedTranscriptFile): void {
  out.push(...file.jsonSkipped);
  if (file.trailingSkip) {
    out.push(file.trailingSkip);
  }
}

export function buildSkippedList(state: ClaudeCodeIncrementalState): SkippedRecord[] {
  const skipped: SkippedRecord[] = [...state.translator.translateSkipped];
  appendFileSkipped(skipped, state.main);
  for (const path of state.nestedWalkOrder) {
    const transcript = state.subagentTranscripts.get(path);
    if (transcript) {
      appendFileSkipped(skipped, transcript);
    } else {
      const journal = state.subagentJournals.get(path);
      if (journal) {
        skipped.push(journal.skipped);
      }
    }
  }
  for (const path of state.transcriptOrder) {
    const meta = state.subagentMetas.get(claudeCodeMetaPath(path));
    if (meta?.kind === "matched") {
      skipped.push(meta.skipped);
    }
  }
  for (const path of state.unmatchedMetaOrder) {
    const meta = state.subagentMetas.get(path);
    if (meta?.kind === "unmatched") {
      skipped.push(meta.skipped);
    }
  }
  return skipped;
}

function recordPrecedesAnotherGroup(
  groupIndex: number,
  ts: number,
  groupOrder: readonly string[],
  prevMaxByPath: ReadonlyMap<string, number | undefined>
): boolean {
  for (let h = 0; h < groupOrder.length; h++) {
    if (h === groupIndex) {
      continue;
    }
    const otherMax = prevMaxByPath.get(groupOrder[h]!);
    if (otherMax !== undefined && (otherMax > ts || (otherMax === ts && h > groupIndex))) {
      return true;
    }
  }
  return false;
}

/**
 * Multi-file `mergeByTime` equivalence check: no new record from group `g` may precede an already-emitted record
 * from another group `h !== g`.
 */
export function isSafeMultiFileOrder(
  groupOrder: readonly string[],
  stampedByPath: ReadonlyMap<string, { stamped: readonly StampedRecord[] }>,
  prevMaxByPath: ReadonlyMap<string, number | undefined>
): boolean {
  if (groupOrder.length <= 1) {
    return true;
  }
  for (let g = 0; g < groupOrder.length; g++) {
    const delta = stampedByPath.get(groupOrder[g]!);
    if (!delta) {
      continue;
    }
    for (const { ts } of delta.stamped) {
      if (recordPrecedesAnotherGroup(g, ts, groupOrder, prevMaxByPath)) {
        return false;
      }
    }
  }
  return true;
}
