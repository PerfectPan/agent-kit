import * as z from "zod/mini";
import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  compactUsage,
  lenient,
  sqliteSource,
  type SqliteDatabase,
  type UsageRecord
} from "@rivus/agent-kit-sessions/spi";
import { GOOSE_ID } from "./facts.js";

const Count = z.number().check(z.int(), z.nonnegative());
const LedgerRow = z.object({
  id: Count,
  session_id: z.string(),
  created_timestamp: Count,
  model: lenient(z.string()),
  input_tokens: lenient(Count),
  output_tokens: lenient(Count),
  total_tokens: lenient(Count),
  cache_read_tokens: lenient(Count),
  cache_write_tokens: lenient(Count),
  cost: lenient(z.number().check(z.nonnegative())),
  cost_source: lenient(z.string())
});

export const GOOSE_LEDGER_COLUMNS: readonly string[] = [
  "created_timestamp",
  "model",
  "input_tokens",
  "output_tokens",
  "total_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "cost",
  "cost_source"
];

/** Why: Goose uses seconds, while imported message histories can carry milliseconds. */
export function gooseTime(value: number): number {
  return value < 10_000_000_000 ? value * 1000 : value;
}

/** One durable billing entry; carried-forward history is an aggregate with no model attribution. */
export function gooseLedgerRecord(value: unknown, path: string): UsageRecord | undefined {
  const row = z.safeParse(LedgerRow, value).data;
  if (row === undefined) {
    return undefined;
  }
  const usage = compactUsage(
    definedFields({
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      totalTokens: row.total_tokens,
      cacheReadTokens: row.cache_read_tokens,
      cacheWriteTokens: row.cache_write_tokens
    })
  );
  if (usage === undefined && row.cost === undefined) {
    return undefined;
  }
  return definedFields({
    agent: GOOSE_ID,
    sessionId: row.session_id,
    requestId: `ledger:${row.id}`,
    granularity: row.cost_source === "carried_forward" ? ("session" as const) : ("request" as const),
    timestamp: gooseTime(row.created_timestamp),
    model: row.model,
    usage: usage ?? {},
    costUsd: row.cost,
    costSource: row.cost === undefined ? undefined : ("agent" as const),
    source: sqliteSource(path, "usage_ledger", "id", row.id, row.id * 2)
  });
}

export function gooseLedgerPage(database: SqliteDatabase, sessionId: string, after: number): Record<string, unknown>[] {
  return database
    .prepare(
      `SELECT id, session_id, ${GOOSE_LEDGER_COLUMNS.join(", ")} FROM usage_ledger WHERE session_id = ? AND id > ? ORDER BY id LIMIT 500`
    )
    .all(sessionId, after);
}
