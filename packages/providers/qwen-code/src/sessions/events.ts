import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  baseEvent,
  finalizeTranscriptEvents,
  lineId,
  skipRecord,
  timeOf,
  type Capability,
  type Lane,
  type ParsedTranscript,
  type SourcedRecord,
  type TranscriptEvent,
  type TranscriptEventBody,
  type UnknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";
import { selectQwenJournal } from "./journal.js";
import { QWEN_CODE_ID } from "../facts.js";
import { qwenAssistantUsage, qwenResponseUsage, qwenUserText } from "../records.js";

export const QWEN_CAPABILITIES: readonly Capability[] = [
  "requests",
  "usage",
  "durations",
  "reasoning",
  "compaction",
  "compactionTokens",
  "hooks",
  "subagents"
];

export function translateQwenRecords(
  records: readonly SourcedRecord[],
  fallbackId: string,
  laneId: string = QWEN_CODE_ID,
  accountedLanes: ReadonlySet<string> = new Set()
): Result<ParsedTranscript, UnknownFormatGeneration> {
  const events: TranscriptEvent[] = [];
  const journal = selectQwenJournal(records);
  if (!journal.ok) {
    return journal;
  }
  const { records: parsed, skipped } = journal.value;
  // Why: api_response records account for attempts that never become assistant messages. Assistant metadata
  // is a fallback for older recordings without that telemetry, never a second billing source for the same lane.
  const telemetry = new Set(
    parsed
      .filter(
        ({ record }) =>
          record.systemPayload?.uiEvent?.["event.name"] === "qwen-code.api_response" &&
          !Object.hasOwn(record, "forkedFrom")
      )
      .map(({ record }) => record.systemPayload?.uiEvent?.subagent_id ?? record.agentId ?? laneId)
  );
  for (const lane of accountedLanes) {
    telemetry.add(lane);
  }
  const lanes = new Map<string, Lane>([[laneId, { id: laneId }]]);
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let version: string | undefined;
  let title: string | undefined;
  for (const { source, record, fragmentIndex, lastFragment } of parsed) {
    sessionId ??= record.sessionId;
    cwd ??= record.cwd;
    version ??= record.version;
    if (record.subtype === "custom_title") {
      title = record.systemPayload?.customTitle ?? title;
    }
    const ui = record.systemPayload?.uiEvent;
    const agentId = ui?.subagent_id ?? record.agentId ?? laneId;
    if (!lanes.has(agentId)) {
      lanes.set(agentId, definedFields({ id: agentId, parentId: laneId, title: record.agentName }));
    }
    let index = 0;
    const emit = (body: TranscriptEventBody, requestId?: string): void => {
      events.push(
        baseEvent(
          source,
          body.kind,
          body.payload,
          definedFields({
            id: lineId(source, index++),
            ts: timeOf(record.timestamp),
            agentId: agentId === QWEN_CODE_ID ? undefined : agentId,
            requestId
          })
        )
      );
    };
    const inherited = Object.hasOwn(record, "forkedFrom");
    if (ui?.["event.name"] === "qwen-code.api_response" && !inherited && fragmentIndex === 0) {
      emit(
        {
          kind: "request",
          payload: definedFields({
            granularity: "request" as const,
            model: ui.model,
            responseId: ui.response_id,
            usage: qwenResponseUsage(ui),
            durationMs: ui.duration_ms
          })
        },
        ui.execution_id ?? record.uuid
      );
    } else if (ui?.["event.name"] === "hook_lifecycle" && fragmentIndex === 0) {
      if (ui.v !== 1) {
        return err({ _tag: "UnknownFormatGeneration", agent: QWEN_CODE_ID, file: source.file, line: source.line });
      }
      if (ui.phase === "ended") {
        emit({
          kind: "hook",
          payload: definedFields({
            type: "hook_end",
            event: ui.eventName,
            name: ui.name,
            durationMs: ui.durationMs,
            exitCode: ui.exitCode,
            outcome: ui.outcome
          })
        });
      }
    }
    if (
      record.type === "assistant" &&
      !telemetry.has(agentId) &&
      !inherited &&
      lastFragment &&
      record.clientInitiatedSkills !== true
    ) {
      emit(
        {
          kind: "request",
          payload: definedFields({
            granularity: "request" as const,
            model: record.model,
            usage: qwenAssistantUsage(record)
          })
        },
        record.uuid
      );
    }
    if (record.type === "user" || record.type === "assistant" || record.type === "tool_result") {
      const userText =
        record.type === "user"
          ? record.message?.parts
              ?.filter((part) => part.thought !== true)
              .map((part) => part.text ?? "")
              .join("")
          : undefined;
      let continued = fragmentIndex > 0;
      if (userText) {
        emit({
          kind: "user",
          payload: definedFields({
            text: userText,
            continued: continued ? true : undefined,
            injected: qwenUserText(record) === undefined ? true : undefined
          })
        });
        continued = true;
      }
      for (const part of record.message?.parts ?? []) {
        if (part.text !== undefined) {
          if (part.thought === true) {
            emit({ kind: "reasoning", payload: { text: part.text } });
          } else if (record.type === "assistant") {
            emit({ kind: "assistant", payload: { text: part.text } });
          }
        }
        if (part.inlineData?.mimeType?.startsWith("image/") === true && record.type !== "tool_result") {
          emit({
            kind: record.type === "assistant" ? "assistant" : "user",
            payload: definedFields({
              image: true,
              mediaType: part.inlineData.mimeType,
              continued: record.type === "user" && continued ? true : undefined
            })
          });
          continued = true;
        }
        const call = part.functionCall;
        if (call?.id !== undefined && call.name !== undefined) {
          emit({ kind: "tool_call", payload: definedFields({ callId: call.id, name: call.name, args: call.args }) });
        }
        const response = part.functionResponse;
        const callId = response?.id ?? record.toolCallResult?.callId;
        if (response !== undefined && callId !== undefined) {
          emit({
            kind: "tool_result",
            payload: definedFields({
              callId,
              output: response.response,
              isError: record.toolCallResult?.status === "error" ? true : undefined
            })
          });
        }
      }
    }
    const compression = record.subtype === "chat_compression" ? record.systemPayload?.info : undefined;
    if (compression?.compressionStatus === 1) {
      emit({
        kind: "compaction",
        payload: definedFields({
          trigger: compression.triggerReason === "manual" ? ("manual" as const) : ("auto" as const),
          preTokens: compression.originalTokenCount,
          postTokens: compression.newTokenCount
        })
      });
    }
    if (index === 0) {
      skipRecord(skipped, source, record.subtype ?? record.type);
    }
  }
  finalizeTranscriptEvents(events);
  return ok(
    definedFields({
      session: definedFields({ id: sessionId ?? fallbackId, cwd, title, startedAt: events[0]?.ts }),
      agentVersion: version,
      agents: [...lanes.values()],
      events,
      skipped
    })
  );
}

export function qwenCapabilities(events: readonly TranscriptEvent[], lanes: readonly Lane[]): Capability[] {
  const seen = new Set<Capability>();
  for (const event of events) {
    if (event.kind === "request") {
      seen.add("requests");
      if (event.payload.usage !== undefined) {
        seen.add("usage");
      }
      if (event.payload.durationMs !== undefined) {
        seen.add("durations");
      }
    }
    if (event.kind === "reasoning") {
      seen.add("reasoning");
    }
    if (event.kind === "hook") {
      seen.add("hooks");
    }
    if (event.kind === "compaction") {
      seen.add("compaction");
      if (event.payload.preTokens !== undefined || event.payload.postTokens !== undefined) {
        seen.add("compactionTokens");
      }
    }
  }
  if (lanes.length > 1) {
    seen.add("subagents");
  }
  return QWEN_CAPABILITIES.filter((capability) => seen.has(capability));
}
