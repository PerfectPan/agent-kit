import { type CodingAgentId, definedFields } from "@rivus/agent-kit-catalog/public";
import * as z from "zod/mini";

import { type SourcePointer } from "../../../domain/transcript/value-objects/source-pointer.js";
import { type CompactionPayload } from "../../../domain/transcript/value-objects/transcript-event.js";
import { type UsageRecord } from "../../../domain/usage/value-objects/usage-record.js";
import { type Usage } from "../../../domain/usage/value-objects/usage.js";
import { lenient } from "../../../lib/lenient.js";

/** Where a stored message comes from, besides its JSON. */
export interface SqliteMessageRow {
  /** The message id, which becomes the record's request id. */
  readonly id?: string;
  readonly sessionId?: string;
  /** Row-level message type when stored beside `data`, such as OpenCode v2's `session_message.type`. */
  readonly type?: string;
  /** The row's `time_created` as a number when read from SQLite. */
  readonly created?: number;
  readonly source: SourcePointer;
  /**
   * Set when the message cannot run any more: the store is complete. An assistant message without a completion time
   * then stopped unfinished and counts at its creation time, else at its completion time.
   */
  readonly settledAt?: number;
}

/** Attaches optional model, provider, and agent-reported cost fields to a `UsageRecord`. */
export function applyUsageRecordMeta(
  record: UsageRecord,
  meta: { readonly model?: string; readonly provider?: string; readonly cost?: number }
): UsageRecord {
  if (meta.model) {
    record.model = meta.model;
  }
  if (meta.provider) {
    record.provider = meta.provider;
  }
  if (meta.cost !== undefined) {
    record.costUsd = meta.cost;
    record.costSource = "agent";
  }
  return record;
}

const SqliteTokens = z.looseObject({
  input: lenient(z.number()),
  output: lenient(z.number()),
  reasoning: lenient(z.number()),
  total: lenient(z.number()),
  cache: lenient(z.looseObject({ read: lenient(z.number()), write: lenient(z.number()) }))
});

/** The `tokens` object the opencode-family stores (opencode, ZCode), as the schema reads it. */
export interface SqliteMessageTokens {
  input?: number;
  output?: number;
  reasoning?: number;
  total?: number;
  cache?: { read?: number; write?: number };
}

/** The parsed `tokens` of a stored message, or undefined when the field is absent or malformed. */
export function sqliteMessageTokensOf(value: unknown): SqliteMessageTokens | undefined {
  return z.safeParse(SqliteTokens, value).data;
}

const SqliteNestedModel = z.looseObject({
  id: lenient(z.string()),
  providerID: lenient(z.string()),
  providerId: lenient(z.string())
});

const NonNegativeTokens = z.number().check(z.nonnegative());

const SqliteStoredMessage = z.looseObject({
  id: lenient(z.string()),
  role: lenient(z.string()),
  sessionID: lenient(z.string()),
  modelId: lenient(z.string()),
  modelID: lenient(z.string()),
  providerId: lenient(z.string()),
  providerID: lenient(z.string()),
  model: lenient(SqliteNestedModel),
  finish: lenient(z.string()),
  text: lenient(z.string()),
  content: lenient(z.array(z.unknown())),
  status: lenient(z.string()),
  reason: lenient(z.string()),
  summary: lenient(z.string()),
  metadata: lenient(z.looseObject({ keepID: lenient(z.string()) })),
  preCompactTokenCount: lenient(NonNegativeTokens),
  cost: lenient(z.number()),
  time: lenient(z.looseObject({ created: lenient(z.number()), completed: lenient(z.number()) })),
  tokens: lenient(z.unknown())
});

/**
 * A stored `message` row's JSON as the shared reader uses it. Each agent parses its own message JSON into this,
 * since the model field's spelling and the meaning of the token counts differ between agents.
 */
export interface SqliteSessionMessage {
  readonly role: string;
  readonly model: string | undefined;
  readonly finish: string | undefined;
  /** The message's own creation time; the row's `time_created` stands in when it is absent. */
  readonly created: number | undefined;
  readonly completed?: number | undefined;
  readonly usage: Usage | undefined;
  /** True when this message was copied from a parent session (e.g. fork/side-chat/workflow seed) and must be skipped when attached as a child lane. */
  readonly inherited?: boolean | undefined;
  /** Inline prompt text when a user message stores its text directly on the message row (OpenCode v2). */
  readonly text?: string | undefined;
  /** Inline content blocks stored inside the message JSON (OpenCode v2 rows migrated from v1). */
  readonly content?: readonly unknown[] | undefined;
  /** Compaction boundary metadata when a message row itself represents a compaction (OpenCode v2). */
  readonly compaction?:
    | {
        readonly status?: string | undefined;
        readonly trigger?: CompactionPayload["trigger"] | undefined;
        readonly preTokens?: number | undefined;
        readonly summary?: string | undefined;
        readonly keepId?: string | undefined;
      }
    | undefined;
}

/**
 * How long a stored assistant message's model request took: `completed − created` when both are finite and the
 * completion does not precede the creation, else absent. The session reader emits it as the request's `durationMs`
 * and the usage decoder as the record's.
 */
export function requestDuration(message: Pick<SqliteSessionMessage, "created" | "completed">): number | undefined {
  const { created, completed } = message;
  if (
    created === undefined ||
    completed === undefined ||
    !Number.isFinite(created) ||
    !Number.isFinite(completed) ||
    completed < created
  ) {
    return undefined;
  }
  const duration = completed - created;
  return Number.isFinite(duration) ? duration : undefined;
}

