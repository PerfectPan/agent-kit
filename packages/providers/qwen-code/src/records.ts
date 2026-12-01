import { definedFields } from "@rivus/agent-kit-catalog/spi";
import { compactUsage, lenient, type Usage } from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";

const text = lenient(z.string());
const count = lenient(z.number().check(z.nonnegative()));
const flag = lenient(z.boolean());
const Tokens = z.object({
  promptTokenCount: count,
  candidatesTokenCount: count,
  cachedContentTokenCount: count,
  thoughtsTokenCount: count,
  totalTokenCount: count
});
const Part = z.object({
  text,
  thought: flag,
  inlineData: lenient(z.object({ mimeType: text })),
  functionCall: lenient(z.object({ id: text, name: text, args: z.optional(z.unknown()) })),
  functionResponse: lenient(z.object({ id: text, name: text, response: z.optional(z.unknown()) }))
});
const UiEvent = z.object({
  "event.name": z.string(),
  v: count,
  phase: text,
  executionId: text,
  execution_id: text,
  response_id: text,
  model: text,
  auth_type: text,
  subagent_id: text,
  input_token_count: count,
  output_token_count: count,
  cached_content_token_count: count,
  thoughts_token_count: count,
  total_token_count: count,
  duration_ms: count,
  durationMs: count,
  eventName: text,
  name: text,
  exitCode: lenient(z.number()),
  outcome: text,
  compression_input_token_count: count,
  compression_output_token_count: count
});
const RecordSchema = z.object({
  uuid: z.string().check(z.minLength(1)),
  sessionId: z.string().check(z.minLength(1)),
  type: z.enum(["user", "assistant", "tool_result", "system"]),
  timestamp: text,
  cwd: text,
  version: text,
  gitBranch: text,
  parentUuid: z.nullable(z.string()),
  subtype: text,
  provenance: text,
  agentId: text,
  agentName: text,
  forkedFrom: z.optional(z.unknown()),
  model: text,
  clientInitiatedSkills: flag,
  usageMetadata: lenient(Tokens),
  message: lenient(z.object({ parts: lenient(z.array(Part)) })),
  toolCallResult: lenient(z.object({ callId: text, status: text })),
  systemPayload: lenient(
    z.object({
      customTitle: text,
      parentSessionId: text,
      uiEvent: lenient(UiEvent),
      info: lenient(
        z.object({
          compressionStatus: count,
          originalTokenCount: count,
          newTokenCount: count,
          triggerReason: text
        })
      )
    })
  )
});

interface QwenPart {
  text?: string;
  thought?: boolean;
  inlineData?: { mimeType?: string };
  functionCall?: { id?: string; name?: string; args?: unknown };
  functionResponse?: { id?: string; name?: string; response?: unknown };
}

export interface QwenUiEvent {
  "event.name": string;
  v?: number;
  phase?: string;
  executionId?: string;
  execution_id?: string;
  response_id?: string;
  model?: string;
  auth_type?: string;
  subagent_id?: string;
  input_token_count?: number;
  output_token_count?: number;
  cached_content_token_count?: number;
  thoughts_token_count?: number;
  total_token_count?: number;
  duration_ms?: number;
  durationMs?: number;
  eventName?: string;
  name?: string;
  exitCode?: number;
  outcome?: string;
  compression_input_token_count?: number;
  compression_output_token_count?: number;
}

export interface QwenRecord {
  uuid: string;
  sessionId: string;
  type: string;
  timestamp?: string;
  cwd?: string;
  version?: string;
  gitBranch?: string;
  parentUuid?: string | null;
  subtype?: string;
  provenance?: string;
  agentId?: string;
  agentName?: string;
  forkedFrom?: unknown;
  model?: string;
  clientInitiatedSkills?: boolean;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    cachedContentTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
  message?: { parts?: QwenPart[] };
  toolCallResult?: { callId?: string; status?: string };
  systemPayload?: {
    customTitle?: string;
    parentSessionId?: string;
    uiEvent?: QwenUiEvent;
    info?: { compressionStatus?: number; originalTokenCount?: number; newTokenCount?: number; triggerReason?: string };
  };
}

export function qwenRecordOf(value: unknown): QwenRecord | undefined {
  return z.safeParse(RecordSchema, value).data;
}

/** Output follows Qwen's provider-specific convention, with reasoning counted once. */
export function qwenBillingUsage(counts: Usage, authType: string | undefined): Usage {
  const includesThoughts =
    authType !== undefined && ["openai", "openai-responses", "qwen-oauth", "qwen-subscription"].includes(authType);
  let output = counts.outputTokens;
  if (output !== undefined && !includesThoughts) {
    if (
      (authType !== undefined && ["gemini", "vertex-ai", "anthropic"].includes(authType)) ||
      !counts.reasoningTokens
    ) {
      output += counts.reasoningTokens ?? 0;
    } else {
      // Why: old assistant records omit authType. Only a consistent grand total can disambiguate the two formats.
      const derived =
        counts.totalTokens !== undefined && counts.inputTokens !== undefined
          ? counts.totalTokens - counts.inputTokens
          : undefined;
      output =
        derived !== undefined && derived >= output && derived <= output + counts.reasoningTokens ? derived : undefined;
    }
  }
  return definedFields({ ...counts, outputTokens: output });
}

export function qwenAssistantUsage(record: QwenRecord): Usage | undefined {
  const tokens = record.usageMetadata;
  if (tokens === undefined) {
    return undefined;
  }
  return compactUsage(
    qwenBillingUsage(
      definedFields({
        inputTokens: tokens.promptTokenCount,
        outputTokens: tokens.candidatesTokenCount,
        cacheReadTokens: tokens.cachedContentTokenCount,
        reasoningTokens: tokens.thoughtsTokenCount,
        totalTokens: tokens.totalTokenCount
      }),
      undefined
    )
  );
}

export function qwenResponseUsage(event: QwenUiEvent): Usage | undefined {
  return compactUsage(
    qwenBillingUsage(
      definedFields({
        inputTokens: event.input_token_count,
        outputTokens: event.output_token_count,
        cacheReadTokens: event.cached_content_token_count,
        reasoningTokens: event.thoughts_token_count,
        totalTokens: event.total_token_count
      }),
      event.auth_type
    )
  );
}

export function qwenUserText(record: QwenRecord): string | undefined {
  if (
    record.type !== "user" ||
    (record.provenance !== undefined && record.provenance !== "real_user") ||
    record.subtype !== undefined
  ) {
    return undefined;
  }
  const text = record.message?.parts
    ?.filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("");
  return text || undefined;
}
