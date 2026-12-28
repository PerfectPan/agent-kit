import type {
  SessionPromptsOptions,
  SessionPrompt,
  SessionRequestUsage,
  SessionSummary,
  SessionSummaryWithPrompts
} from "../../session/value-objects/session-summary.js";
import { capPromptText, isPrompt, mainAgentId, promptStarts, requestUsage } from "./turns.js";
import type { Capability, Transcript } from "../value-objects/transcript.js";
import type { TranscriptEvent, TranscriptEventBody } from "../value-objects/transcript-event.js";
import { PayloadText } from "../../../lib/payload-text.js";
import { pairedTokensPerSecond } from "../../usage/services/tokens-per-second.js";

const CONTEXT_SHAPE_POINTS = 120;

/** The capabilities whose absence leaves a summary number out. The others are counted regardless. */
interface SummaryGates {
  readonly requests: boolean;
  readonly usage: boolean;
  readonly durations: boolean;
  readonly compaction: boolean;
  readonly subagents: boolean;
}

/**
 * The running numbers one summary pass keeps: `foldTranscript` fills them from a transcript's events, an adapter's
 * summarize pass from its records, and `finishTotals` applies the fold rules to both. Nothing here holds payload
 * text, and everything grows with requests and turns, never with bytes.
 */
export interface SummaryTotals {
  turns: number;
  requests: number;
  compactions: number;
  failedTools: number;
  /** The billed fields and the duration of each request in order; an entry whose fields the record left out stays empty. */
  usage: SessionRequestUsage[];
  /** The recorded turn durations and the request durations, as `durationMs` prefers them. */
  turnDurations: number[];
  requestDurations: number[];
}

/** Empty totals for one pass. */
export function emptyTotals(): SummaryTotals {
  return { turns: 0, requests: 0, compactions: 0, failedTools: 0, usage: [], turnDurations: [], requestDurations: [] };
}

/**
 * Counts one request with its billed fields (`requestUsage` of its event), which may record none at all. A pass that
 * keeps the entry to fill it in later records must leave it equal to the fields of the request event the transcript
 * ends with.
 */
export function addRequest(totals: SummaryTotals, request: SessionRequestUsage = {}): void {
  totals.requests += 1;
  totals.usage.push(request);
}

/** Counts a recorded turn duration. A duration that was never recorded is absent, and a non-finite one is not charted. */
export function addTurnDuration(totals: SummaryTotals, durationMs?: number): void {
  if (durationMs !== undefined && Number.isFinite(durationMs)) {
    totals.turnDurations.push(durationMs);
  }
}

/** Counts a request's own duration, the fallback `durationMs` uses when no turn names one. */
export function addRequestDuration(totals: SummaryTotals, durationMs?: number): void {
  if (durationMs !== undefined && Number.isFinite(durationMs)) {
    totals.requestDurations.push(durationMs);
  }
}

/** The input tokens of each request in order, for the context shape. */
function inputPointsOf(totals: SummaryTotals): number[] {
  const points: number[] = [];
  for (const { usage } of totals.usage) {
    if (usage?.inputTokens !== undefined) {
      points.push(usage.inputTokens);
    }
  }
  return points;
}

/** Input tokens of each request in order, downsampled to at most 120 points. */
function downsampleContextShape(values: readonly number[]): number[] {
  if (values.length <= CONTEXT_SHAPE_POINTS) {
    return values.slice();
  }
  const last = values.length - 1;
  return Array.from(
    { length: CONTEXT_SHAPE_POINTS },
    (_, index) => values[Math.round((index * last) / (CONTEXT_SHAPE_POINTS - 1))]!
  );
}

function knownSum(values: readonly (number | undefined)[]): number | undefined {
  const known = values.filter((value): value is number => value !== undefined);
  return known.length > 0 ? known.reduce((total, value) => total + value, 0) : undefined;
}

function durationOf(totals: SummaryTotals): number | undefined {
  const known = (values: readonly number[]): number | undefined =>
    knownSum(values.map((value) => value as number | undefined));
  const turns = known(totals.turnDurations);
  if (turns !== undefined) {
    return turns;
  }
  return known(totals.requestDurations);
}

