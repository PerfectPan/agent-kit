import { definedFields } from "@rivus/agent-kit-catalog/spi";
import { timeOf, type SessionPreview } from "@rivus/agent-kit-sessions/spi";
import { qwenRecordOf, qwenUserText } from "../records.js";

export function previewQwenRecords(records: readonly Record<string, unknown>[]): SessionPreview {
  const preview: SessionPreview = {};
  for (const raw of records) {
    const record = qwenRecordOf(raw);
    if (record === undefined) {
      continue;
    }
    preview.sessionId ??= record.sessionId;
    preview.cwd ??= record.cwd;
    preview.firstPrompt ??= qwenUserText(record)?.slice(0, 500);
    const timestamp = timeOf(record.timestamp);
    if (timestamp !== undefined) {
      preview.startedAt ??= timestamp;
      preview.lastAt = timestamp;
    }
  }
  return definedFields({ ...preview });
}
