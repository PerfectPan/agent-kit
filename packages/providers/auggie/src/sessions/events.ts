import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  assignSeq,
  baseEvent,
  lineId,
  markOrphanToolResults,
  skipRecord,
  timeOf,
  type Capability,
  type ParsedTranscript,
  type SourcedRecord,
  type TranscriptEvent,
  type TranscriptEventBody
} from "@rivus/agent-kit-sessions/spi";
import { AUGGIE_ID } from "../facts.js";
import { contentParts, contentText, entryOf, usageOf, type AuggieHeader } from "../records.js";

export const AUGGIE_CAPABILITIES: readonly Capability[] = [
  "requests",
  "usage",
  "reasoning",
  "compaction",
  "compactionTokens",
  "subagents"
];

function ancestorIds(
  parents: ReadonlyMap<string, string | null | undefined>,
  leaf: string | undefined
): ReadonlySet<string> {
  const ancestors = new Set<string>();
  let next: string | null | undefined = leaf;
  while (next && !ancestors.has(next)) {
    ancestors.add(next);
    next = parents.get(next);
  }
  return ancestors;
}

function emitAssistantBlocks(blocks: ReturnType<typeof contentParts>, emit: (body: TranscriptEventBody) => void): void {
  for (const block of blocks) {
    if (block.type === "text") {
      emit({ kind: "assistant", payload: { text: block.text ?? "" } });
    } else if (block.type === "thinking") {
      emit({ kind: "reasoning", payload: { text: block.thinking ?? "" } });
    } else if (block.type === "toolCall" && block.id && block.name) {
      emit({
        kind: "tool_call",
        payload: definedFields({ callId: block.id, name: block.name, args: block.arguments })
      });
    } else {
      emit({ kind: "unknown", payload: { type: block.type } });
    }
  }
}

function shadowCompactionAncestors(
  events: readonly TranscriptEvent[],
  ancestorLines: ReadonlySet<number | undefined>,
  firstKept: number,
  protectedLine: number | undefined,
  eventId: string
): void {
  for (const prior of events) {
    if (
      ancestorLines.has(prior.source.line) &&
      prior.source.line < firstKept &&
      prior.source.line > (protectedLine ?? 0) &&
      prior.shadowedBy === undefined
    ) {
      prior.shadowedBy = eventId;
    }
  }
}

type AuggieEntry = NonNullable<ReturnType<typeof entryOf>>;
type AuggieMessage = NonNullable<AuggieEntry["message"]>;
type AuggieEmit = (body: TranscriptEventBody, requestId?: string, agentId?: string) => TranscriptEvent;

function emitAuggieMessage(
  entry: AuggieEntry,
  message: AuggieMessage,
  record: SourcedRecord,
  model: string | undefined,
  emit: AuggieEmit,
  skipped: ParsedTranscript["skipped"]
): void {
  if (message.role === "assistant") {
    const requestId = lineId(record);
    emit(
      {
        kind: "request",
        payload: definedFields({
          granularity: "request" as const,
          model: message.model ?? model,
          usage: usageOf(entry),
          finishReason: message.stopReason
        })
      },
      requestId
    );
    emitAssistantBlocks(contentParts(message.content), (body) => emit(body, requestId));
  } else if (message.role === "user") {
    emit({
      kind: "user",
      payload: definedFields({
        text: contentText(message.content) || undefined,
        image: contentParts(message.content).some((block) => block.type === "image") ? true : undefined
      })
    });
  } else if (message.role === "toolResult") {
    emit({
      kind: "tool_result",
      payload: definedFields({
        callId: message.toolCallId ?? "",
        output: contentText(message.content),
        isError: message.isError
      })
    });
  } else if (message.role === "bashExecution") {
    emit({
      kind: "tool_call",
      payload: { callId: entry.id, name: "bash", args: { command: message.command ?? "" } }
    });
    emit({
      kind: "tool_result",
      payload: definedFields({
        callId: entry.id,
        output: message.output,
        exitCode: message.exitCode,
        isError: message.cancelled === true || (message.exitCode !== undefined && message.exitCode !== 0)
      })
    });
  } else {
    skipRecord(skipped, record, `message-role:${message.role}`);
  }
}

function emitAuggieCompaction(
  entry: AuggieEntry,
  byId: ReadonlyMap<string, { record: SourcedRecord; entry: AuggieEntry }>,
  parents: ReadonlyMap<string, string | null | undefined>,
  events: readonly TranscriptEvent[],
  emit: AuggieEmit
): void {
  const event = emit({
    kind: "compaction",
    payload: definedFields({ summary: entry.summary, preTokens: entry.tokensBefore })
  });
  const firstKept = entry.firstKeptEntryId ? byId.get(entry.firstKeptEntryId)?.record.line : undefined;
  const protectedLine = entry.protectedHeadEntryId ? byId.get(entry.protectedHeadEntryId)?.record.line : undefined;
  if (firstKept !== undefined) {
    const ancestorLines = new Set([...ancestorIds(parents, entry.id)].map((id) => byId.get(id)?.record.line));
    shadowCompactionAncestors(events, ancestorLines, firstKept, protectedLine, event.id);
  }
}

