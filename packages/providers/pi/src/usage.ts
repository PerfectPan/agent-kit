import * as z from "zod/mini";
import { definedFields, ok } from "@rivus/agent-kit-catalog/spi";
import {
  sourceOf,
  timeOf,
  compactUsage,
  type Usage,
  type UsageRecord,
  lenient,
  logTimestamp,
  type UsageFile,
  type UsageLineDecoder,
  basenamePath,
  type UsageDecoder,
  decodeJsonlUsage,
  fileSources,
  type JsonlUsageLayout,
  sameFile,
  usageWindowKey
} from "@rivus/agent-kit-sessions/spi";
import { PI_ID as AGENT } from "./facts.js";
import { PI_SESSION_FILES, piSessionStem, piUsageRoots } from "./layout.js";
import { piRawUsageOf, type PiUsageValue } from "./records.js";

/** A session file record: a `session` header, or an entry whose message carries the counts. */
const PiRecord = z.looseObject({
  id: lenient(z.string()),
  type: lenient(z.string()),
  parentSession: lenient(z.string()),
  timestamp: logTimestamp,
  message: lenient(
    z.looseObject({
      role: lenient(z.string()),
      model: lenient(z.string()),
      provider: lenient(z.string()),
      responseId: lenient(z.string()),
      timestamp: logTimestamp,
      usage: lenient(z.unknown())
    })
  )
});

/** The Usage of an assistant message's parsed `usage`, with the cache added back into the input. */
function piUsage(usage: PiUsageValue | undefined): Usage | undefined {
  const input = usage?.input;
  const cacheRead = usage?.cacheRead;
  const cacheWrite = usage?.cacheWrite;
  return compactUsage({
    inputTokens: input === undefined ? undefined : input + (cacheRead ?? 0) + (cacheWrite ?? 0),
    outputTokens: usage?.output,
    totalTokens: usage?.totalTokens,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    cacheWrite1hTokens: usage?.cacheWrite1h,
    reasoningTokens: usage?.reasoning
  });
}

interface PiUsageState {
  sessionId?: string;
  /** The header time of a forked or branched session: earlier entries are the parent's copies. */
  forkTime?: number;
  lastTime?: number;
}

/** The state a cursor carries back, reading only the fields it understands. */
const PiSavedState = z.looseObject({
  sessionId: lenient(z.string()),
  forkTime: lenient(z.number()),
  lastTime: lenient(z.number())
});

/** A saved state is the decoder's own output, passed back through a cursor; a missing field starts empty. */
function restore(saved: unknown): PiUsageState {
  const state = z.safeParse(PiSavedState, saved).data;
  return definedFields({
    sessionId: state?.sessionId,
    forkTime: state?.forkTime,
    lastTime: state?.lastTime
  });
}

function buildPiUsageRecord(
  record: Parameters<typeof sourceOf>[0],
  sessionId: string,
  ts: number,
  usage: Usage,
  entryId: string | undefined,
  message: { readonly responseId?: string; readonly model?: string; readonly provider?: string },
  cost: number | undefined
): UsageRecord {
  const out: UsageRecord = {
    agent: AGENT,
    sessionId,
    granularity: "request",
    timestamp: ts,
    usage,
    source: sourceOf(record)
  };
  const { responseId, model, provider } = message;
  if (entryId) {
    out.requestId = entryId;
  }
  if (responseId) {
    out.responseId = responseId;
  }
  if (model) {
    out.model = model;
  }
  if (provider) {
    out.provider = provider;
  }
  if (cost !== undefined) {
    out.costUsd = cost;
    out.costSource = "agent";
  }
  return out;
}

/**
 * Pi's usage over one session file: one record per assistant message with usage, with the cost Pi logged
 * (`usage.cost.total`, kept even when 0) as the agent's. The copied entries at the start of a forked or branched
 * session are the parent's, already counted in its file, and are skipped. The entry id, unique in its session, is the
 * request id.
 */
export function piUsageLines(file: UsageFile, saved?: unknown): UsageLineDecoder {
  const state = restore(saved);
  return {
    push(record) {
      const rec = z.safeParse(PiRecord, record.value).data;
      if (!rec) {
        return ok([]);
      }
      const { message } = rec;
      const ts = timeOf(rec.timestamp) ?? timeOf(message?.timestamp) ?? state.lastTime ?? file.mtimeMs;
      state.lastTime = ts;
      if (rec.type === "session") {
        state.sessionId ??= rec.id;
        if (rec.parentSession !== undefined) {
          state.forkTime ??= timeOf(rec.timestamp);
        }
        return ok([]);
      }
      if (rec.type !== "message" || message?.role !== "assistant") {
        return ok([]);
      }
      const rawUsage = piRawUsageOf(message.usage);
      const usage = piUsage(rawUsage);
      if (!usage || (state.forkTime !== undefined && ts < state.forkTime)) {
        return ok([]);
      }
      return ok([
        buildPiUsageRecord(record, state.sessionId ?? file.sessionId, ts, usage, rec.id, message, rawUsage?.cost?.total)
      ]);
    },
    end() {
      return [];
    },
    save() {
      return structuredClone(state);
    }
  };
}

const layout: JsonlUsageLayout = {
  agent: AGENT,
  file: sameFile((path) => ({ sessionId: piSessionStem(path) })),
  decoder: piUsageLines
};

/** Every session file under `<home>/sessions`. */
export const piUsageDecoder: UsageDecoder = {
  specificationVersion: "usage-v1",
  agent: AGENT,
  usageKey: usageWindowKey,
  sources(platform, home, options = {}) {
    return fileSources(platform, AGENT, piUsageRoots(home), PI_SESSION_FILES, { ...options, identify: basenamePath });
  },
  decode(platform, target, options) {
    return decodeJsonlUsage(platform, target, layout, options);
  }
};
