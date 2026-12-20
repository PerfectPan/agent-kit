import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type Capability,
  MAIN_LANE_ID,
  type ReadFailed,
  type SessionPlatform,
  type SessionPromptsOptions,
  type SessionReadError,
  type SessionRef,
  type SessionSummaryWithPrompts,
  type SourcedRecord,
  type TranscriptEvent,
  type UnknownFormatGeneration,
  catchIoFailure,
  emptyPrompts,
  emptyTotals,
  finishPass,
  readFailed,
  tallyTranscriptPart,
  unknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";

import { DSH_ID } from "../facts.js";
import { dshSessionIdOf, resolveDshChildPath } from "../layout.js";
import { type DshSubagentCatalogValue, dshEventOf, dshHeaderOf } from "../records.js";
import { readDshText } from "../records/zstd.js";
import { type DshTranslation, createDshTranslation, dshInheritedSeedEndIndex } from "./events.js";
import { splitDshRecords } from "./read.js";

/** The failure a compressed source reports when the host has no decoder or the bytes do not decode. */
export function undecodable(path: string, reason: "no-decompressor" | "decode-failed"): ReadFailed {
  return readFailed(
    path,
    reason === "no-decompressor"
      ? "zstd decompression is not available on this platform"
      : "the session file could not be decoded"
  );
}

export async function readDshRecords(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined
): Promise<Result<ReturnType<typeof splitDshRecords>, SessionReadError>> {
  const decoded = await catchIoFailure(platform, ref.path, signal, (guarded) =>
    readDshText(guarded, ref.path, { signal })
  );
  if (!decoded.ok) {
    return decoded;
  }
  if (decoded.value === undefined) {
    return err(readFailed(ref.path, "the session file could not be decoded"));
  }
  if ("undecodable" in decoded.value) {
    return err(undecodable(ref.path, decoded.value.undecodable));
  }
  return ok(splitDshRecords(decoded.value.text, ref.path, decoded.value.codec));
}

export function runDshRecords(
  records: readonly SourcedRecord[],
  translation: DshTranslation,
  onParts?: (parts: readonly TranscriptEvent[]) => void
): Result<void, UnknownFormatGeneration> {
  let last: number | undefined;
  for (const record of records) {
    const event = dshEventOf(record.value);
    const ts = event?.time ?? last ?? 1;
    last = ts;
    const step = translation.step(record, ts);
    if (!step.ok) {
      return step;
    }
    if (onParts !== undefined) {
      onParts(step.value);
    }
  }
  return ok(undefined);
}

/** Stable k-way merge by timestamp that preserves every source file's internal event order. */
export function mergeLaneEvents(groups: readonly (readonly TranscriptEvent[])[]): TranscriptEvent[] {
  const cursors = groups.map(() => 0);
  const out: TranscriptEvent[] = [];
  for (;;) {
    let bestGroup = -1;
    let bestTs = Number.POSITIVE_INFINITY;
    for (let i = 0; i < groups.length; i += 1) {
      const group = groups[i]!;
      const cursor = cursors[i]!;
      if (cursor >= group.length) {
        continue;
      }
      const ts = group[cursor]!.ts;
      if (ts < bestTs) {
        bestTs = ts;
        bestGroup = i;
      }
    }
    if (bestGroup === -1) {
      break;
    }
    out.push(groups[bestGroup]![cursors[bestGroup]!]!);
    cursors[bestGroup]! += 1;
  }
  return out;
}

export function appendAll<T>(target: T[], items: readonly T[]): void {
  for (const item of items) {
    target.push(item);
  }
}

export async function summarizeDsh(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined,
  promptsOptions: SessionPromptsOptions | undefined
): Promise<Result<SessionSummaryWithPrompts, SessionReadError>> {
  const split = await readDshRecords(platform, ref, signal);
  if (!split.ok) {
    return split;
  }
  const { records } = split.value;
  if (records.length === 0) {
    return err(unknownFormatGeneration(DSH_ID, { file: ref.path, offset: 0, length: 0, line: 1 }));
  }
  const totals = emptyTotals();
  const prompts = emptyPrompts(promptsOptions);
  const noPrompts = emptyPrompts();
  const seen = new Set<Capability>();

  const translation = createDshTranslation(
    definedFields({
      retain: false,
      sessionId: ref.sessionId,
      inheritedSeedEndIndex: dshInheritedSeedEndIndex(records)
    })
  );
  let mainSessionId = ref.sessionId;
  const mainParts: TranscriptEvent[] = [];
  const ran = runDshRecords(records, translation, (parts) => {
    appendAll(mainParts, parts);
  });
  if (!ran.ok) {
    return ran;
  }
  const firstHeader = records[0] === undefined ? undefined : dshHeaderOf(records[0].value);
  if (firstHeader?.id !== undefined) {
    mainSessionId = firstHeader.id;
  }

  const visited = new Set<string>([dshSessionIdOf(ref.path)]);
  if (mainSessionId !== undefined) {
    visited.add(mainSessionId);
  }
  const laneGroups: (readonly TranscriptEvent[])[] = [mainParts];
  let subagentCount = 0;

  async function summarizeChildren(parentPath: string, entries: readonly DshSubagentCatalogValue[]): Promise<void> {
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (entry.mode === "external" || visited.has(entry.childId)) {
        continue;
      }
      visited.add(entry.childId);
      subagentCount += 1;
      seen.add("subagents");
      const childPath = await resolveDshChildPath(platform, parentPath, entry.childId, signal);
      if (childPath === undefined) {
        continue;
      }
      const childSplit = await readDshRecords(
        platform,
        { agent: DSH_ID, path: childPath, sessionId: entry.childId },
        signal
      );
      if (!childSplit.ok || childSplit.value.records.length === 0) {
        continue;
      }
      const childTranslation = createDshTranslation({
        retain: false,
        sessionId: entry.childId,
        agentId: entry.childId,
        inheritedSeedEndIndex: dshInheritedSeedEndIndex(childSplit.value.records),
        stripInheritedSeed: true
      });
      const childParts: TranscriptEvent[] = [];
      const childRan = runDshRecords(childSplit.value.records, childTranslation, (parts) => {
        appendAll(childParts, parts);
      });
      if (!childRan.ok) {
        continue;
      }
      laneGroups.push(childParts);
      await summarizeChildren(childPath, childTranslation.subagents());
    }
  }

  await summarizeChildren(ref.path, translation.subagents());

  const ordered = laneGroups.length > 1 ? mergeLaneEvents(laneGroups) : mainParts;
  for (const part of ordered) {
    if (part.agentId !== undefined && part.agentId !== MAIN_LANE_ID) {
      if (part.kind === "user") {
        continue;
      }
      tallyTranscriptPart(part, totals, noPrompts, seen);
    } else {
      tallyTranscriptPart(part, totals, prompts, seen);
    }
  }

  return ok(finishPass(totals, [...seen], subagentCount, prompts.list));
}