function compactionTriggerOf(reason: string | undefined): CompactionPayload["trigger"] {
  if (reason === "auto" || reason === "reactive") {
    return "auto";
  }
  if (reason === "manual") {
    return "manual";
  }
  return undefined;
}

type SqliteStoredMessageData = z.infer<typeof SqliteStoredMessage>;

function usageModelOf(message: SqliteStoredMessageData, isV2: boolean): string | undefined {
  return message.modelId || message.modelID || (isV2 ? message.model?.id : undefined) || undefined;
}

function usageProviderOf(message: SqliteStoredMessageData, isV2: boolean): string | undefined {
  return (
    message.providerId ||
    message.providerID ||
    (isV2 ? message.model?.providerID || message.model?.providerId : undefined)
  );
}

function isTerminalCompaction(status: string | undefined): boolean {
  return status === "completed" || status === "error" || status === "failed";
}

function storedMessageTimestamp(
  message: SqliteStoredMessageData,
  row: SqliteMessageRow,
  isCompaction: boolean
): { readonly timestamp: number | undefined; readonly inProgressCompaction: boolean } {
  // OpenCode v2 compaction rows mark completion via `status` without setting `time.completed`; an explicitly
  // in-progress status must not settle early even when a completion time is also present.
  const terminalCompaction = isCompaction && isTerminalCompaction(message.status);
  const inProgressCompaction = isCompaction && message.status !== undefined && !terminalCompaction;
  const created = message.time?.created;
  const compactionFallback = created ?? row.created ?? row.settledAt;
  if (inProgressCompaction) {
    return { timestamp: row.settledAt === undefined ? undefined : compactionFallback, inProgressCompaction };
  }
  const completed = message.time?.completed;
  if (completed !== undefined) {
    return { timestamp: completed, inProgressCompaction };
  }
  if (terminalCompaction) {
    return { timestamp: compactionFallback, inProgressCompaction };
  }
  return { timestamp: row.settledAt === undefined ? undefined : (created ?? row.settledAt), inProgressCompaction };
}

/** A stored message row's JSON as the shared SQLite session reader reads it. */
export function sqliteSessionMessageOf(
  value: unknown,
  usageOf: (tokens: SqliteMessageTokens | undefined) => Usage | undefined,
  rowType?: string
): SqliteSessionMessage | undefined {
  const message = z.safeParse(SqliteStoredMessage, value).data;
  const role = rowType ?? message?.role;
  if (message === undefined || role === undefined) {
    return undefined;
  }
  const isV2 = rowType !== undefined;
  return {
    role,
    model: usageModelOf(message, isV2),
    finish: message.finish,
    created: message.time?.created,
    completed: message.time?.completed,
    usage: usageOf(sqliteMessageTokensOf(message.tokens)),
    ...definedFields({
      text: isV2 ? message.text : undefined,
      content: isV2 ? message.content : undefined,
      compaction:
        isV2 && role === "compaction"
          ? {
              status: message.status,
              trigger: compactionTriggerOf(message.reason),
              preTokens: message.preCompactTokenCount,
              summary: message.summary !== undefined && message.summary.trim().length > 0 ? message.summary : undefined,
              keepId: message.metadata?.keepID || undefined
            }
          : undefined
    })
  };
}

/**
 * The usage of one stored message of the opencode family: `undefined` for a message that is neither an assistant nor a
 * compaction message or has no token counts, and `running` for an unfinished message while the store is not settled.
 * A settled one counts at its creation time. `usageOf` turns the parsed `tokens` into the kit's counts; with
 * `messageIds` the message's own `id` and `sessionID` win over the row's columns. The record's `durationMs` is the
 * request's own time, `completed − created` when the message records a sound span (`requestDuration`).
 */
export function sqliteStoredMessageUsage(
  agent: CodingAgentId,
  value: unknown,
  row: SqliteMessageRow,
  options: {
    readonly usageOf: (tokens: SqliteMessageTokens | undefined) => Usage | undefined;
    readonly messageIds: boolean;
  }
): UsageRecord | "running" | undefined {
  const message = z.safeParse(SqliteStoredMessage, value).data;
  if (message === undefined) {
    return undefined;
  }
  const isV2 = row.type !== undefined;
  const role = row.type ?? message.role;
  const isCompaction = isV2 && role === "compaction";
  if (role !== "assistant" && !isCompaction) {
    return undefined;
  }
  const { timestamp, inProgressCompaction } = storedMessageTimestamp(message, row, isCompaction);
  if (timestamp === undefined) {
    return "running";
  }
  const usage = options.usageOf(sqliteMessageTokensOf(message.tokens));
  if (!usage) {
    return undefined;
  }
  const id = (options.messageIds ? message.id : undefined) ?? row.id;
  const sessionId = (options.messageIds ? message.sessionID : undefined) ?? row.sessionId ?? "unknown";
  const durationMs = inProgressCompaction
    ? undefined
    : requestDuration({ created: message.time?.created, completed: message.time?.completed });
  const record: UsageRecord = definedFields({
    agent,
    sessionId,
    granularity: "request" as const,
    requestId: id || undefined,
    timestamp,
    usage,
    durationMs,
    source: row.source
  });
  return applyUsageRecordMeta(record, {
    model: usageModelOf(message, isV2),
    provider: usageProviderOf(message, isV2),
    cost: message.cost
  });
}