function gated(declared: boolean, value: number | undefined): number | undefined {
  return declared ? value : undefined;
}

/** The gates a summary's numbers sit behind, from the capabilities the source declares. */
function summaryGates(capabilities: readonly Capability[]): SummaryGates {
  const declared = new Set(capabilities);
  return {
    requests: declared.has("requests"),
    usage: declared.has("usage"),
    durations: declared.has("durations"),
    compaction: declared.has("compaction"),
    subagents: declared.has("subagents")
  };
}

/** The prompts one summary pass collects under the caller's caps. */
export interface PromptSink {
  /** The collected prompts; `undefined` when the caller asked for none, like the summary's `prompts` field. */
  readonly list: SessionPrompt[] | undefined;
  /** Adds one prompt start's text: trimmed, it lands while the collection is under `limit`, and only when it keeps text. */
  add(text: unknown): void;
}

/**
 * The sink a pass fills while it folds: the first `limit` non-empty texts of the main lane's prompt starts, each
 * trimmed and sliced to `maxChars` — the rule `sessionPrompts` applies to a loaded transcript.
 */
export function emptyPrompts(options?: SessionPromptsOptions): PromptSink {
  const limit = options?.limit ?? 0;
  const maxChars = options?.maxChars ?? 0;
  const list = options === undefined ? undefined : ([] as SessionPrompt[]);
  return {
    list,
    add(text) {
      const own = (PayloadText.safeParse(text).data ?? "").trim();
      if (list !== undefined && list.length < limit && own !== "") {
        list.push({ text: capPromptText(own, maxChars) });
      }
    }
  };
}

/**
 * The SessionSummary of filled totals, under the gates the source declares: the same rules `foldTranscript`
 * states, so a fast pass and the folded transcript give the same numbers. `tokensPerSecond` sits behind both the
 * `usage` and the `durations` gates and pairs each request's output tokens with that request's own duration; the
 * turn durations `durationMs` prefers never enter it.
 */
function finishTotals(totals: SummaryTotals, gates: SummaryGates, subagents: number): SessionSummary {
  const inputPoints = inputPointsOf(totals);
  return {
    turns: totals.turns,
    requests: gated(gates.requests, totals.requests),
    inputTokens: gated(gates.usage, knownSum(totals.usage.map(({ usage }) => usage?.inputTokens))),
    outputTokens: gated(gates.usage, knownSum(totals.usage.map(({ usage }) => usage?.outputTokens))),
    tokensPerSecond: gates.usage && gates.durations ? pairedTokensPerSecond(totals.usage) : undefined,
    durationMs: gated(gates.durations, durationOf(totals)),
    compactions: gated(gates.compaction, totals.compactions),
    subagents: gated(gates.subagents, subagents),
    failedTools: totals.failedTools,
    contextShape: gates.usage && inputPoints.length > 0 ? downsampleContextShape(inputPoints) : undefined
  };
}

/** A copy without the absent numbers, so summaries from different sources compare equal. */
export function summaryOf<T extends SessionSummary>(summary: T): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- strips undefined-valued optional keys while preserving the caller's summary subtype T
  return Object.fromEntries(Object.entries(summary).filter(([, value]) => value !== undefined)) as T;
}

/**
 * The summary of a finished pass: the fold rules over the totals behind the capabilities' gates, with the collected
 * prompts and every request's billed fields (`requestUsage`, which `summarizeSession` passes on only when asked).
 * Its numbers come from `finishTotals`, the assembly `foldTranscript` uses too, so the two cannot drift.
 */
export function finishPass(
  totals: SummaryTotals,
  capabilities: readonly Capability[],
  subagents: number,
  prompts: SessionPrompt[] | undefined
): SessionSummaryWithPrompts {
  const summary = {
    ...summaryOf(finishTotals(totals, summaryGates(capabilities), subagents)),
    requestUsage: totals.usage
  };
  return prompts === undefined ? summary : { ...summary, prompts };
}