function isSkippedAuggieEntry(
  entry: AuggieEntry | undefined
): entry is undefined | (AuggieEntry & { type: "session" | "queue_state" }) {
  return entry === undefined || entry.type === "session" || entry.type === "queue_state";
}

function emitAuggieOtherEntry(
  entry: AuggieEntry,
  record: SourcedRecord,
  state: { model: string | undefined },
  parsed: ParsedTranscript,
  byId: ReadonlyMap<string, { record: SourcedRecord; entry: AuggieEntry }>,
  parents: ReadonlyMap<string, string | null | undefined>,
  emit: AuggieEmit
): void {
  if (entry.type === "compaction") {
    emitAuggieCompaction(entry, byId, parents, parsed.events, emit);
  } else if (entry.type === "branch_summary" || entry.type === "custom_message") {
    emit({ kind: "user", payload: { text: entry.summary ?? contentText(entry.content), injected: true } });
  } else if (entry.type === "model_change") {
    state.model = entry.modelId;
    emit({
      kind: "system",
      payload: definedFields({ type: entry.type, model: state.model, provider: entry.provider })
    });
  } else if (entry.type === "thinking_level_change") {
    emit({ kind: "system", payload: definedFields({ type: entry.type, thinkingLevel: entry.thinkingLevel }) });
  } else if (entry.type === "session_info") {
    skipRecord(parsed.skipped, record, entry.type);
  } else if (entry.type === "custom" && entry.customType === "subagent-usage" && usageOf(entry)) {
    const lane = `subagent:${entry.id}`;
    parsed.agents.push({ id: lane, parentId: AUGGIE_ID, unavailable: true });
    emit(
      { kind: "request", payload: definedFields({ granularity: "session" as const, usage: usageOf(entry) }) },
      lineId(record),
      lane
    );
  } else if (entry.type === "custom" || entry.type === "label") {
    skipRecord(parsed.skipped, record, entry.type);
  } else {
    emit({ kind: "unknown", payload: { type: entry.type } });
  }
}

export function translateAuggie(records: readonly SourcedRecord[], header: AuggieHeader): ParsedTranscript {
  const parsed: ParsedTranscript = {
    session: definedFields({ id: header.id, cwd: header.cwd, startedAt: timeOf(header.timestamp) }),
    agents: [{ id: AUGGIE_ID }],
    events: [],
    skipped: []
  };
  const parsedRecords = records.map((record) => ({ record, entry: entryOf(record.value) }));
  const entries = parsedRecords.flatMap(({ record, entry }) => {
    return isSkippedAuggieEntry(entry) ? [] : [{ record, entry }];
  });
  const title = entries.findLast(({ entry }) => entry.type === "session_info")?.entry.name?.trim();
  if (title) {
    parsed.session.title = title;
  }
  const byId = new Map(entries.map((item) => [item.entry.id, item]));
  const parents = new Map(entries.map(({ entry }) => [entry.id, entry.parentId]));
  const branch = ancestorIds(parents, entries.at(-1)?.entry.id);
  let ts = timeOf(header.timestamp) ?? 1;
  const state: { model: string | undefined } = { model: undefined };
  const eventByEntry = new Map<string, string>();
  for (const { record, entry } of parsedRecords) {
    if (isSkippedAuggieEntry(entry)) {
      skipRecord(parsed.skipped, record, entry?.type ?? "invalid-entry");
      continue;
    }
    ts = timeOf(entry.timestamp) ?? timeOf(entry.message?.timestamp) ?? ts;
    parsed.session.endedAt = Math.max(parsed.session.endedAt ?? ts, ts);
    let part = 0;
    const emit = (body: TranscriptEventBody, requestId?: string, agentId = AUGGIE_ID): TranscriptEvent => {
      const event = baseEvent(
        record,
        body.kind,
        branch.has(entry.id) ? body.payload : { ...body.payload, inactiveBranch: true },
        definedFields({
          id: lineId(record, part++),
          ts,
          agentId,
          requestId,
          parentId: entry.parentId ? eventByEntry.get(entry.parentId) : undefined
        })
      );
      parsed.events.push(event);
      eventByEntry.set(entry.id, event.id);
      return event;
    };
    const message = entry.message;
    if (entry.type === "message" && message !== undefined) {
      emitAuggieMessage(entry, message, record, state.model, emit, parsed.skipped);
    } else {
      emitAuggieOtherEntry(entry, record, state, parsed, byId, parents, emit);
    }
    if (!eventByEntry.has(entry.id) && entry.parentId) {
      const parent = eventByEntry.get(entry.parentId);
      if (parent !== undefined) {
        eventByEntry.set(entry.id, parent);
      }
    }
  }
  assignSeq(parsed.events);
  markOrphanToolResults(parsed.events);
  return parsed;
}
