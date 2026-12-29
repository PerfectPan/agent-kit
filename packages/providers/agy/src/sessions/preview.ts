import { noteTimeRange, type SessionPreview } from "@rivus/agent-kit-sessions/spi";
import { agyRecordTime, agyStepOf } from "../records.js";

/**
 * The head a transcript JSONL's two ends preview: the first `USER_INPUT` gives the first prompt, and the earliest /
 * latest `created_at` timestamps give `startedAt` and `lastAt`.
 */
export function previewAgyRecords(records: readonly Record<string, unknown>[]): SessionPreview {
  const preview: SessionPreview = {};
  for (const record of records) {
    const step = agyStepOf(record);
    if (step === undefined) {
      continue;
    }
    noteTimeRange(preview, agyRecordTime(step));
    if (
      preview.firstPrompt === undefined &&
      step.type === "USER_INPUT" &&
      step.content !== undefined &&
      step.content !== ""
    ) {
      preview.firstPrompt = step.content.slice(0, 500);
    }
  }
  return preview;
}
