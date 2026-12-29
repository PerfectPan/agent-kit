import * as z from "zod/mini";
import { compactUsage, lenient, logTimestamp, type Usage } from "@rivus/agent-kit-sessions/spi";

const optStr = lenient(z.string());
const optBool = lenient(z.boolean());
const count = lenient(z.number().check(z.nonnegative()));
const Tokens = z.looseObject({
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  totalTokens: count,
  cost: lenient(z.looseObject({ total: count }))
});
const Part = z.looseObject({
  type: z.string(),
  text: optStr,
  thinking: optStr,
  id: optStr,
  name: optStr,
  arguments: z.optional(z.unknown()),
  mimeType: optStr
});
const Content = z.union([z.string(), z.array(z.catch(Part, { type: "unknown" }))]);
const Message = z.looseObject({
  role: z.string(),
  content: lenient(Content),
  timestamp: logTimestamp,
  model: optStr,
  provider: optStr,
  requestId: optStr,
  usage: lenient(Tokens),
  stopReason: optStr,
  isError: optBool,
  toolCallId: optStr,
  toolName: optStr,
  command: optStr,
  output: optStr,
  exitCode: lenient(z.number()),
  cancelled: optBool
});
const Header = z.looseObject({
  type: z.literal("session"),
  version: z.number(),
  id: z.string(),
  timestamp: logTimestamp,
  cwd: z.string(),
  parentSession: optStr
});
const Entry = z.looseObject({
  type: z.string(),
  id: z.string(),
  parentId: lenient(z.nullable(z.string())),
  timestamp: logTimestamp,
  message: lenient(Message),
  name: optStr,
  modelId: optStr,
  provider: optStr,
  thinkingLevel: optStr,
  summary: optStr,
  firstKeptEntryId: optStr,
  protectedHeadEntryId: optStr,
  tokensBefore: count,
  customType: optStr,
  content: lenient(Content),
  data: lenient(z.looseObject({ input: count, output: count, total: count }))
});

export interface AuggieHeader {
  type: "session";
  version: number;
  id: string;
  timestamp?: string | number;
  cwd: string;
  parentSession?: string;
}
interface AuggieUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
  cost?: { total?: number };
}
interface AuggiePart {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  mimeType?: string;
}
interface AuggieMessage {
  role: string;
  content?: string | AuggiePart[];
  timestamp?: string | number;
  model?: string;
  provider?: string;
  requestId?: string;
  usage?: AuggieUsage;
  stopReason?: string;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  command?: string;
  output?: string;
  exitCode?: number;
  cancelled?: boolean;
}
interface AuggieEntry {
  type: string;
  id: string;
  parentId?: string | null;
  timestamp?: string | number;
  message?: AuggieMessage;
  name?: string;
  modelId?: string;
  provider?: string;
  thinkingLevel?: string;
  summary?: string;
  firstKeptEntryId?: string;
  protectedHeadEntryId?: string;
  tokensBefore?: number;
  customType?: string;
  content?: string | AuggiePart[];
  data?: { input?: number; output?: number; total?: number };
}

export function headerOf(value: unknown): AuggieHeader | undefined {
  return z.safeParse(Header, value).data;
}
export function entryOf(value: unknown): AuggieEntry | undefined {
  return z.safeParse(Entry, value).data;
}
export function contentParts(content: string | AuggiePart[] | undefined): AuggiePart[] {
  return typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
}
export function contentText(content: string | AuggiePart[] | undefined): string {
  return contentParts(content)
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("\n");
}
export function usageOf(entry: AuggieEntry): Usage | undefined {
  if (entry.type === "custom" && entry.customType === "subagent-usage") {
    const data = entry.data;
    if (
      data?.input === undefined ||
      data.output === undefined ||
      data.total === undefined ||
      data.total < data.input + data.output
    ) {
      return undefined;
    }
    // Why: upstream's lifetime total includes writes but omits cache reads; the missing reads remain unknown.
    return {
      inputTokens: data.total - data.output,
      outputTokens: data.output,
      cacheWriteTokens: data.total - data.input - data.output
    };
  }
  if (entry.type !== "message" || entry.message?.role !== "assistant") {
    return undefined;
  }
  const raw = entry.message.usage;
  if (raw === undefined) {
    return undefined;
  }
  return compactUsage({
    inputTokens: raw.input === undefined ? undefined : raw.input + (raw.cacheRead ?? 0) + (raw.cacheWrite ?? 0),
    outputTokens: raw.output,
    cacheReadTokens: raw.cacheRead,
    cacheWriteTokens: raw.cacheWrite,
    totalTokens: raw.totalTokens
  });
}
