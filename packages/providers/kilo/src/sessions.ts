import { definedFields, err, ok } from "@rivus/agent-kit-catalog/spi";
import {
  assignSeq,
  baseEvent,
  createSqliteSessionAdapter,
  detectEventCapabilities,
  lenient,
  mergeLanes,
  openDatabase,
  thrown,
  unknownFormatGeneration,
  type Capability,
  type SessionAdapter,
  type SqliteDatabase,
  type Transcript,
  type TranscriptEvent,
  type TranscriptEventOf
} from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";
import { KILO_DATABASE, KILO_DISPLAY_NAME, KILO_HOME, KILO_ID } from "./facts.js";
import { inheritedStep, kiloJson, kiloMessage, kiloStoredStep, kiloStepRow, kiloStepUsage } from "./records.js";
import { KILO_STEP_ROWS, unsupportedKiloSession } from "./records/storage.js";

const CAPABILITIES: readonly Capability[] = ["requests", "usage", "durations", "reasoning", "compaction", "subagents"];

const legacy = createSqliteSessionAdapter({
  agent: KILO_ID,
  databaseFile: KILO_DATABASE,
  sessionNoun: "a Kilo CLI session",
  softDeletes: false,
  messageSequence: false,
  partOrder: "id",
  message(value) {
    const message = kiloMessage(value);
    if (!message) {
      return undefined;
    }
    // Why: message.tokens is only the last step, and message.cost includes propagated child spend.
    return {
      role: message.role,
      model: message.modelID,
      finish: undefined,
      created: message.time?.created,
      completed: undefined,
      usage: undefined
    };
  }
});
const TextFlags = z.object({
  type: z.literal("text"),
  synthetic: lenient(z.boolean()),
  ignored: lenient(z.boolean())
});
const ToolFailure = z.object({ type: z.literal("tool"), state: z.object({ error: z.string() }) });
const PartKey = z.object({ rowid: z.number(), id: z.string() });

