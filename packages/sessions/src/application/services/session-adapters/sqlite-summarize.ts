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
  finishPass
} from "../../../domain/transcript/services/fold-transcript.js";
import { requestUsage } from "../../../domain/transcript/services/turns.js";
import { type Capability } from "../../../domain/transcript/value-objects/transcript.js";
import { type Usage } from "../../../domain/usage/value-objects/usage.js";
import type { SessionReadError } from "../../spi.js";
import { advanceTime, mergeLanes } from "./lane-merge.js";
import type { SqliteSessionLayout } from "./sqlite.js";
import {
  type Compaction,
  partOf,
  partStartTime,
  rememberCompaction,
  type SqliteSessionPart,
  toolEndTime
} from "./sqlite-parts.js";
import {
  adapterCapabilities,
  compactionSourceKey,
  parseIntegerColumn,
  parseJson,
  parseMessageKey,
  parseSessionRow,
  parseTextColumn,
  type Queries,
  recordMessageCompaction,
  requestDuration,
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
  for (const session of sessions) {
    const compactions = new Map<string, Compaction>();
    // Keep only request facts and potential compaction boundaries. Other emitted events (including prompt snapshots
    // emitted before the session's messages) contribute a maximum timestamp between them; discarded mirrors must not
    // advance the clock of the following request.
    const steps: SummaryStep[] = [];
    let priorTs = -Infinity;
    const recordAssistantPart = (part: SqliteSessionPart, partTs: number, sourceKey: string, role: string): void => {
      if (part.type === "compaction") {
        if (rememberCompaction(compactions, part, role, sourceKey) !== undefined) {
          steps.push({ kind: "compaction", priorTs, ts: partTs, sourceKey });
          priorTs = -Infinity;
        }
      } else if (part.type === "text" || part.type === "reasoning") {
        priorTs = advanceTime(priorTs, partTs);
        if (part.type === "reasoning") {
          seen.add("reasoning");
        }
      } else if (part.type === "tool") {
        priorTs = advanceTime(priorTs, partTs);
        const state = part.state;
        if (state?.status === "completed" || state?.status === "error") {
          priorTs = advanceTime(priorTs, toolEndTime(part, partTs));
          if (state.status === "error" || state.error !== undefined) {
            totals.failedTools += 1;
          }
        }
      }
    };
    const promptSnapshots = layout.promptSnapshots;
    if (queries.entries !== undefined && promptSnapshots !== undefined) {
      for (const row of database.prepare(queries.entries).all(session.id, promptSnapshots.entryType)) {
        const json = parseJson(parseTextColumn(row.data));
        const snapshot = json.ok ? layout.promptSnapshots?.parse(json.value) : undefined;
        if (snapshot?.systemPrompt !== undefined) {
          seen.add("systemPrompt");
          priorTs = advanceTime(priorTs, parseIntegerColumn(row.time_created));
        }
      }
    }
    const messageKeys = database
      .prepare(queries.messageKeys)
      .all(session.id)
      .map((row) => parseMessageKey(row));
    for (const key of messageKeys) {
      options.signal?.throwIfAborted();
      const json = parseJson(parseTextColumn(messageData.get(key.rowid)?.data));
      const message = json.ok ? layout.message(json.value, key.type) : undefined;
      if (
        message === undefined ||
        (session.id !== sessionId && message.inherited) ||
        (message.role !== "user" && message.role !== "assistant" && message.role !== "compaction")
      ) {
        continue;
      }
      const ts = message.created ?? key.time_created;
      if (message.role === "compaction") {
        const status = message.compaction?.status;
        if (status !== undefined && status !== "completed") {
          continue;
        }
        if (message.usage !== undefined) {
          const durationMs = requestDuration(message);
          seen.add("requests");
          seen.add("usage");
          if (durationMs !== undefined) {
            seen.add("durations");
          }
          steps.push({ kind: "request", priorTs, ts, model: message.model, usage: message.usage, durationMs });
          priorTs = -Infinity;
        }
        const { sourceKey } = recordMessageCompaction(
          compactions,
          queries.tables.message,
          key.rowid,
          message.compaction
        );
        steps.push({ kind: "compaction", priorTs, ts, sourceKey });
        priorTs = -Infinity;
        continue;
      }
      if (message.role === "user" && message.text) {
        priorTs = advanceTime(priorTs, ts);
        if (session.id === sessionId) {
          totals.turns += 1;
          if (prompts.list !== undefined && prompts.list.length < (options.prompts?.limit ?? 0)) {
            prompts.add(message.text);
          }
        }
      }
      if (message.role === "assistant") {
        const durationMs = requestDuration(message);
        seen.add("requests");
        if (message.usage !== undefined) {
          seen.add("usage");
        }
        if (durationMs !== undefined) {
          seen.add("durations");
        }
        steps.push({ kind: "request", priorTs, ts, model: message.model, usage: message.usage, durationMs });
        priorTs = -Infinity;
        if (message.content !== undefined) {
          const sourceKey = compactionSourceKey(queries.tables.message, key.rowid);
          for (const block of message.content) {
            const part = partOf(block);
            if (part !== undefined) {
              recordAssistantPart(part, partStartTime(part, ts), sourceKey, message.role);
            }
          }
        }
      }
      for (const row of partsOf.all(session.id, key.id)) {
        const partJson = parseJson(parseTextColumn(row.data));
        const part = partJson.ok ? partOf(partJson.value) : undefined;
        if (part === undefined) {
          continue;
        }
        const partTs = partStartTime(part, parseIntegerColumn(row.time_created));
        const sourceKey = compactionSourceKey(queries.tables.part, parseIntegerColumn(row.rowid));
        if (message.role === "user") {
          if (part.type === "compaction") {
            if (rememberCompaction(compactions, part, message.role, sourceKey) !== undefined) {
              steps.push({ kind: "compaction", priorTs, ts: partTs, sourceKey });
              priorTs = -Infinity;
            }
          } else if (part.type === "text" && part.text) {
            priorTs = advanceTime(priorTs, ts);
            if (session.id === sessionId) {
              totals.turns += 1;
              // Main-lane order is invariant under the merge, so these are already the earliest candidates.
              if (prompts.list !== undefined && prompts.list.length < (options.prompts?.limit ?? 0)) {
                prompts.add(part.text);
              }
            }
          }
        } else {
          recordAssistantPart(part, partTs, sourceKey, message.role);
        }
      }
    }
    const selectedCompactions = new Set(Array.from(compactions.values(), (compaction) => compaction.sourceKey));
    const requests: SummaryRequest[] = [];
    let clock = -Infinity;
    for (const step of steps) {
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
    lanes.push(requests);
    for (const compaction of compactions.values()) {
      totals.compactions += 1;
      seen.add("compaction");
      if (compaction.payload.preTokens !== undefined) {
        seen.add("compactionTokens");
      }
    }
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
  const capabilities = adapterCapabilities(layout).filter((capability) => seen.has(capability));
  return ok(finishPass(totals, capabilities, sessions.length - 1, prompts.list));
}
