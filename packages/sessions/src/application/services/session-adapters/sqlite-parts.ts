import { definedFields } from "@rivus/agent-kit-catalog/public";
import * as z from "zod/mini";

import { lenient } from "../../../lib/lenient.js";
import { type CompactionPayload } from "../../../domain/transcript/value-objects/transcript-event.js";

const Span = z.looseObject({
  start: lenient(z.number()),
  end: lenient(z.number()),
  created: lenient(z.number()),
  completed: lenient(z.number())
});
const TokenCount = z.number().check(z.nonnegative());
const ToolTextBlock = z.looseObject({
  type: z.literal("text"),
  text: z.string()
});
const ToolErrorObject = z.looseObject({
  message: z.string()
});

const CompactBoundary = z.looseObject({
  trigger: lenient(z.string()),
  preCompactTokenCount: lenient(TokenCount),
  postCompactTokenCount: lenient(TokenCount),
  truePostCompactTokenCount: lenient(TokenCount),
  preservedSegment: lenient(
    z.looseObject({
      headMessageId: lenient(z.string()),
      tailMessageId: lenient(z.string())
    })
  ),
  summaryMessageIds: lenient(z.array(lenient(z.string())))
});

const PartData = z.looseObject({
  type: z.string(),
  id: lenient(z.string()),
  name: lenient(z.string()),
  text: lenient(z.string()),
  tool: lenient(z.string()),
  callID: lenient(z.string()),
  auto: lenient(z.boolean()),
  trigger: lenient(z.string()),
  operationId: lenient(z.string()),
  timelineStatus: lenient(z.string()),
  summaryMessageId: lenient(z.string()),
  tail_start_id: lenient(z.string()),
  preCompactTokenCount: lenient(TokenCount),
  postCompactTokenCount: lenient(TokenCount),
  truePostCompactTokenCount: lenient(TokenCount),
  compactBoundary: lenient(CompactBoundary),
  state: lenient(
    z.looseObject({
      status: lenient(z.string()),
      input: lenient(z.unknown()),
      output: lenient(z.unknown()),
      content: lenient(z.array(z.unknown())),
      error: lenient(z.unknown()),
      time: lenient(Span)
    })
  ),
  time: lenient(Span)
});

/** A stored `part` / `session_part` row or inline content block's JSON as the reader uses it. */
export interface SqliteSessionPart {
  type: string;
  id?: string;
  name?: string;
  text?: string;
  tool?: string;
  callID?: string;
  auto?: boolean;
  trigger?: string;
  operationId?: string;
  timelineStatus?: string;
  summaryMessageId?: string;
  tail_start_id?: string;
  preCompactTokenCount?: number;
  postCompactTokenCount?: number;
  truePostCompactTokenCount?: number;
  compactBoundary?: {
    trigger?: string;
    preCompactTokenCount?: number;
    postCompactTokenCount?: number;
    truePostCompactTokenCount?: number;
    preservedSegment?: {
      headMessageId?: string;
      tailMessageId?: string;
    };
    summaryMessageIds?: (string | undefined)[];
  };
  state?: {
    status?: string;
    input?: unknown;
    output?: unknown;
    content?: readonly unknown[];
    error?: unknown;
    time?: { start?: number; end?: number; created?: number; completed?: number };
  };
  time?: { start?: number; end?: number; created?: number; completed?: number };
}

/** The part row's JSON `value`, or `undefined` when it is not a part record. */
export function partOf(value: unknown): SqliteSessionPart | undefined {
  return z.safeParse(PartData, value).data;
}

/** The start timestamp of a v1 (`time.start`) or v2 (`time.created`) part, falling back to `fallback`. */
export function partStartTime(part: SqliteSessionPart, fallback: number): number {
  return part.time?.start ?? part.time?.created ?? fallback;
}

/** The end timestamp of a tool result in v1 (`state.time.end`) or v2 (`part.time.completed`), falling back to `callTs`. */
export function toolEndTime(part: SqliteSessionPart, callTs: number): number {
  return part.state?.time?.end ?? part.time?.completed ?? callTs;
}

/** Tool output across v1 (`state.output`) and v2 (`state.error.message` or `state.content` blocks). */
export function toolOutputOf(state: NonNullable<SqliteSessionPart["state"]>): unknown {
  if (state.output !== undefined) {
    return state.output;
  }
  const errorMessage = z.safeParse(ToolErrorObject, state.error).data?.message;
  if (errorMessage !== undefined) {
    return errorMessage;
  }
  if (state.content !== undefined && state.content.length > 0) {
    const texts: string[] = [];
    for (const block of state.content) {
      const parsed = z.safeParse(ToolTextBlock, block).data;
      if (parsed === undefined) {
        return state.content;
      }
      texts.push(parsed.text);
    }
    return texts.join("\n");
  }
  return undefined;
}