function replaceRequests(database: SqliteDatabase, transcript: Transcript, signal: AbortSignal | undefined): void {
  for (const event of transcript.events) {
    if (event.kind === "user") {
      const flags = z.safeParse(TextFlags, event.original).data;
      if (flags?.synthetic) {
        event.payload.injected = true;
      }
      if (flags?.ignored) {
        event.payload.meta = true;
      }
    } else if (event.kind === "tool_result" && event.payload.isError && event.payload.output === undefined) {
      const failure = z.safeParse(ToolFailure, event.original).data;
      if (failure) {
        event.payload.output = failure.state.error;
      }
    }
  }
  const consumed = new Set<number>();
  const skippedParts = new Map(
    transcript.skipped
      .filter((row) => row.source.sqlite?.table === "part")
      .map((row) => [row.source.sqlite!.rowid, row.source])
  );
  const expand = (request: TranscriptEventOf<"request">, outputs: TranscriptEvent[]): TranscriptEvent[] => {
    signal?.throwIfAborted();
    const messageId = request.payload.responseId!;
    const steps = database
      .prepare(`${KILO_STEP_ROWS} AND m.id = ? ORDER BY p.id`)
      .all(messageId)
      .flatMap((raw) => {
        const stored = kiloStoredStep(raw);
        const row = stored && kiloStepRow(stored, request.source.file);
        return row ? [{ row, stored }] : [];
      });
    if (steps.length === 0) {
      return [request, ...outputs];
    }
    transcript.skipped.push({ source: request.source, reason: "assistant-message-envelope" });
    const parts = new Map(
      database
        .prepare("SELECT rowid, id FROM part WHERE message_id = ? ORDER BY id")
        .all(messageId)
        .map((raw) => z.parse(PartKey, raw))
        .map((part) => [part.rowid, part.id])
    );
    const requests = steps.map(({ row, stored }) => {
      if (inheritedStep(row)) {
        return undefined;
      }
      const source = skippedParts.get(stored.row) ?? row.source;
      consumed.add(stored.row);
      const usage = kiloStepUsage(row);
      const start = row.step.time?.start;
      const end = row.step.time?.end;
      const duration =
        row.step.time?.elapsed ?? (start !== undefined && end !== undefined && end >= start ? end - start : undefined);
      return baseEvent(
        { ...source, value: kiloJson(stored.data) },
        "request",
        definedFields({
          granularity: "request" as const,
          responseId: row.id,
          model: row.step.model?.modelID || row.message.modelID || undefined,
          finishReason: row.step.reason,
          usage: usage?.usage,
          startedAt: start,
          durationMs: duration,
          costUsd: row.step.cost,
          costSource: row.step.cost === undefined ? undefined : "agent"
        }),
        definedFields({
          id: row.id,
          ts: start ?? row.created,
          requestId: `request:${row.id}`,
          agentId: request.agentId
        })
      );
    });
    const events: TranscriptEvent[] = [];
    let next = 0;
    for (const output of outputs) {
      const partId = parts.get(output.source.sqlite!.rowid);
      const found = partId === undefined ? -1 : steps.findIndex(({ row }) => row.id >= partId);
      const index = found < 0 ? steps.length - 1 : found;
      while (next <= index) {
        const event = requests[next++];
        if (event) {
          events.push(event);
        }
      }
      // Why: content after the last settlement can belong to a still-running step.
      const parent = found < 0 ? undefined : requests[index];
      if (parent) {
        output.requestId = parent.requestId!;
      } else {
        delete output.requestId;
      }
      events.push(output);
    }
    while (next < requests.length) {
      const event = requests[next++];
      if (event) {
        events.push(event);
      }
    }
    return events;
  };
  const lanes = transcript.agents.map((lane) => {
    const events = transcript.events.filter((event) => (event.agentId ?? "main") === lane.id);
    const grouped = new Map<string, TranscriptEvent[]>();
    for (const event of events) {
      if (event.kind !== "request" && event.requestId) {
        const group = grouped.get(event.requestId) ?? [];
        group.push(event);
        grouped.set(event.requestId, group);
      }
    }
    const owned = new Set([...grouped.values()].flat());
    return events.flatMap((event) =>
      event.kind === "request" ? expand(event, grouped.get(event.requestId!) ?? []) : owned.has(event) ? [] : [event]
    );
  });
  transcript.events = mergeLanes(lanes);
  transcript.skipped = transcript.skipped.filter(
    (record) => record.source.sqlite?.table !== "part" || !consumed.has(record.source.sqlite.rowid)
  );
  assignSeq(transcript.events);
  const seen = new Set(detectEventCapabilities(transcript.events));
  if (transcript.agents.length > 1) {
    seen.add("subagents");
  }
  if (transcript.events.some((event) => event.kind === "request" && event.payload.durationMs !== undefined)) {
    seen.add("durations");
  }
  transcript.capabilities = CAPABILITIES.filter((capability) => seen.has(capability));
}

export const kiloSessionAdapter: SessionAdapter = {
  specificationVersion: "sessions-v1",
  agent: KILO_ID,
  displayName: KILO_DISPLAY_NAME,
  home: KILO_HOME,
  capabilities: CAPABILITIES,
  roots: (home) => legacy.roots(home),
  discover: (platform, root, options) => legacy.discover(platform, root, options),
  async detect(platform, ref) {
    return ref.path.replaceAll("\\", "/").endsWith(`/${KILO_DATABASE}`) && legacy.detect(platform, ref);
  },
  async load(platform, ref, options = {}) {
    options.signal?.throwIfAborted();
    const opened = openDatabase(platform, ref.path);
    if (!opened.ok) {
      return opened;
    }
    const database = opened.value;
    try {
      // Why: text and step usage must observe one snapshot even while Kilo is writing to its WAL.
      database.exec("BEGIN");
      const loaded = await legacy.load(
        {
          ...platform,
          sqlite: {
            open: () => ({
              prepare: (sql) => database.prepare(sql),
              exec: (sql) => database.exec(sql),
              close() {}
            })
          }
        },
        ref,
        options
      );
      if (!loaded.ok) {
        return loaded;
      }
      for (const lane of loaded.value.agents) {
        options.signal?.throwIfAborted();
        const session = lane.id === "main" ? ref.sessionId : lane.id;
        if (unsupportedKiloSession((sql, ...params) => database.prepare(sql).all(...params), session)) {
          return err(unknownFormatGeneration(KILO_ID, { file: ref.path, offset: 0, length: 0, line: 1 }));
        }
      }
      replaceRequests(database, loaded.value, options.signal);
      return ok(loaded.value);
    } catch (error) {
      options.signal?.throwIfAborted();
      return err(thrown(ref.path, error));
    } finally {
      database.close();
    }
  }
};
