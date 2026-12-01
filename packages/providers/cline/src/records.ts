import { definedFields } from "@rivus/agent-kit-catalog/spi";
import { compactUsage, lenient, type Usage } from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";

const text = lenient(z.string());
const tokenCount = lenient(z.int().check(z.nonnegative()));
const flag = lenient(z.boolean());
const Metrics = z.object({
  inputTokens: tokenCount,
  outputTokens: tokenCount,
  cacheReadTokens: tokenCount,
  cacheWriteTokens: tokenCount,
  cost: lenient(z.number().check(z.nonnegative()))
});
const Block = z.object({
  type: z.string(),
  text,
  thinking: text,
  id: text,
  name: text,
  tool_use_id: text,
  input: z.optional(z.unknown()),
  content: z.optional(z.unknown()),
  is_error: flag,
  mediaType: text
});
const Message = z.object({
  id: text,
  role: z.enum(["user", "assistant"]),
  content: z.union([z.string(), z.array(z.unknown())]),
  ts: lenient(z.number().check(z.positive())),
  modelInfo: lenient(z.object({ id: text, provider: text })),
  metrics: lenient(Metrics),
  metadata: lenient(
    z.object({
      displayOnly: flag,
      displayRole: text,
      kind: text,
      reason: text,
      modelToolActivities: lenient(
        z.array(
          z.object({
            toolCallId: z.string(),
            toolName: z.string(),
            execution: z.enum(["client", "provider"]),
            input: z.optional(z.unknown()),
            output: z.optional(z.unknown()),
            isError: flag
          })
        )
      )
    })
  )
});
const Snapshot = z.object({
  version: z.number(),
  sessionId: z.string().check(z.minLength(1)),
  agent: z.enum(["lead", "subagent", "teammate"]),
  messages: z.array(z.unknown()),
  updated_at: text,
  system_prompt: text,
  origin: z.optional(
    z.object({ source: text, mode: z.optional(z.string()), parentThreadId: text, subagent: text, version: text })
  )
});
const Manifest = z.object({
  version: z.literal(1),
  session_id: z.string(),
  source: text,
  prompt: text,
  cwd: text,
  workspace_root: text,
  started_at: text,
  ended_at: text,
  metadata: z.optional(
    z.object({
      title: text,
      importedFrom: z.optional(z.unknown()),
      sessionHistoryOrigin: lenient(z.object({ mode: text })),
      fork: z.optional(z.object({ forkedFromSessionId: z.string() }))
    })
  )
});

export interface ClineBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  tool_use_id?: string;
  input?: unknown;
  content?: unknown;
  is_error?: boolean;
  mediaType?: string;
}

export interface ClineMessage {
  id?: string;
  role: "user" | "assistant";
  content: string | unknown[];
  ts?: number;
  modelInfo?: { id?: string; provider?: string };
  metrics?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    cost?: number;
  };
  metadata?: {
    displayOnly?: boolean;
    displayRole?: string;
    kind?: string;
    reason?: string;
    modelToolActivities?: {
      toolCallId: string;
      toolName: string;
      input?: unknown;
      output?: unknown;
      isError?: boolean;
    }[];
  };
}

export interface ClineSnapshot {
  version: number;
  sessionId: string;
  agent: "lead" | "subagent" | "teammate";
  messages: unknown[];
  updated_at?: string;
  system_prompt?: string;
  origin?: { source?: string; mode?: string; parentThreadId?: string; subagent?: string; version?: string };
}

export interface ClineManifest {
  version: 1;
  session_id: string;
  source?: string;
  prompt?: string;
  cwd?: string;
  workspace_root?: string;
  started_at?: string;
  ended_at?: string;
  metadata?: {
    title?: string;
    importedFrom?: unknown;
    sessionHistoryOrigin?: { mode?: string };
    fork?: { forkedFromSessionId: string };
  };
}

export function clineSnapshotOf(value: unknown): ClineSnapshot | undefined {
  return z.safeParse(Snapshot, value).data;
}

export function clineManifestOf(value: unknown): ClineManifest | undefined {
  return z.safeParse(Manifest, value).data;
}

export function clineMessageOf(value: unknown): ClineMessage | undefined {
  return z.safeParse(Message, value).data;
}

export function clineBlockOf(value: unknown): ClineBlock | undefined {
  return z.safeParse(Block, value).data;
}

export function clineText(message: ClineMessage): string | undefined {
  if (typeof message.content === "string") {
    return message.content || undefined;
  }
  return (
    message.content
      .map(clineBlockOf)
      .filter((block) => block?.type === "text")
      .map((block) => block?.text ?? "")
      .join("\n") || undefined
  );
}

export function clineUsage(message: ClineMessage): Usage | undefined {
  if (message.role !== "assistant" || message.metadata?.displayOnly) {
    return undefined;
  }
  const metrics = message.metrics;
  // Why: native input includes cache. The runtime subtracts reasoning from output, then the storage codec
  // discards reasoningTokens. Neither inclusive output nor total tokens can be reconstructed from this format.
  return compactUsage(
    definedFields({
      inputTokens: metrics?.inputTokens,
      cacheReadTokens: metrics?.cacheReadTokens,
      cacheWriteTokens: metrics?.cacheWriteTokens
    })
  );
}
