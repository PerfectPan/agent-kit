import { err, ok, type Result } from "@rivus/agent-kit-catalog/public";

import {
  type SessionPromptsOptions,
  type SessionSummaryWithPrompts
} from "../../../domain/session/value-objects/session-summary.js";
import {
  addRequest,
  addRequestDuration,
  emptyPrompts,
  emptyTotals,
  finishPass,
  type PromptSink,
  type SummaryTotals
} from "../../../domain/transcript/services/fold-transcript.js";
import { requestUsage } from "../../../domain/transcript/services/turns.js";
import { type Capability } from "../../../domain/transcript/value-objects/transcript.js";
import { type Usage } from "../../../domain/usage/value-objects/usage.js";
import type { SessionReadError } from "../../spi.js";
import { type SqliteSessionMessage, requestDuration } from "../usage-decoders/sqlite-messages.js";
import { advanceTime, mergeLanes } from "./lane-merge.js";
import type { SqliteSessionLayout } from "./sqlite.js";
import {
  type Compaction,
  compactionSourceKey,
  partOf,
  partStartTime,
  recordMessageCompaction,
  rememberCompaction,
  type SqliteSessionPart,
  toolEndTime
} from "./sqlite-parts.js";
import {
  parseIntegerColumn,
  parseJson,
  parseMessageKey,
  parseSessionRow,
  parseTextColumn,
  type Queries,
  sessionTree,
  type SqliteDatabase
} from "./sqlite-queries.js";

interface SummaryRequest {
  kind: "request";
  priorTs: number;
  ts: number;
  model: string | undefined;
  usage: Usage | undefined;
  durationMs: number | undefined;
}

type SummaryStep = SummaryRequest | { kind: "compaction"; priorTs: number; ts: number; sourceKey: string };

interface SummaryLaneContext {
  readonly layout: SqliteSessionLayout;
  readonly queries: Queries;
  readonly database: SqliteDatabase;
  readonly rootSessionId: string;
  readonly sessionId: string;
  readonly totals: SummaryTotals;
  readonly prompts: PromptSink;
  readonly promptLimit: number;
  readonly pendingPrompts: { messageId: string; text: string | undefined }[];
  readonly seen: Set<Capability>;
  readonly messageData: ReturnType<SqliteDatabase["prepare"]>;
  readonly partsOf: ReturnType<SqliteDatabase["prepare"]>;
  readonly signal: AbortSignal | undefined;
  readonly compactions: Map<string, Compaction>;
  readonly steps: SummaryStep[];
  priorTs: number;
}

function recordLaneRequest(lane: SummaryLaneContext, ts: number, message: SqliteSessionMessage): void {
  const durationMs = requestDuration(message);
  lane.seen.add("requests");
  if (message.usage !== undefined) {
    lane.seen.add("usage");
  }
  if (durationMs !== undefined) {
    lane.seen.add("durations");
  }
  lane.steps.push({
    kind: "request",
    priorTs: lane.priorTs,
    ts,
    model: message.model,
    usage: message.usage,
    durationMs
  });
  lane.priorTs = -Infinity;
}

function recordLanePrompt(lane: SummaryLaneContext, messageId: string, ts: number, text: string): void {
  lane.priorTs = advanceTime(lane.priorTs, ts);
  if (lane.sessionId === lane.rootSessionId) {
    lane.pendingPrompts.push({
      messageId,
      text: lane.prompts.list === undefined ? undefined : text
    });
  }
}

function recordLaneAssistantPart(
  lane: SummaryLaneContext,
  part: SqliteSessionPart,
  partTs: number,
  sourceKey: string | undefined,
  role: string
): void {
  if (part.type === "compaction") {
    if (sourceKey !== undefined && rememberCompaction(lane.compactions, part, role, sourceKey) !== undefined) {
      lane.steps.push({ kind: "compaction", priorTs: lane.priorTs, ts: partTs, sourceKey });
      lane.priorTs = -Infinity;
    }
  } else if (part.type === "text" || part.type === "reasoning") {
    lane.priorTs = advanceTime(lane.priorTs, partTs);
    if (part.type === "reasoning") {
      lane.seen.add("reasoning");
    }
  } else if (part.type === "tool") {
    lane.priorTs = advanceTime(lane.priorTs, partTs);
    const state = part.state;
    if (state?.status === "completed" || state?.status === "error") {
      lane.priorTs = advanceTime(lane.priorTs, toolEndTime(part, partTs));
      if (state.status === "error" || state.error !== undefined) {
        lane.totals.failedTools += 1;
      }
    }
  }
}

