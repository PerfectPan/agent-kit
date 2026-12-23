import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  baseEvent,
  inheritTimes,
  skipRecord,
  type ParsedTranscript,
  type TranscriptEvent,
  type TranscriptEventBody,
  type Capability,
  timeOf
} from "@rivus/agent-kit-sessions/spi";
import { clineBlockOf, clineMessageOf, clineUsage, type ClineBlock } from "../records.js";
import type { ClineFile } from "../records/read.js";

export const CLINE_CAPABILITIES: readonly Capability[] = [
  "requests",
  "usage",
  "reasoning",
  "compaction",
  "subagents",
  "systemPrompt"
];

function blockEvent(block: ClineBlock, role: "user" | "assistant"): TranscriptEventBody {
  switch (block.type) {
    case "text":
      if (block.text !== undefined) {
        return { kind: role, payload: { text: block.text } };
      }
      break;
    case "image":
      return {
        kind: role,
        payload: definedFields({
          image: true,
          mediaType: block.mediaType
        })
      };
    case "thinking":
      if (block.thinking !== undefined) {
        return { kind: "reasoning", payload: { text: block.thinking } };
      }
      break;
    case "redacted_thinking":
      return { kind: "reasoning", payload: { redacted: true } };
    case "tool_use":
      if (block.id && block.name) {
        return { kind: "tool_call", payload: definedFields({ callId: block.id, name: block.name, args: block.input }) };
      }
      break;
    case "tool_result":
      if (block.tool_use_id) {
        return {
          kind: "tool_result",
          payload: definedFields({ callId: block.tool_use_id, output: block.content, isError: block.is_error })
        };
      }
      break;
    case "file":
      return { kind: "system", payload: { type: "file_attachment", content: block.content } };
  }
  return { kind: "unknown", payload: { type: block.type } };
}

type ClineMessage = NonNullable<ReturnType<typeof clineMessageOf>>;

function emitClineRequest(
  record: ClineFile["record"],
  message: ClineMessage,
  base: string,
  laneId: string,
  ts: number,
  skipBilling: boolean,
  events: TranscriptEvent[]
): string | undefined {
  const usage = skipBilling ? undefined : clineUsage(message);
  const cost =
    !skipBilling && message.role === "assistant" && !message.metadata?.displayOnly ? message.metrics?.cost : undefined;
  if (usage === undefined && cost === undefined) {
    return undefined;
  }
  const requestId = `${base}:request`;
  events.push(
    baseEvent(
      record,
      "request",
      definedFields({
        usage,
        model: message.modelInfo?.id,
        granularity: "turn" as const,
        costUsd: cost,
        costSource: cost === undefined ? undefined : "agent"
      }),
      { id: requestId, requestId, agentId: laneId, ts }
    )
  );
  return requestId;
}

function emitClineToolActivities(message: ClineMessage, push: (event: TranscriptEventBody) => void): void {
  if (message.role !== "assistant") {
    return;
  }
  for (const tool of message.metadata?.modelToolActivities ?? []) {
    push({
      kind: "tool_call",
      payload: definedFields({ callId: tool.toolCallId, name: tool.toolName, args: tool.input })
    });
    if (tool.output !== undefined || tool.isError !== undefined) {
      push({
        kind: "tool_result",
        payload: definedFields({ callId: tool.toolCallId, output: tool.output, isError: tool.isError })
      });
    }
  }
}

function isDisplaySystemMessage(metadata: ClineMessage["metadata"]): boolean {
  return (
    metadata?.displayRole === "system" || metadata?.kind === "compaction_summary" || metadata?.kind === "compaction"
  );
}

function emitClineMessageBlocks(
  record: ClineFile["record"],
  message: ClineMessage,
  messageKey: string | number,
  parsed: ParsedTranscript,
  push: (event: TranscriptEventBody) => void
): void {
  const metadata = message.metadata;
  const blocks = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
  for (const raw of blocks) {
    const block = clineBlockOf(raw);
    if (block === undefined) {
      skipRecord(parsed.skipped, record, `Invalid content in message ${messageKey}`);
      continue;
    }
    const event = blockEvent(block, message.role);
    if (event.kind === "user" || event.kind === "assistant") {
      if (isDisplaySystemMessage(metadata)) {
        push({ kind: "system", payload: { type: metadata?.kind ?? "display", text: block.text } });
        continue;
      }
      if (metadata?.displayOnly) {
        event.payload.meta = true;
      }
    }
    push(event);
  }
}

function translateClineMessage(
  fileRecord: ClineFile["record"],
  index: number,
  message: ClineMessage | undefined,
  laneId: string,
  ts: number,
  parsed: ParsedTranscript,
  seen: Set<string>,
  inherited: ReadonlySet<string>,
  imported: boolean,
  events: TranscriptEvent[]
): void {
  // Why: like other whole-JSON adapters, line identifies the logical array record. The byte range and
  // original still name the whole snapshot, so readOriginal works and separate user prompts stay separate.
  const record = { ...fileRecord, line: index + 1 };
  if (message === undefined) {
    skipRecord(parsed.skipped, record, `Invalid message at index ${index}`);
    return;
  }
  const id = message.id;
  if (id && seen.has(id)) {
    skipRecord(parsed.skipped, record, `Repeated message ${id}`);
    return;
  }
  if (id) {
    seen.add(id);
  }
  let part = 0;
  const base = `${laneId}:${id || index}`;
  const skipBilling = imported || (id !== undefined && inherited.has(id));
  const requestId = emitClineRequest(record, message, base, laneId, ts, skipBilling, events);
  const push = (event: TranscriptEventBody): void => {
    events.push(
      baseEvent(
        record,
        event.kind,
        event.payload,
        definedFields({
          id: `${base}:${part++}`,
          agentId: laneId,
          ts,
          requestId
        })
      )
    );
  };
  const metadata = message.metadata;
  if (metadata?.kind === "compaction") {
    push({
      kind: "compaction",
      payload: definedFields({
        trigger: metadata.reason === "manual_compaction" ? ("manual" as const) : undefined,
        reason: metadata.reason
      })
    });
  }
  emitClineToolActivities(message, push);
  emitClineMessageBlocks(record, message, id ?? index, parsed, push);
  if (part === 0 && requestId === undefined) {
    skipRecord(parsed.skipped, record, `Empty message ${id ?? index}`);
  }
}

export function translateClineFile(
  file: ClineFile,
  laneId: string,
  parsed: ParsedTranscript,
  seen: Set<string>,
  inherited: ReadonlySet<string>,
  imported: boolean
): TranscriptEvent[] {
  const { snapshot, record: fileRecord } = file;
  const events: TranscriptEvent[] = [];
  const messages = snapshot.messages.map(clineMessageOf);
  const times = inheritTimes(messages.map((message) => message?.ts));
  const start = times[0] ?? timeOf(snapshot.updated_at) ?? 1;
  if (snapshot.system_prompt) {
    events.push(
      baseEvent(
        fileRecord,
        "system",
        { type: "prompt_snapshot", systemPrompt: snapshot.system_prompt },
        {
          id: `${laneId}:system-prompt`,
          agentId: laneId,
          ts: start
        }
      )
    );
  }
  for (const [index, message] of messages.entries()) {
    translateClineMessage(fileRecord, index, message, laneId, times[index]!, parsed, seen, inherited, imported, events);
  }
  if (snapshot.messages.length === 0 && events.length === 0) {
    skipRecord(parsed.skipped, fileRecord, "Empty snapshot");
  }
  return events;
}