/** Stable source identity for a SQLite row carrying a compaction boundary. */
export function compactionSourceKey(table: string, rowid: number): string {
  return `${table}:${rowid}`;
}

/** Shadowing boundary references resolved against `rows.messages` after duplicate compaction filtering. */
export interface CompactionMeta {
  readonly keepId?: string | undefined;
  readonly tailStartId?: string | undefined;
  readonly preservedHeadId?: string | undefined;
  readonly preservedTailId?: string | undefined;
  readonly summaryMessageIds?: readonly string[] | undefined;
}

/** One compaction a session names, kept until the walk selects one per operation. */
export interface Compaction {
  sourceKey: string;
  priority: number;
  payload: CompactionPayload;
  meta: CompactionMeta;
}

function compactionMetaOf(part: SqliteSessionPart): CompactionMeta {
  const boundarySummaryIds = part.compactBoundary?.summaryMessageIds?.filter(
    (id): id is string => id !== undefined && id !== ""
  );
  const summaryMessageIds =
    boundarySummaryIds !== undefined && boundarySummaryIds.length > 0
      ? boundarySummaryIds
      : part.summaryMessageId
        ? [part.summaryMessageId]
        : undefined;
  return definedFields({
    tailStartId: part.tail_start_id || undefined,
    preservedHeadId: part.compactBoundary?.preservedSegment?.headMessageId || undefined,
    preservedTailId: part.compactBoundary?.preservedSegment?.tailMessageId || undefined,
    summaryMessageIds
  });
}

function compactionTrigger(part: SqliteSessionPart): CompactionPayload["trigger"] {
  const trigger = part.compactBoundary?.trigger || part.trigger;
  if (trigger === "auto" || trigger === "reactive") {
    return "auto";
  }
  if (trigger === "manual") {
    return "manual";
  }
  if (trigger) {
    return undefined;
  }
  return part.auto === undefined ? undefined : part.auto ? "auto" : "manual";
}

/** A user boundary is authoritative when the same operation also has an assistant timeline mirror. */
export function rememberCompaction(
  compactions: Map<string, Compaction>,
  part: SqliteSessionPart,
  role: string,
  sourceKey: string
): CompactionPayload | undefined {
  if (part.timelineStatus !== undefined && part.timelineStatus !== "completed") {
    return undefined;
  }
  const postTokens =
    part.compactBoundary?.truePostCompactTokenCount ??
    part.compactBoundary?.postCompactTokenCount ??
    part.truePostCompactTokenCount ??
    part.postCompactTokenCount;
  const payload: CompactionPayload = definedFields({
    trigger: compactionTrigger(part),
    preTokens: part.compactBoundary?.preCompactTokenCount ?? part.preCompactTokenCount,
    postTokens
  });
  const key = part.operationId ? `operation:${part.operationId}` : `row:${sourceKey}`;
  const priority =
    part.compactBoundary !== undefined ? 3 : role === "user" ? 2 : part.timelineStatus === undefined ? 1 : 0;
  const previous = compactions.get(key);
  if (previous === undefined || priority > previous.priority) {
    compactions.set(key, { sourceKey, priority, payload, meta: compactionMetaOf(part) });
  }
  return payload;
}

/** Records a message-level compaction row (OpenCode v2 `session_message.type = 'compaction'`). */
export function recordMessageCompaction(
  compactions: Map<string, Compaction>,
  table: string,
  rowid: number,
  compaction: {
    readonly trigger?: CompactionPayload["trigger"] | undefined;
    readonly preTokens?: number | undefined;
    readonly summary?: string | undefined;
    readonly keepId?: string | undefined;
  }
): { readonly sourceKey: string; readonly payload: CompactionPayload } {
  const sourceKey = compactionSourceKey(table, rowid);
  const payload: CompactionPayload = definedFields({
    trigger: compaction.trigger,
    preTokens: compaction.preTokens,
    summary: compaction.summary
  });
  const meta: CompactionMeta = definedFields({ keepId: compaction.keepId || undefined });
  compactions.set(`row:${sourceKey}`, { sourceKey, priority: 3, payload, meta });
  return { sourceKey, payload };
}