function scanLanePromptSnapshots(lane: SummaryLaneContext): void {
  const promptSnapshots = lane.layout.promptSnapshots;
  if (lane.queries.entries === undefined || promptSnapshots === undefined) {
    return;
  }
  for (const row of lane.database.prepare(lane.queries.entries).all(lane.sessionId, promptSnapshots.entryType)) {
    const json = parseJson(parseTextColumn(row.data));
    const snapshot = json.ok ? promptSnapshots.parse(json.value) : undefined;
    if (snapshot?.systemPrompt !== undefined) {
      lane.seen.add("systemPrompt");
      lane.priorTs = advanceTime(lane.priorTs, parseIntegerColumn(row.time_created));
    }
  }
}

function processLaneMessageParts(lane: SummaryLaneContext, messageId: string, role: string, messageTs: number): void {
  for (const row of lane.partsOf.all(lane.sessionId, messageId)) {
    const partJson = parseJson(parseTextColumn(row.data));
    const part = partJson.ok ? partOf(partJson.value) : undefined;
    if (part === undefined) {
      continue;
    }
    const partTs = partStartTime(part, parseIntegerColumn(row.time_created));
    const sourceKey = compactionSourceKey(lane.queries.tables.part, parseIntegerColumn(row.rowid));
    if (role !== "user") {
      recordLaneAssistantPart(lane, part, partTs, sourceKey, role);
      continue;
    }
    if (part.type === "compaction" && rememberCompaction(lane.compactions, part, role, sourceKey) !== undefined) {
      lane.steps.push({ kind: "compaction", priorTs: lane.priorTs, ts: partTs, sourceKey });
      lane.priorTs = -Infinity;
    } else if (part.type === "text" && part.text) {
      recordLanePrompt(lane, messageId, messageTs, part.text);
    }
  }
}

function recordLaneCompactionMessage(
  lane: SummaryLaneContext,
  rowid: number,
  ts: number,
  message: SqliteSessionMessage
): void {
  const compaction = message.compaction!;
  if (compaction.status !== "completed") {
    return;
  }
  if (message.usage !== undefined) {
    recordLaneRequest(lane, ts, message);
  }
  const { sourceKey } = recordMessageCompaction(lane.compactions, lane.queries.tables.message, rowid, compaction);
  lane.steps.push({ kind: "compaction", priorTs: lane.priorTs, ts, sourceKey });
  lane.priorTs = -Infinity;
}

function recordLaneInlineParts(lane: SummaryLaneContext, ts: number, message: SqliteSessionMessage): void {
  for (const block of message.content ?? []) {
    const part = partOf(block);
    if (part !== undefined) {
      recordLaneAssistantPart(lane, part, partStartTime(part, ts), undefined, message.role);
    }
  }
}

function processLaneMessage(lane: SummaryLaneContext, key: ReturnType<typeof parseMessageKey>): void {
  lane.signal?.throwIfAborted();
  const json = parseJson(parseTextColumn(lane.messageData.get(key.rowid)?.data));
  const message = json.ok ? lane.layout.message(json.value, key.type) : undefined;
  const isMessageCompaction = message?.role === "compaction" && message.compaction !== undefined;
  if (
    message === undefined ||
    (lane.sessionId !== lane.rootSessionId && message.inherited) ||
    (message.role !== "user" && message.role !== "assistant" && !isMessageCompaction)
  ) {
    return;
  }
  const ts = message.created ?? key.time_created;
  if (isMessageCompaction) {
    recordLaneCompactionMessage(lane, key.rowid, ts, message);
    return;
  }
  if (message.role === "user" && message.text) {
    recordLanePrompt(lane, key.id, ts, message.text);
  }
  if (message.role === "assistant") {
    recordLaneRequest(lane, ts, message);
    recordLaneInlineParts(lane, ts, message);
  }
  processLaneMessageParts(lane, key.id, message.role, ts);
}

