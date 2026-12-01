import * as z from "zod/mini";
import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  baseEvent,
  lenient,
  skipRecord,
  sqliteSource,
  type Capability,
  type SkippedRecord,
  type SqliteDatabase,
  type TranscriptEvent,
  type TranscriptEventBody
} from "@rivus/agent-kit-sessions/spi";
import { gooseLedgerPage, gooseLedgerRecord, gooseTime } from "../records.js";
import { gooseMessageRows } from "./rows.js";

export const GOOSE_CAPABILITIES: readonly Capability[] = ["requests", "usage", "reasoning", "compaction", "subagents"];

const Message = z.object({
  id: z.number(),
  role: z.enum(["user", "assistant"]),
  created_timestamp: z.number(),
  content_json: z.string(),
  metadata_json: lenient(z.string())
});
const Metadata = z.object({
  userVisible: lenient(z.boolean()),
  turnContext: lenient(z.boolean()),
  compactionSummary: lenient(z.boolean())
});
const Annotations = lenient(z.object({ audience: lenient(z.array(z.enum(["user", "assistant"]))) }));
const Part = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string(), annotations: Annotations }),
  z.object({ type: z.literal("image"), mimeType: lenient(z.string()), annotations: Annotations }),
  z.object({ type: z.literal("document"), mimeType: z.string(), name: lenient(z.string()) }),
  z.object({ type: z.literal("thinking"), thinking: z.string() }),
  z.object({ type: z.literal("reasoning"), text: z.string() }),
  z.object({ type: z.literal("redactedThinking") }),
  z.object({
    type: z.literal("toolRequest"),
    id: z.string(),
    toolCall: z.discriminatedUnion("status", [
      z.object({
        status: z.literal("success"),
        value: z.object({ name: z.string(), arguments: z.optional(z.unknown()) })
      }),
      z.object({ status: z.literal("error"), error: z.string() })
    ])
  }),
  z.object({
    type: z.literal("toolResponse"),
    id: z.string(),
    toolResult: z.discriminatedUnion("status", [
      z.object({
        status: z.literal("success"),
        value: z.union([
          z.array(z.unknown()),
          z.object({ content: z.array(z.unknown()), isError: lenient(z.boolean()) })
        ])
      }),
      z.object({ status: z.literal("error"), error: z.string() })
    ])
  })
]);

function json(text: string | undefined): unknown {
  try {
    return text === undefined ? undefined : (JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}

function bodyOf(
  part: z.infer<typeof Part>,
  role: "user" | "assistant",
  injected: boolean
): TranscriptEventBody | undefined {
  if (
    (part.type === "text" || part.type === "image") &&
    part.annotations?.audience !== undefined &&
    !part.annotations.audience.includes("user")
  ) {
    injected = true;
  }
  switch (part.type) {
    case "text":
      return { kind: role, payload: definedFields({ text: part.text, injected: injected ? true : undefined }) };
    case "image":
      return {
        kind: role,
        payload: definedFields({ image: true, mediaType: part.mimeType, injected: injected ? true : undefined })
      };
    case "document":
      return {
        kind: role,
        payload: definedFields({
          mediaType: part.mimeType,
          name: part.name,
          document: true,
          injected: injected ? true : undefined
        })
      };
    case "thinking":
      return { kind: "reasoning", payload: { text: part.thinking } };
    case "reasoning":
      return { kind: "reasoning", payload: { text: part.text } };
    case "redactedThinking":
      return { kind: "reasoning", payload: { redacted: true } };
    case "toolRequest":
      return part.toolCall.status === "success"
        ? {
            kind: "tool_call",
            payload: definedFields({
              callId: part.id,
              name: part.toolCall.value.name,
              args: part.toolCall.value.arguments
            })
          }
        : undefined;
    case "toolResponse": {
      const result = part.toolResult;
      if (result.status === "error") {
        return { kind: "tool_result", payload: { callId: part.id, output: result.error, isError: true } };
      }
      const value = result.value;
      return {
        kind: "tool_result",
        payload: Array.isArray(value)
          ? { callId: part.id, output: value }
          : definedFields({ callId: part.id, output: value.content, isError: value.isError ? true : undefined })
      };
    }
  }
}

export interface GooseRecordEvents {
  readonly events: TranscriptEvent[];
  readonly skipped: SkippedRecord[];
}

function messageEvents(raw: unknown, path: string, agentId: string | undefined): GooseRecordEvents {
  const events: TranscriptEvent[] = [];
  const skipped: SkippedRecord[] = [];
  const row = z.safeParse(Message, raw).data;
  const id = z.safeParse(z.object({ id: z.number() }), raw).data?.id ?? 0;
  const content = json(row?.content_json);
  const source = { ...sqliteSource(path, "messages", "content_json", id, id * 2 - 1), value: content };
  const metadata = z.safeParse(Metadata, json(row?.metadata_json)).data;
  const parts = z.safeParse(z.array(z.unknown()), content).data;
  const fields = definedFields({ ts: row === undefined ? 0 : gooseTime(row.created_timestamp), agentId });
  if (row === undefined || parts === undefined) {
    skipRecord(skipped, source, "invalid-message");
  } else if (metadata?.compactionSummary === true) {
    const text = parts
      .flatMap((part) => {
        const parsed = z.safeParse(Part, part).data;
        return parsed?.type === "text" ? [parsed.text] : [];
      })
      .join("\n");
    events.push(baseEvent(source, "compaction", { summary: text }, { ...fields, id: `message:${id}:compaction` }));
  } else {
    for (const [index, value] of parts.entries()) {
      const part = z.safeParse(Part, value).data;
      const body =
        part === undefined
          ? undefined
          : bodyOf(part, row.role, metadata?.userVisible === false || metadata?.turnContext === true);
      if (body === undefined) {
        skipRecord(skipped, source, "unsupported-content");
      } else {
        events.push(baseEvent(source, body.kind, body.payload, { ...fields, id: `message:${id}:${index}` }));
      }
    }
    if (parts.length === 0) {
      skipRecord(skipped, source, "empty-message");
    }
  }
  return { events, skipped };
}

/** One message or ledger row at a time, so summarization never retains the conversation's payloads. */
export function* gooseLaneRecords(
  database: SqliteDatabase,
  path: string,
  sessionId: string,
  agentId: string | undefined,
  signal: AbortSignal | undefined
): Generator<GooseRecordEvents> {
  for (const row of gooseMessageRows(database, sessionId)) {
    signal?.throwIfAborted();
    yield messageEvents(row, path, agentId);
  }
  for (let after = 0; ;) {
    signal?.throwIfAborted();
    const page = gooseLedgerPage(database, sessionId, after);
    for (const raw of page) {
      const record = gooseLedgerRecord(raw, path);
      const id = z.parse(z.object({ id: z.number() }), raw).id;
      after = id;
      const source = { ...sqliteSource(path, "usage_ledger", "id", id, id * 2), value: id };
      yield record === undefined
        ? {
            events: [],
            skipped: [{ source, reason: "ledger-without-usage" }]
          }
        : {
            events: [
              baseEvent(
                source,
                "request",
                definedFields({
                  granularity: record.granularity,
                  model: record.model,
                  usage: record.usage,
                  costUsd: record.costUsd
                }),
                definedFields({ id: `ledger:${id}`, ts: record.timestamp, agentId })
              )
            ],
            skipped: []
          };
    }
    if (page.length < 500) {
      return;
    }
  }
}
