import * as z from "zod/mini";
import { ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  decodeJsonlUsage,
  fileSources,
  lenient,
  sameFile,
  sourceOf,
  type JsonlUsageLayout,
  type SourcedRecord,
  type UnknownFormatGeneration,
  type UsageDecoder,
  type UsageFile,
  type UsageLineDecoder,
  type UsagePlatform,
  type UsageRecord
} from "@rivus/agent-kit-sessions/spi";
import { AGY_HOME, AGY_ID, AGY_TRANSCRIPT_REL } from "./facts.js";
import { agyRoots, agySessionIdFromPath, AGY_TRANSCRIPT_FILES } from "./layout.js";
import { agyRecordTime, agyStepOf, agyUsageOf } from "./records.js";

// Every `PLANNER_RESPONSE` (and `CHECKPOINT` compaction call) in `transcript.jsonl` carries per-step token counts
// (`input_tokens`, `cache_read_tokens`, `output_tokens`) and `model`, with `step_index` identifying the step within
// the conversation. System `CHECKPOINT` steps sometimes omit `model`, so the decoder tracks the last model seen in
// the conversation (and carries it across cursor resumes) as their fallback.

const AgySavedState = z.looseObject({
  model: lenient(z.optional(z.string()))
});

interface AgyUsageState {
  model?: string;
}

function restoreAgyState(saved: unknown): AgyUsageState {
  const model = z.safeParse(AgySavedState, saved).data?.model;
  return model !== undefined && model.length > 0 ? { model } : {};
}

function agyUsageLines(file: UsageFile, saved?: unknown): UsageLineDecoder {
  const state = restoreAgyState(saved);
  return {
    push(record: SourcedRecord): Result<UsageRecord[], UnknownFormatGeneration> {
      const step = agyStepOf(record.value);
      if (step === undefined) {
        return ok([]);
      }
      const stepModel = step.model !== undefined && step.model.length > 0 ? step.model : undefined;
      if (stepModel !== undefined) {
        state.model = stepModel;
      }
      const usage = agyUsageOf(step);
      if (usage === undefined) {
        return ok([]);
      }
      const model = stepModel ?? (step.type === "CHECKPOINT" ? state.model : undefined);
      const timestamp = agyRecordTime(step) ?? file.mtimeMs;
      const requestId = step.step_index === undefined ? undefined : String(step.step_index);
      const decoded: UsageRecord = {
        agent: AGY_ID,
        sessionId: file.sessionId,
        granularity: "request",
        ...(requestId !== undefined ? { requestId } : {}),
        timestamp,
        ...(model !== undefined ? { model } : {}),
        usage,
        source: sourceOf(record)
      };
      return ok([decoded]);
    },
    end() {
      return [];
    },
    save() {
      return structuredClone(state);
    }
  };
}

const agyUsageLayout: JsonlUsageLayout = {
  agent: AGY_ID,
  file: sameFile((path) => ({ sessionId: agySessionIdFromPath(path) })),
  decoder: agyUsageLines
};

function agyUsageKey(record: UsageRecord): string {
  return record.requestId !== undefined
    ? `${record.sessionId} step:${record.requestId}`
    : `${record.sessionId} line:${record.source.line}`;
}

export const agyUsageDecoder: UsageDecoder = {
  specificationVersion: "usage-v1",
  agent: AGY_ID,
  home: AGY_HOME,
  usageKey: agyUsageKey,
  sources(platform: UsagePlatform, home, options = {}) {
    return fileSources(platform, AGY_ID, agyRoots(home), AGY_TRANSCRIPT_FILES, {
      ...options,
      keep: (path) => path.replaceAll("\\", "/").endsWith(`/${AGY_TRANSCRIPT_REL}`),
      identify: agySessionIdFromPath
    });
  },
  decode(platform, target, options) {
    return decodeJsonlUsage(platform, target, agyUsageLayout, options);
  }
};
