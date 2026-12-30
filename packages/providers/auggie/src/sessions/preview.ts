import { definedFields } from "@rivus/agent-kit-catalog/spi";
import { timeOf, type SessionPreview } from "@rivus/agent-kit-sessions/spi";
import { contentText, entryOf, headerOf } from "../records.js";

export function previewAuggie(records: readonly Record<string, unknown>[]): SessionPreview {
  const header = records.map(headerOf).find((value) => value !== undefined);
  const entries = records.map(entryOf).filter((value) => value !== undefined);
  const timestamps = entries
    .map((entry) => timeOf(entry.timestamp) ?? timeOf(entry.message?.timestamp))
    .filter((value) => value !== undefined);
  return definedFields({
    sessionId: header?.id,
    cwd: header?.cwd,
    startedAt: timeOf(header?.timestamp),
    lastAt: timestamps.length > 0 ? Math.max(...timestamps) : timeOf(header?.timestamp),
    title: entries.findLast((entry) => entry.type === "session_info")?.name?.trim() || undefined,
    firstPrompt:
      contentText(
        entries.find((entry) => entry.type === "message" && entry.message?.role === "user")?.message?.content
      ).slice(0, 500) || undefined
  });
}
