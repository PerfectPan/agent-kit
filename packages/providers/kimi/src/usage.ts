import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import * as z from "zod/mini";
import {
  compactUsage,
  decodeJsonlUsage,
  fileSources,
  lenient,
  sameFile,
  sourceOf,
  type JsonlUsageLayout,
  type UsageCursor,
  type UsageDecoder,
  type UsageFile,
  type UsageLineDecoder,
  type UsagePlatform,
  type UsageRecord,
  type SourcedRecord,
  type UnknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";
import { KIMI_HOME, KIMI_ID, KIMI_SESSION_WIRE_FILE } from "./facts.js";
import { kimiRoots, KIMI_SESSION_FILES } from "./layout.js";
import { kimiUsageOfRecord, kimiUsageOf } from "./records.js";

// Every finished step of `agents/main/wire.jsonl` ends with a `step.end` loop event that carries the step's usage,
// and every turn's `turn.prompt` names the prompt id the steps belong to. One record per finished model call,
// `request` granularity, keyed by the session, the turn's prompt id and the response id. The `usage.record` lines
// only name the model; the decoder follows them for the model the next step used.

const KimiSavedState = z.looseObject({
  turnPrompts: lenient(z.record(z.string(), z.string())),
  model: lenient(z.optional(z.string()))
});

interface KimiSaved {
  turnPrompts: Record<string, string>;
  model?: string;
}

function restore(saved: unknown): KimiSaved {
  const parsed = z.safeParse(KimiSavedState, saved).data;
  return definedFields({
    turnPrompts: parsed?.turnPrompts ?? {},
    model: parsed?.model
  });
}

const KimiUsageWireLine = z.looseObject({
  type: z.string(),
  event: z.optional(z.unknown()),
  time: lenient(z.number()),
  model: lenient(z.string())
});

const KimiUsageTurnPrompt = z.looseObject({
  promptId: z.string(),
  turnId: lenient(z.union([z.string(), z.number()]))
});

const KimiLoopStepEnd = z.looseObject({
  type: z.literal("step.end"),
  usage: z.optional(z.unknown()),
  turnId: lenient(z.union([z.string(), z.number()])),
  messageId: lenient(z.string())
});

function decodeKimiStepEnd(
  value: { readonly event?: unknown; readonly time?: number | undefined },
  record: SourcedRecord,
  file: UsageFile,
  state: KimiSaved
): UsageRecord | undefined {
  const event = z.safeParse(KimiLoopStepEnd, value.event).data;
  if (event === undefined) {
    return undefined;
  }
  const parsedUsage = kimiUsageOfRecord(event.usage);
  const mapped = parsedUsage === undefined ? undefined : kimiUsageOf(parsedUsage);
  const counts = mapped === undefined ? undefined : compactUsage(mapped);
  if (counts === undefined) {
    return undefined;
  }
  const turnId = event.turnId === undefined ? undefined : String(event.turnId);
  const promptId = turnId === undefined ? undefined : state.turnPrompts[turnId];
  const responseId = event.messageId;
  const time = value.time ?? file.mtimeMs;
  return definedFields({
    agent: KIMI_ID,
    sessionId: file.sessionId,
    granularity: "request" as const,
    requestId: promptId,
    responseId,
    timestamp: time,
    model: state.model,
    usage: counts,
    source: sourceOf(record)
  });
}

/** The line decoder of one wire file: a state the cursor carries, and one record per finished step. */
export function kimiUsageLines(file: UsageFile, saved?: unknown): UsageLineDecoder {
  const state = restore(saved);
  return {
    push(record: SourcedRecord): Result<UsageRecord[], UnknownFormatGeneration> {
      const line = z.safeParse(KimiUsageWireLine, record.value).data;
      if (line === undefined) {
        return ok([]);
      }
      if (line.type === "turn.prompt") {
        const prompt = z.safeParse(KimiUsageTurnPrompt, record.value).data;
        if (prompt === undefined) {
          return err({
            _tag: "UnknownFormatGeneration" as const,
            agent: KIMI_ID,
            file: record.file,
            line: record.line
          });
        }
        state.turnPrompts[String(prompt.turnId)] = prompt.promptId;
        return ok([]);
      }
      if (line.type === "usage.record") {
        if (line.model !== undefined) {
          state.model = line.model;
        }
        return ok([]);
      }
      if (line.type !== "context.append_loop_event") {
        return ok([]);
      }
      const decoded = decodeKimiStepEnd(line, record, file, state);
      return ok(decoded === undefined ? [] : [decoded]);
    },
    end() {
      return [];
    },
    save() {
      return structuredClone(state);
    }
  };
}

/** The layout of one wire file: the session id is the directory the wire sits two levels below. */
export const kimiUsageLayout: JsonlUsageLayout = {
  agent: KIMI_ID,
  file: sameFile((path) => {
    const parts = path.split("/").filter((part) => part !== "");
    return { sessionId: parts.at(-4) ?? "unknown" };
  }),
  decoder: kimiUsageLines
};

/** The key under which a scan counts a record once in its window: session, turn prompt and response. */
export function kimiUsageKey(record: UsageRecord): string | undefined {
  if (record.responseId !== undefined) {
    return `${record.sessionId} ${record.requestId ?? ""} ${record.responseId}`;
  }
  if (record.requestId !== undefined) {
    // A step without a response id is still one call: its line separates it from its siblings.
    return `${record.sessionId} ${record.requestId} ${record.source.line}`;
  }
  return undefined;
}

export const kimiUsageDecoder: UsageDecoder = {
  specificationVersion: "usage-v1",
  agent: KIMI_ID,
  home: KIMI_HOME,
  usageKey: kimiUsageKey,
  sources(platform: UsagePlatform, home, options = {}) {
    return fileSources(platform, KIMI_ID, kimiRoots(home), KIMI_SESSION_FILES, {
      ...options,
      // The source id is the session id, which outlives moves of the working-directory buckets.
      identify: (path) =>
        path
          .split("/")
          .filter((part) => part !== "")
          .at(-4) ?? path,
      keep: (path) => path.endsWith(`/${KIMI_SESSION_WIRE_FILE}`)
    });
  },
  decode(platform, target, options) {
    return decodeJsonlUsage(platform, target, kimiUsageLayout, options);
  }
};

// A cursor's state and queue ride the decoder's save; `UsageCursor` is only re-exported for the tests' types.
export type { UsageCursor };