function tallyRequestPart(
  payload: Extract<TranscriptEventBody, { kind: "request" }>["payload"],
  totals: SummaryTotals,
  seen?: Set<Capability>
): void {
  addRequest(totals, requestUsage({ payload }));
  addRequestDuration(totals, payload.durationMs);
  seen?.add("requests");
  if (payload.usage !== undefined) {
    seen?.add("usage");
  }
  if (payload.durationMs !== undefined && Number.isFinite(payload.durationMs)) {
    seen?.add("durations");
  }
}

function tallySystemPart(
  payload: Extract<TranscriptEventBody, { kind: "system" }>["payload"],
  totals: SummaryTotals,
  seen?: Set<Capability>
): void {
  if (payload.type === "turn_duration") {
    addTurnDuration(totals, payload.durationMs);
    if (payload.durationMs !== undefined && Number.isFinite(payload.durationMs)) {
      seen?.add("durations");
    }
  }
  if (payload.text !== undefined) {
    seen?.add("systemPrompt");
  }
  if (Array.isArray(payload.tools)) {
    seen?.add("toolSchemas");
  }
}

/** Updates running summary totals, prompts, and (when provided) observed capabilities for a single translated event. */
export function tallyTranscriptPart(
  part: TranscriptEventBody,
  totals: SummaryTotals,
  prompts: PromptSink,
  seen?: Set<Capability>
): void {
  if (part.kind === "request") {
    tallyRequestPart(part.payload, totals, seen);
  } else if (part.kind === "compaction") {
    totals.compactions += 1;
    seen?.add("compaction");
    if (part.payload.preTokens !== undefined || part.payload.postTokens !== undefined) {
      seen?.add("compactionTokens");
    }
  } else if (part.kind === "reasoning") {
    seen?.add("reasoning");
  } else if (part.kind === "system") {
    tallySystemPart(part.payload, totals, seen);
  } else if (part.kind === "tool_result" && part.payload.isError === true) {
    totals.failedTools += 1;
  } else if (part.kind === "user" && isPrompt({ kind: part.kind, payload: part.payload })) {
    totals.turns += 1;
    prompts.add(part.payload.text ?? "");
  }
}

/** Capabilities observed directly from a list of translated events. */
export function detectEventCapabilities(events: readonly TranscriptEvent[]): Capability[] {
  const out: Capability[] = [];
  const has = (test: (event: TranscriptEvent) => boolean): boolean => events.some(test);
  if (has((event) => event.kind === "request")) {
    out.push("requests");
  }
  if (has((event) => event.kind === "request" && event.payload.usage !== undefined)) {
    out.push("usage");
  }
  if (has((event) => event.kind === "reasoning")) {
    out.push("reasoning");
  }
  if (has((event) => event.kind === "compaction")) {
    out.push("compaction");
  }
  if (
    has(
      (event) =>
        event.kind === "compaction" && (event.payload.preTokens !== undefined || event.payload.postTokens !== undefined)
    )
  ) {
    out.push("compactionTokens");
  }
  return out;
}

/**
 * The SessionSummary of a transcript. A turn is one real prompt record on the main lane. Durations are the
 * recorded turn durations (`system` events with `type: 'turn_duration'`) when the agent records them, otherwise the
 * sum of request durations. `tokensPerSecond` reads the request durations alone, each paired with its request's
 * output tokens, never a turn duration.
 */
export function foldTranscript(transcript: Transcript): SessionSummary {
  const totals = emptyTotals();
  for (const event of transcript.events) {
    if (event.kind === "request") {
      addRequest(totals, requestUsage(event));
      addRequestDuration(totals, event.payload.durationMs);
    } else if (event.kind === "compaction") {
      totals.compactions += 1;
    } else if (event.kind === "system" && event.payload.type === "turn_duration") {
      addTurnDuration(totals, event.payload.durationMs);
    } else if (event.kind === "tool_result" && event.payload.isError === true) {
      totals.failedTools += 1;
    }
  }
  totals.turns = promptStarts(transcript, mainAgentId(transcript)).length;
  const subagents = transcript.agents.filter((agent) => agent.parentId !== undefined).length;
  return summaryOf(finishTotals(totals, summaryGates(transcript.capabilities), subagents));
}
