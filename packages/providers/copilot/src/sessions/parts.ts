import { definedFields } from "@rivus/agent-kit-catalog/spi";
import { shadowBefore, type TranscriptEvent, type TranscriptEventBody } from "@rivus/agent-kit-sessions/spi";

import {
  copilotAbortReasonOf,
  copilotAssistantMessageOf,
  copilotCompactionOf,
  copilotHookEndOf,
  copilotHookStartOf,
  copilotMessageOf,
  copilotRecordOf,
  copilotSubagentFailureOf,
  copilotToolEndOf,
  copilotToolStartOf,
  copilotUsageOf,
  copilotUserMessageOf,
  type CopilotRequestUsage
} from "../records.js";

export type CopilotEmit = (body: TranscriptEventBody, requestId?: string) => TranscriptEvent | undefined;
export type CopilotEnvelope = NonNullable<ReturnType<typeof copilotRecordOf>>;

export interface PendingCopilotHook {
  readonly ts: number;
  readonly toolName?: string;
}

function requestBodyOf(req: CopilotRequestUsage): TranscriptEventBody {
  return {
    kind: "request",
    payload: definedFields({
      granularity: "request" as const,
      model: req.model,
      provider: req.provider,
      requestId: req.requestId,
      responseId: req.responseId,
      usage: req.usage,
      durationMs: req.durationMs,
      finishReason: req.finishReason,
      modelCalls: req.modelCalls
    })
  };
}

export function emitCopilotCompaction(
  envelope: CopilotEnvelope,
  events: TranscriptEvent[],
  emit: CopilotEmit
): boolean {
  const comp = copilotCompactionOf(envelope);
  if (comp === undefined) {
    return false;
  }
  let emitted = false;
  if (comp.success !== false) {
    const compaction = emit({
      kind: "compaction",
      payload: definedFields({
        trigger: comp.trigger === "manual" ? ("manual" as const) : ("auto" as const),
        preTokens: comp.preTokens,
        postTokens: comp.postTokens,
        summary: comp.summary
      })
    });
    if (compaction !== undefined) {
      shadowBefore(events, compaction);
    }
    emitted = true;
  }
  if (comp.tokens !== undefined && (comp.tokens.usage !== undefined || comp.tokens.model !== undefined)) {
    emit(
      requestBodyOf({
        ...comp.tokens,
        requestId: comp.tokens.requestId ?? comp.attemptId,
        responseId: comp.tokens.responseId ?? comp.responseId
      }),
      comp.tokens.requestId ?? comp.attemptId
    );
    emitted = true;
  }
  return emitted;
}

function emitCopilotUserMessage(envelope: CopilotEnvelope, emit: CopilotEmit): boolean {
  const msg = copilotUserMessageOf(envelope);
  if (msg === undefined) {
    return false;
  }
  const text = msg.content !== undefined && msg.content !== "" ? msg.content : undefined;
  if (text === undefined && !msg.hasAttachments && !msg.hasSubmittedTask) {
    return false;
  }
  const injected = msg.source !== undefined || msg.isAutopilotContinuation === true;
  emit({ kind: "user", payload: definedFields({ text, injected: injected ? true : undefined }) });
  return true;
}

function emitCopilotAssistantMessage(envelope: CopilotEnvelope, emit: CopilotEmit): boolean {
  const msg = copilotAssistantMessageOf(envelope);
  if (msg === undefined) {
    return false;
  }
  let emitted = false;
  if (msg.reasoningText !== undefined && msg.reasoningText !== "") {
    emit({ kind: "reasoning", payload: { text: msg.reasoningText } }, msg.requestId);
    emitted = true;
  } else if (msg.reasoningOpaque === true) {
    emit({ kind: "reasoning", payload: { redacted: true } }, msg.requestId);
    emitted = true;
  }
  if (msg.content !== undefined && msg.content !== "") {
    emit({ kind: "assistant", payload: { text: msg.content } }, msg.requestId);
    emitted = true;
  }
  return emitted;
}

