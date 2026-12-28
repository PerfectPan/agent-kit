import { type CodingAgentId, definedFields } from "@rivus/agent-kit-catalog/public";
import type { Usage, UsageRecord } from "@rivus/agent-kit-sessions/public";

import type { Pricing } from "../value-objects/pricing-table.js";
import type { UsageGroup, UsageGroupKey, UsageSummary } from "../value-objects/usage-summary.js";
import { priceRecord } from "./price-usage.js";

export interface SummarizeOptions {
  /** Counts only the records from `since` (included) to `until` (excluded), such as a `calendarWindow`. */
  readonly window?: { readonly since?: number; readonly until?: number };
  /** What the groups are keyed by: agent and model unless given; an empty list leaves only the total. */
  readonly groupBy?: readonly UsageGroupKey[];
}

/** Every count of `Usage`; `satisfies` fails to compile until a count added to `Usage` is listed here. */
const COUNT_SET = {
  inputTokens: true,
  outputTokens: true,
  totalTokens: true,
  cacheReadTokens: true,
  cacheWriteTokens: true,
  cacheWrite1hTokens: true,
  reasoningTokens: true
} satisfies Record<keyof Usage, true>;

function isUsageKey(key: string): key is keyof Usage {
  return Object.hasOwn(COUNT_SET, key);
}

const COUNTS = Object.keys(COUNT_SET).filter(isUsageKey);

/**
 * Accumulates `usage` into `into.usage` count by count (absent on both sides stays absent; absent on one counts as 0)
 * and adds `costUsd` when defined. `cost` takes only types from `sessions`, so it cannot call `sessions`' `addUsage`.
 */
function add(into: Tally, usage: Usage, costUsd: number | undefined): void {
  for (const key of COUNTS) {
    const value = usage[key];
    if (value !== undefined) {
      into.usage[key] = (into.usage[key] ?? 0) + value;
    }
  }
  if (costUsd !== undefined) {
    into.costUsd = (into.costUsd ?? 0) + costUsd;
  }
}

function tally(agent?: CodingAgentId, model?: string): Tally {
  return definedFields({
    agent,
    model,
    entries: 0,
    usage: {}
  });
}

/** The output tokens and the milliseconds of the records that pair both, the two sums a rate divides. */
interface Paired {
  outputTokens: number;
  durationMs: number;
}

/**
 * The pair a record adds to a rate: its output tokens with its `durationMs`, when both are counts a rate can use.
 * `cost` takes only types from `sessions`, so it cannot call `sessions`' `tokensPerSecond`.
 */
function pairOf(outputTokens: number | undefined, durationMs: number | undefined): Paired | undefined {
  return outputTokens !== undefined &&
    Number.isFinite(outputTokens) &&
    outputTokens >= 0 &&
    durationMs !== undefined &&
    Number.isFinite(durationMs) &&
    durationMs > 0
    ? { outputTokens, durationMs }
    : undefined;
}

function pair(into: Tally, paired: Paired | undefined): void {
  if (paired === undefined) {
    return;
  }
  into.paired ??= { outputTokens: 0, durationMs: 0 };
  into.paired.outputTokens += paired.outputTokens;
  into.paired.durationMs += paired.durationMs;
}

function rateOf(paired: Paired | undefined): number | undefined {
  return paired === undefined || paired.durationMs <= 0 ? undefined : (paired.outputTokens * 1000) / paired.durationMs;
}

function totals({ costUsd, paired, ...rest }: Tally): UsageGroup {
  return definedFields({
    ...rest,
    costUsd,
    tokensPerSecond: rateOf(paired)
  });
}

function addRecord(
  groups: Map<string, Tally>,
  record: UsageRecord,
  pricing: Pricing,
  byAgent: boolean,
  byModel: boolean
): void {
  const parts = priceRecord(record, pricing).parts;
  const paired =
    parts.length === 1 && record.granularity === "request"
      ? pairOf(parts[0]!.usage.outputTokens, record.durationMs)
      : undefined;
  const touched = new Set<Tally>();
  for (const part of parts) {
    const agent = byAgent ? record.agent : undefined;
    const model = byModel ? part.model : undefined;
    const key = JSON.stringify([agent ?? null, model ?? null]);
    const group = groups.get(key) ?? tally(agent, model);
    groups.set(key, group);
    add(group, part.usage, part.cost?.costUsd);
    pair(group, paired);
    if (!touched.has(group)) {
      touched.add(group);
      group.entries += 1;
    }
  }
}

/**
 * Totals of `records` in the window, as presence summarizes its sources: tokens, how many records contributed, and
 * the sum of the costs that `priceRecord` gives their parts, per group. A group's cost is absent when none of its
 * parts had a cost; parts without one add their tokens but no dollars. The total adds up the groups, as presence adds
 * up its sources, and counts each record once. A record split by model (`usageByModel`) adds its split, model by
 * model, and not its aggregate as well, so a turn of several models counts its tokens once and each model's tokens
 * land in that model's group.
 *
 * `tokensPerSecond` is the rate over the records that are one whole request (`granularity` `request`, priced as one
 * part) carrying both output tokens and a positive `durationMs`: each group and the total divide their paired
 * output tokens by their paired milliseconds, never an average of rates. A split record's duration belongs to no
 * part, so it adds to no sum.
 */
export function summarize(
  records: Iterable<UsageRecord>,
  pricing: Pricing,
  options: SummarizeOptions = {}
): UsageSummary {
  const since = options.window?.since ?? Number.NEGATIVE_INFINITY;
  const until = options.window?.until ?? Number.POSITIVE_INFINITY;
  const groupBy = options.groupBy ?? ["agent", "model"];
  const byAgent = groupBy.includes("agent");
  const byModel = groupBy.includes("model");
  // Without a key, every part falls into one group, which is then the total.
  const groups = new Map<string, Tally>();
  let entries = 0;
  for (const record of records) {
    if (record.timestamp < since || record.timestamp >= until) {
      continue;
    }
    entries += 1;
    addRecord(groups, record, pricing, byAgent, byModel);
  }
  const total = tally();
  for (const group of groups.values()) {
    add(total, group.usage, group.costUsd);
    pair(total, group.paired);
  }
  total.entries = entries;
  return { total: totals(total), groups: byAgent || byModel ? [...groups.values()].map(totals) : [] };
}

interface Tally {
  readonly agent?: CodingAgentId;
  readonly model?: string;
  entries: number;
  usage: Usage;
  costUsd?: number;
  /** The output tokens over the milliseconds of the records that paired both; absent until one did. */
  paired?: Paired;
}
