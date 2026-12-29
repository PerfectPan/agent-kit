import { noteTimeRange, type SessionPreview } from "@rivus/agent-kit-sessions/spi";
import {
  copilotContentOf,
  copilotRecordOf,
  copilotRecordTime,
  copilotResumeCwdOf,
  copilotSessionStartOf
} from "../records.js";

/**
 * The head an `events.jsonl`'s two ends preview: `session.start` / `session.resume` provide `cwd`, the first
 * main-lane `user.message` gives `firstPrompt`, and the earliest / latest `timestamp` values give `startedAt` /
 * `lastAt`.
 */
export function previewCopilotRecords(records: readonly Record<string, unknown>[]): SessionPreview {
  const preview: SessionPreview = {};
  for (const raw of records) {
    const record = copilotRecordOf(raw);
    if (record === undefined) {
      continue;
    }
    noteTimeRange(preview, copilotRecordTime(record));
    if (record.type === "session.start") {
      const start = copilotSessionStartOf(record);
      if (start?.cwd !== undefined && start.cwd !== "") {
        preview.cwd = start.cwd;
      }
    } else if (record.type === "session.resume") {
      const resumed = copilotResumeCwdOf(record);
      if (resumed !== undefined && resumed !== "") {
        preview.cwd = resumed;
      }
    } else if (preview.firstPrompt === undefined && record.type === "user.message" && record.agentId === undefined) {
      const content = copilotContentOf(record);
      if (content !== undefined && content !== "") {
        preview.firstPrompt = content.slice(0, 500);
      }
    }
  }
  return preview;
}