function emitCopilotToolStart(
  envelope: CopilotEnvelope,
  retain: boolean,
  toolCallEvents: Map<string, string>,
  emit: CopilotEmit
): boolean {
  const start = copilotToolStartOf(envelope);
  if (start?.callId === undefined || start.name === undefined) {
    return false;
  }
  const event = emit({
    kind: "tool_call",
    payload: definedFields({
      callId: start.callId,
      name: start.name,
      title: start.title !== undefined && start.title !== start.name ? start.title : undefined,
      args: start.args
    })
  });
  if (retain && event !== undefined) {
    toolCallEvents.set(start.callId, event.id);
  }
  return true;
}

function emitCopilotToolComplete(envelope: CopilotEnvelope, emit: CopilotEmit): boolean {
  const end = copilotToolEndOf(envelope);
  if (end?.callId === undefined) {
    return false;
  }
  const isError =
    end.success === false || end.error !== undefined || (end.exitCode !== undefined && end.exitCode !== 0);
  emit({
    kind: "tool_result",
    payload: definedFields({
      callId: end.callId,
      output: end.output,
      isError: isError ? true : undefined,
      exitCode: end.exitCode
    })
  });
  return true;
}

export function emitCopilotMessageOrTool(
  envelope: CopilotEnvelope,
  retain: boolean,
  toolCallEvents: Map<string, string>,
  emit: CopilotEmit
): boolean {
  switch (envelope.type) {
    case "user.message":
      return emitCopilotUserMessage(envelope, emit);
    case "assistant.message":
      return emitCopilotAssistantMessage(envelope, emit);
    case "tool.execution_start":
      return emitCopilotToolStart(envelope, retain, toolCallEvents, emit);
    case "tool.execution_complete":
      return emitCopilotToolComplete(envelope, emit);
    default:
      return false;
  }
}

export function emitCopilotHookOrSystem(
  envelope: CopilotEnvelope,
  ts: number,
  pendingHooks: Map<string, PendingCopilotHook>,
  emit: CopilotEmit
): boolean {
  switch (envelope.type) {
    case "session.usage_record": {
      const req = copilotUsageOf(envelope);
      if (req !== undefined && (req.usage !== undefined || req.model !== undefined)) {
        emit(requestBodyOf(req), req.requestId);
        return true;
      }
      return false;
    }
    case "hook.start": {
      const start = copilotHookStartOf(envelope);
      if (start?.invocationId !== undefined) {
        pendingHooks.set(start.invocationId, definedFields({ ts, toolName: start.toolName }));
      }
      return false;
    }
    case "hook.end": {
      const end = copilotHookEndOf(envelope);
      if (end === undefined) {
        return false;
      }
      const start = end.invocationId === undefined ? undefined : pendingHooks.get(end.invocationId);
      if (end.invocationId !== undefined) {
        pendingHooks.delete(end.invocationId);
      }
      const durationMs = start !== undefined && start.ts > 0 && ts >= start.ts ? ts - start.ts : undefined;
      emit({
        kind: "hook",
        payload: definedFields({
          type: "hook_end",
          event: end.type,
          name: start?.toolName,
          error: end.error,
          durationMs
        })
      });
      return true;
    }
    case "subagent.failed": {
      const failure = copilotSubagentFailureOf(envelope);
      if (failure?.error !== undefined && failure.error !== "") {
        emit({ kind: "system", payload: { type: "subagent_error", text: failure.error } });
        return true;
      }
      return false;
    }
    case "abort": {
      const reason = copilotAbortReasonOf(envelope);
      emit({ kind: "system", payload: definedFields({ type: "abort", text: reason }) });
      return true;
    }
    case "session.error":
    case "session.warning": {
      const text = copilotMessageOf(envelope);
      emit({
        kind: "system",
        payload: definedFields({
          type: envelope.type === "session.error" ? "error" : "warning",
          text
        })
      });
      return true;
    }
    default:
      return false;
  }
}
