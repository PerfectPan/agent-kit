import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  compactUsage,
  lenient,
  sqliteSource,
  type SourcePointer,
  type Usage,
  type UsageRecord
} from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";
import { KILO_ID } from "./facts.js";

const Count = z.number().check(z.minimum(0));
const Tokens = z.object({
  input: lenient(Count),
  output: lenient(Count),
  reasoning: lenient(Count),
  total: lenient(Count),
  cache: lenient(z.object({ read: lenient(Count), write: lenient(Count) }))
});
const Time = z.object({ start: lenient(Count), end: lenient(Count), elapsed: lenient(Count) });
const Step = z.object({
  type: z.literal("step-finish"),
  reason: lenient(z.string()),
  tokens: lenient(Tokens),
  cost: lenient(Count),
  time: lenient(Time),
  model: lenient(z.object({ modelID: lenient(z.string()), providerID: lenient(z.string()) }))
});
const Message = z.object({
  role: z.enum(["user", "assistant"]),
  modelID: lenient(z.string()),
  providerID: lenient(z.string()),
  time: lenient(z.object({ created: lenient(Count), completed: lenient(Count) }))
});
interface KiloMessage {
  role: "user" | "assistant";
  modelID?: string | undefined;
  providerID?: string | undefined;
  time?: { created?: number | undefined; completed?: number | undefined } | undefined;
}
interface KiloStep {
  type: "step-finish";
  reason?: string | undefined;
  tokens?:
    | {
        input?: number | undefined;
        output?: number | undefined;
        reasoning?: number | undefined;
        total?: number | undefined;
        cache?: { read?: number | undefined; write?: number | undefined } | undefined;
      }
    | undefined;
  cost?: number | undefined;
  time?: { start?: number | undefined; end?: number | undefined; elapsed?: number | undefined } | undefined;
  model?: { modelID?: string | undefined; providerID?: string | undefined } | undefined;
}

export function kiloJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
export function kiloMessage(value: unknown): KiloMessage | undefined {
  return z.safeParse(Message, value).data;
}
function kiloStep(value: unknown): KiloStep | undefined {
  return z.safeParse(Step, value).data;
}

/** Why: getUsage stores cache and reasoning separately; absence never implies zero for an inclusive total. */
function kiloTokens(step: KiloStep): Usage | undefined {
  const t = step.tokens;
  return compactUsage({
    inputTokens: t?.input === undefined ? undefined : t.input + (t.cache?.read ?? 0) + (t.cache?.write ?? 0),
    outputTokens: t?.output === undefined ? undefined : t.output + (t.reasoning ?? 0),
    totalTokens: t?.total,
    reasoningTokens: t?.reasoning,
    cacheReadTokens: t?.cache?.read,
    cacheWriteTokens: t?.cache?.write
  });
}

interface KiloStepRow {
  readonly id: string;
  readonly sessionId: string;
  readonly message: KiloMessage;
  readonly step: KiloStep;
  readonly created: number;
  readonly sessionCreated: number;
  readonly source: SourcePointer;
}

/** Why: forks preserve message clocks and step clocks, zero cost, and mint IDs; zero cost alone also means free models. */
export function inheritedStep(row: KiloStepRow): boolean {
  return (
    row.step.cost === 0 && row.message.time?.created !== undefined && row.message.time.created < row.sessionCreated
  );
}

/**
 * How long a step's model request took: its active-generation `elapsed` milliseconds when it records them, else
 * `end − start` of a sound span. Each time comes through `Count`, so it is finite and not negative or absent; a
 * recorded 0 is kept as the duration it reports, and a rate never divides by it.
 */
export function kiloStepDurationMs(step: KiloStep): number | undefined {
  const start = step.time?.start;
  const end = step.time?.end;
  return step.time?.elapsed ?? (start !== undefined && end !== undefined && end >= start ? end - start : undefined);
}

export function kiloStepUsage(row: KiloStepRow): UsageRecord | undefined {
  const usage = kiloTokens(row.step);
  if (row.message.role !== "assistant" || inheritedStep(row) || usage === undefined) {
    return undefined;
  }
  return definedFields({
    agent: KILO_ID,
    sessionId: row.sessionId,
    requestId: row.id,
    granularity: "request" as const,
    timestamp: row.step.time?.end ?? row.created,
    model: row.step.model?.modelID || row.message.modelID || undefined,
    provider: row.step.model?.providerID || row.message.providerID || undefined,
    usage,
    durationMs: kiloStepDurationMs(row.step),
    costUsd: row.step.cost,
    costSource: row.step.cost === undefined ? undefined : ("agent" as const),
    source: row.source
  });
}

const StepRow = z.object({
  row: z.number(),
  id: z.string(),
  session_id: z.string(),
  time_created: z.number(),
  time_updated: z.number(),
  data: z.string(),
  message_data: z.string(),
  session_created: z.number()
});
export interface KiloStoredStep {
  row: number;
  id: string;
  session_id: string;
  time_created: number;
  time_updated: number;
  data: string;
  message_data: string;
  session_created: number;
}
export function kiloStoredStep(value: unknown): KiloStoredStep | undefined {
  return z.safeParse(StepRow, value).data;
}
export function kiloStepRow(row: KiloStoredStep, path: string): KiloStepRow | undefined {
  const step = kiloStep(kiloJson(row.data));
  const message = kiloMessage(kiloJson(row.message_data));
  if (!step || !message) {
    return undefined;
  }
  return {
    id: row.id,
    sessionId: row.session_id,
    message,
    step,
    created: row.time_created,
    sessionCreated: row.session_created,
    source: sqliteSource(path, "part", "data", row.row, row.row)
  };
}
