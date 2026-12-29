import { noteTimeRange, type SessionPreview } from "@rivus/agent-kit-sessions/spi";
import { qoderRecordOf, qoderRecordTime, qoderUserText } from "../records.js";

/** The head a Qoder JSONL session's two ends preview: cwd, branch, first user prompt, and start/last timestamps. */
export function previewQoderRecords(records: readonly Record<string, unknown>[]): SessionPreview {
  const preview: SessionPreview & { gitBranch?: string } = {};
  for (const raw of records) {
    const record = qoderRecordOf(raw);
    if (record === undefined) {
      continue;
    }
    noteTimeRange(preview, qoderRecordTime(record));
    if (preview.cwd === undefined && record.cwd !== undefined) {
      preview.cwd = record.cwd;
    }
    if (preview.gitBranch === undefined && record.gitBranch !== undefined) {
      preview.gitBranch = record.gitBranch;
    }
    if (
      preview.firstPrompt === undefined &&
      record.type === "user" &&
      record.isMeta !== true &&
      record.isCompactSummary !== true
    ) {
      const text = qoderUserText(record.message);
      if (text !== undefined) {
        preview.firstPrompt = text.slice(0, 500);
      }
    }
  }
  return preview;
}
