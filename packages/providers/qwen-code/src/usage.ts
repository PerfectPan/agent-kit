import { definedFields, err, ok } from "@rivus/agent-kit-catalog/spi";
import {
  belowRoot,
  compactUsage,
  decodeJsonlUsage,
  fileSources,
  lenient,
  sameFile,
  sourceOf,
  timeOf,
  type Usage,
  type UsageDecoder,
  type UsageLineDecoder
} from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";
import { QWEN_CODE_HOME, QWEN_CODE_ID } from "./facts.js";
import { qwenBillingUsage } from "./records.js";

const count = lenient(z.number().check(z.nonnegative()));
const Version = z.looseObject({ schemaVersion: z.number() });
const Row = z.looseObject({
  schemaVersion: z.literal(1),
  id: z.string(),
  sessionId: z.string(),
  timestamp: z.string(),
  model: lenient(z.string()),
  authType: lenient(z.string()),
  inputTokens: count,
  outputTokens: count,
  cachedTokens: count,
  thoughtsTokens: count,
  totalTokens: count
});

function usageLines(): UsageLineDecoder {
  return {
    push(record) {
      const generation = z.safeParse(Version, record.value).data;
      if (generation !== undefined && generation.schemaVersion !== 1) {
        return err({ _tag: "UnknownFormatGeneration", agent: QWEN_CODE_ID, file: record.file, line: record.line });
      }
      const row = z.safeParse(Row, record.value).data;
      const timestamp = timeOf(row?.timestamp);
      if (row === undefined || timestamp === undefined) {
        return ok([]);
      }
      const usage: Usage | undefined = compactUsage(
        qwenBillingUsage(
          {
            inputTokens: row.inputTokens,
            outputTokens: row.outputTokens,
            cacheReadTokens: row.cachedTokens,
            reasoningTokens: row.thoughtsTokens,
            totalTokens: row.totalTokens
          },
          row.authType
        )
      );
      if (usage === undefined) {
        return ok([]);
      }
      return ok([
        definedFields({
          agent: QWEN_CODE_ID,
          sessionId: row.sessionId,
          granularity: "request" as const,
          requestId: row.id,
          timestamp,
          model: row.model,
          usage,
          source: sourceOf(record)
        })
      ]);
    },
    end: () => [],
    save: () => undefined
  };
}

export const qwenCodeUsageDecoder: UsageDecoder = {
  specificationVersion: "usage-v1",
  agent: QWEN_CODE_ID,
  home: QWEN_CODE_HOME,
  // Why: the monthly ledger owns request billing, including subagents and internal calls. Scanning transcripts
  // too would count the same requests again and copied fork history would count the parent's spend again.
  usageKey: (record) => `${record.sessionId}:${record.requestId}`,
  sources: (platform, home, options = {}) =>
    fileSources(
      platform,
      QWEN_CODE_ID,
      [`${home.path}/usage`],
      {
        match: (name) => /^token-usage-\d{4}-\d{2}\.jsonl$/.test(name),
        maxDepth: 0
      },
      { ...options, identify: belowRoot }
    ),
  decode: (platform, target, options) =>
    decodeJsonlUsage(
      platform,
      target,
      {
        agent: QWEN_CODE_ID,
        file: sameFile(() => ({ sessionId: "unknown" })),
        decoder: usageLines
      },
      options
    )
};
