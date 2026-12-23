import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  type Lane,
  MAIN_LANE_ID,
  type ParsedTranscript,
  type SessionPlatform,
  type SkippedRecord,
  type TranscriptEvent,
  finalizeTranscriptEvents
} from "@rivus/agent-kit-sessions/spi";

import { DSH_ID } from "../facts.js";
import { resolveDshChildPath } from "../layout.js";
import type { DshSubagentCatalogValue } from "../records.js";
import { createDshTranslation, dshInheritedSeedEndIndex } from "./events.js";
import { type DshTextRecords } from "./read.js";
import { appendAll, mergeLaneEvents, readDshRecords, runDshRecords } from "./summarize.js";

function unavailableLane(entry: DshSubagentCatalogValue, parentId: string): Lane {
  return definedFields({
    id: entry.childId,
    parentId,
    title: entry.label,
    unavailable: true as const
  });
}

export async function openDshChild(
  platform: SessionPlatform,
  childPath: string,
  childId: string,
  retain: boolean,
  signal: AbortSignal | undefined
): Promise<
  { readonly split: DshTextRecords; readonly translation: ReturnType<typeof createDshTranslation> } | undefined
> {
  const childSplit = await readDshRecords(platform, { agent: DSH_ID, path: childPath, sessionId: childId }, signal);
  if (!childSplit.ok || childSplit.value.records.length === 0) {
    return undefined;
  }
  const translation = createDshTranslation({
    retain,
    sessionId: childId,
    agentId: childId,
    inheritedSeedEndIndex: dshInheritedSeedEndIndex(childSplit.value.records),
    stripInheritedSeed: true
  });
  return { split: childSplit.value, translation };
}

export interface AttachDshChildrenHooks {
  readonly onMissing?: (parentPath: string, childId: string) => void;
  readonly onResolvedPath?: (parentPath: string, childPath: string, childId: string) => Promise<void> | void;
}

export function localUnvisitedChildren(
  entries: readonly DshSubagentCatalogValue[],
  visited: Set<string>,
  signal: AbortSignal | undefined
): DshSubagentCatalogValue[] {
  const out: DshSubagentCatalogValue[] = [];
  for (const entry of entries) {
    signal?.throwIfAborted();
    if (entry.mode === "external" || visited.has(entry.childId)) {
      continue;
    }
    visited.add(entry.childId);
    out.push(entry);
  }
  return out;
}

export async function attachDshChildren(
  platform: SessionPlatform,
  rootPath: string,
  rootEntries: readonly DshSubagentCatalogValue[],
  visited: Set<string>,
  parsedAgents: Lane[],
  eventGroups: (readonly TranscriptEvent[])[],
  targetSkipped: SkippedRecord[],
  signal: AbortSignal | undefined,
  hooks: AttachDshChildrenHooks = {}
): Promise<void> {
  async function attach(
    parentPath: string,
    parentLaneId: string,
    entries: readonly DshSubagentCatalogValue[]
  ): Promise<void> {
    for (const entry of localUnvisitedChildren(entries, visited, signal)) {
      const childPath = await resolveDshChildPath(platform, parentPath, entry.childId, signal);
      if (childPath === undefined) {
        hooks.onMissing?.(parentPath, entry.childId);
        parsedAgents.push(unavailableLane(entry, parentLaneId));
        continue;
      }
      await hooks.onResolvedPath?.(parentPath, childPath, entry.childId);
      const opened = await openDshChild(platform, childPath, entry.childId, true, signal);
      if (opened === undefined || !runDshRecords(opened.split.records, opened.translation).ok) {
        parsedAgents.push(unavailableLane(entry, parentLaneId));
        continue;
      }
      const childParsed = opened.translation.finish();
      parsedAgents.push(
        definedFields({
          id: entry.childId,
          parentId: parentLaneId,
          title: entry.label,
          systemPrompt: opened.translation.systemPrompt()
        })
      );
      eventGroups.push(childParsed.events);
      appendAll(targetSkipped, childParsed.skipped);
      appendAll(targetSkipped, opened.split.skipped);
      await attach(childPath, entry.childId, opened.translation.subagents());
    }
  }

  await attach(rootPath, MAIN_LANE_ID, rootEntries);
}

/** Merges child lane events into `parsed`, finalizing ordering/seq/endedAt, and returns the max child event timestamp. */
export function mergeDshEventGroups(
  parsed: ParsedTranscript,
  eventGroups: readonly (readonly TranscriptEvent[])[]
): number | undefined {
  if (eventGroups.length <= 1) {
    return undefined;
  }
  const merged = mergeLaneEvents(eventGroups);
  finalizeTranscriptEvents(merged);
  parsed.events = merged;
  let maxChildEventTs: number | undefined;
  for (const event of merged) {
    if (event.agentId !== undefined && event.agentId !== MAIN_LANE_ID) {
      maxChildEventTs = maxChildEventTs === undefined ? event.ts : Math.max(maxChildEventTs, event.ts);
    }
  }
  const lastEvent = merged.at(-1);
  if (lastEvent !== undefined) {
    parsed.session.endedAt =
      parsed.session.endedAt === undefined ? lastEvent.ts : Math.max(parsed.session.endedAt, lastEvent.ts);
  }
  return maxChildEventTs;
}