function finalizeLane(lane: SummaryLaneContext): SummaryRequest[] {
  const selectedCompactions = new Set(Array.from(lane.compactions.values(), (compaction) => compaction.sourceKey));
  const requests: SummaryRequest[] = [];
  let clock = -Infinity;
  for (const step of lane.steps) {
    clock = advanceTime(clock, step.priorTs);
    if (step.kind === "compaction" && !selectedCompactions.has(step.sourceKey)) {
      continue;
    }
    clock = advanceTime(clock, step.ts);
    if (step.kind === "request") {
      step.ts = clock;
      requests.push(step);
    }
  }
  const summaryMessageIds = new Set<string>();
  for (const compaction of lane.compactions.values()) {
    lane.totals.compactions += 1;
    lane.seen.add("compaction");
    if (compaction.payload.preTokens !== undefined || compaction.payload.postTokens !== undefined) {
      lane.seen.add("compactionTokens");
    }
    for (const id of compaction.meta.summaryMessageIds ?? []) {
      summaryMessageIds.add(id);
    }
  }
  if (lane.sessionId === lane.rootSessionId) {
    // Filter summary messages only after surviving compactions are known, matching `translateSqliteSession`.
    for (const prompt of lane.pendingPrompts) {
      if (summaryMessageIds.has(prompt.messageId)) {
        continue;
      }
      lane.totals.turns += 1;
      if (prompt.text !== undefined && lane.prompts.list !== undefined && lane.prompts.list.length < lane.promptLimit) {
        lane.prompts.add(prompt.text);
      }
    }
  }
  return requests;
}

/**
 * The summary of one session in a bounded pass: message rows stream one at a time — the message list carries only
 * ids, each message's `data` is fetched by rowid, and only that message's parts are loaded — so a large database
 * session never materializes the whole transcript.
 */
export function summarizeSqliteSession(
  layout: SqliteSessionLayout,
  queries: Queries,
  database: SqliteDatabase,
  path: string,
  sessionId: string,
  allCapabilities: readonly Capability[],
  options: { signal?: AbortSignal; prompts?: SessionPromptsOptions }
): Result<SessionSummaryWithPrompts, SessionReadError> {
  const root = database.prepare(queries.session).get(sessionId);
  if (root === undefined) {
    return err({ _tag: "SessionNotFound", path });
  }
  const sessions = sessionTree(layout, database, queries, parseSessionRow(root), options.signal);
  const totals = emptyTotals();
  const prompts = emptyPrompts(options.prompts);
  const seen = new Set<Capability>();
  const lanes: SummaryRequest[][] = [];
  const messageData = database.prepare(queries.messageData);
  const partsOf = database.prepare(queries.partsOfMessage);
  const promptLimit = options.prompts?.limit ?? 0;
  for (const session of sessions) {
    // Keep only request facts and potential compaction boundaries. Other emitted events (including prompt snapshots
    // emitted before the session's messages) contribute a maximum timestamp between them; discarded mirrors must not
    // advance the clock of the following request.
    const lane: SummaryLaneContext = {
      layout,
      queries,
      database,
      rootSessionId: sessionId,
      sessionId: session.id,
      totals,
      prompts,
      promptLimit,
      pendingPrompts: [],
      seen,
      messageData,
      partsOf,
      signal: options.signal,
      compactions: new Map<string, Compaction>(),
      steps: [],
      priorTs: -Infinity
    };
    scanLanePromptSnapshots(lane);
    const messageKeys = database
      .prepare(queries.messageKeys)
      .all(session.id)
      .map((row) => parseMessageKey(row));
    for (const key of messageKeys) {
      processLaneMessage(lane, key);
    }
    lanes.push(finalizeLane(lane));
  }
  if (sessions.length > 1) {
    seen.add("subagents");
  }
  for (const request of mergeLanes(lanes)) {
    // The recorded fields of the request event the load gives the message.
    const { model, usage, durationMs } = request;
    addRequest(totals, requestUsage({ payload: { granularity: "request", model, usage, durationMs } }));
    addRequestDuration(totals, durationMs);
  }
  const capabilities = allCapabilities.filter((capability) => seen.has(capability));
  return ok(finishPass(totals, capabilities, sessions.length - 1, prompts.list));
}
