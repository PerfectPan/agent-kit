import { type StampedRecord, timeOf } from "@rivus/agent-kit-sessions/spi";
import { codexPayload, codexRecord, type CodexPayloadValue, type CodexRecordValue } from "./record.js";

// A forked or subagent rollout (its first record is a `session_meta` with `forked_from_id` or a `thread_spawn` source)
// starts by copying the parent's records with new timestamps, so record times cannot tell the copy from the rollout's
// own work. Replayed usage and turn durations are the parent's, already counted in its rollout.
//
// The turn ids can: Codex ids are UUIDv7, whose first 48 bits are the creation time in milliseconds, and the copy keeps
// the parent's turn ids. Every copied turn was created before the fork; the rollout's own turns are created after its
// own session id. So when a turn start (`task_started` or `turn_context`) with a UUIDv7 turn id comes before the first
// usage record, the replay ends at the first turn start created at or after the session id (or, when that is not a
// UUIDv7, the `session_meta` timestamp). Otherwise it is found from times: if the first two usage records share a
// second, every record up to the first later one at another second is replay. The rule is decided while reading, so
// the streaming usage decoder and the translator apply it alike; only the first usage record waits for the second.

/** Where a rollout is in its replay, as plain data so a usage cursor can carry it. */
export interface ForkReplayState {
  /**
   * `start`: no record yet. `own`: not a fork, or the replay is over. `open`: a fork before its first turn start or
   * usage record. `turns`: replay until a turn created at or after `forkTime`. `second`: the first usage record was at
   * `second`, and the next one decides. `second-replay`: replay until a record at another second.
   */
  readonly phase: "start" | "own" | "open" | "turns" | "second" | "second-replay";
  readonly forkTime?: number;
  readonly second?: number;
}

export interface ForkReplayStep {
  readonly state: ForkReplayState;
  /** Whether the record is the parent's copy; `undefined` while that is not decided yet. */
  readonly replayed: boolean | undefined;
  /** Set when this record decides about the first usage record, which waited: whether that one was replay. */
  readonly settled?: boolean;
}

/** The payload fields the replay rule reads; a reader that parses fewer fields passes what it has. */
export interface ForkReplayPayload {
  type?: string;
  id?: string;
  turn_id?: string;
  forked_from_id?: string;
  timestamp?: number | string;
  source?: { subagent?: { thread_spawn?: unknown } };
  info?: unknown;
}

export const FORK_REPLAY_START: ForkReplayState = { phase: "start" };

/** The replay rule over one rollout: where the replay ends, and each record parsed once for the reader that follows. */
export interface ForkReplayScan {
  /** The number of records at the start of the rollout that replay a parent session's history. */
  readonly end: number;
  /** Whether the replay boundary is settled so later records cannot change `end`. */
  readonly decided: boolean;
  readonly records: readonly (CodexRecordValue | undefined)[];
  readonly payloads: readonly (CodexPayloadValue | undefined)[];
}

function isFork(meta: ForkReplayPayload | undefined): boolean {
  return meta?.forked_from_id !== undefined || meta?.source?.subagent?.thread_spawn !== undefined;
}

/** The turn id of a record that starts a turn: `event_msg` `task_started`, or `turn_context`. */
function turnStartId(rec: CodexRecordValue | undefined, payload: ForkReplayPayload | undefined): string | undefined {
  const starts = rec?.type === "turn_context" || (rec?.type === "event_msg" && payload?.type === "task_started");
  return starts ? payload?.turn_id : undefined;
}

const UUID_V7 = /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

/** The creation time in epoch milliseconds that a UUIDv7 carries in its first 48 bits. */
function uuidV7Time(id: string | undefined): number | undefined {
  return id !== undefined && UUID_V7.test(id) ? Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16) : undefined;
}

function isUsageRecord(rec: CodexRecordValue | undefined, payload: ForkReplayPayload | undefined): boolean {
  return (
    rec?.type === "token_usage_record" ||
    (rec?.type === "event_msg" && payload?.type === "token_count" && payload.info !== undefined)
  );
}

function secondOf(ts: number): number {
  return Math.floor(ts / 1000);
}

function stepForkOpen(
  state: ForkReplayState,
  rec: CodexRecordValue | undefined,
  payload: ForkReplayPayload | undefined,
  ts: number | undefined
): ForkReplayStep {
  const created = uuidV7Time(turnStartId(rec, payload));
  if (created !== undefined && state.forkTime !== undefined) {
    return created >= state.forkTime
      ? { state: { phase: "own" }, replayed: false }
      : { state: { phase: "turns", forkTime: state.forkTime }, replayed: true };
  }
  if (isUsageRecord(rec, payload)) {
    return { state: { phase: "second", second: ts === undefined ? undefined : secondOf(ts) }, replayed: undefined };
  }
  return { state, replayed: undefined };
}

function stepForkSecond(
  state: ForkReplayState,
  rec: CodexRecordValue | undefined,
  payload: ForkReplayPayload | undefined,
  ts: number | undefined
): ForkReplayStep {
  if (state.second === undefined) {
    if (isUsageRecord(rec, payload)) {
      return {
        state: ts === undefined ? { phase: "second-replay" } : { phase: "second-replay", second: secondOf(ts) },
        replayed: true,
        settled: true
      };
    }
    return { state: ts === undefined ? state : { phase: "second", second: secondOf(ts) }, replayed: undefined };
  }
  if (ts === undefined || !isUsageRecord(rec, payload)) {
    return { state, replayed: undefined };
  }
  return secondOf(ts) === state.second
    ? { state: { phase: "second-replay", second: secondOf(ts) }, replayed: true, settled: true }
    : { state: { phase: "own" }, replayed: false, settled: false };
}

function stepForkSecondReplay(state: ForkReplayState, ts: number | undefined): ForkReplayStep {
  if (state.second === undefined) {
    return { state: ts === undefined ? state : { phase: "second-replay", second: secondOf(ts) }, replayed: true };
  }
  if (ts === undefined) {
    return { state, replayed: true };
  }
  return secondOf(ts) === state.second ? { state, replayed: true } : { state: { phase: "own" }, replayed: false };
}

/**
 * Advances the replay rule by one parsed record, with its parsed payload and time in epoch milliseconds. A `ts` of
 * `undefined` marks a record of the leading run that carries no time of its own: the batch rule stamps that whole
 * run with the rollout's first known time, which a streaming reader learns only on arrival, or with 1 when no
 * record ever names one. The ts-dependent decisions wait out that stamp: within the run every record shares it, so
 * a second usage record there always lands on the same second, and the first known time is that stamp.
 * The caller parses the record and payload once; the rule reads the payload through the parameters instead of
 * parsing it again per helper.
 */
export function stepForkReplay(
  state: ForkReplayState,
  rec: CodexRecordValue | undefined,
  payload: ForkReplayPayload | undefined,
  ts: number | undefined
): ForkReplayStep {
  switch (state.phase) {
    case "start": {
      if (rec?.type !== "session_meta" || !isFork(payload)) {
        return { state: { phase: "own" }, replayed: false };
      }
      const forkTime = uuidV7Time(payload?.id) ?? timeOf(payload?.timestamp);
      return { state: forkTime === undefined ? { phase: "open" } : { phase: "open", forkTime }, replayed: undefined };
    }
    case "own":
      return { state, replayed: false };
    case "open":
      return stepForkOpen(state, rec, payload, ts);
    case "turns": {
      const created = uuidV7Time(turnStartId(rec, payload));
      return created !== undefined && created >= (state.forkTime ?? 0)
        ? { state: { phase: "own" }, replayed: false }
        : { state, replayed: true };
    }
    case "second":
      return stepForkSecond(state, rec, payload, ts);
    case "second-replay":
      return stepForkSecondReplay(state, ts);
  }
}

/** The end of the rollout: a first usage record that still waits is the rollout's own, as no second one followed. */
export function endForkReplay(state: ForkReplayState): { readonly state: ForkReplayState; readonly settled?: boolean } {
  return state.phase === "second" ? { state: { phase: "own" }, settled: false } : { state };
}

/** Where the replay's end lands, tracked while a rollout is read: the batch rule's bookkeeping, one step at a time. */
export interface ForkReplayEndTracker {
  step(step: ForkReplayStep, index: number): void;
  /** Whether the end is decided: the records after this one cannot change it, so a reader may stop. */
  isDecided(): boolean;
  /**
   * The end the batch rule reports: decided at the record that settled the rule, or — never decided — the whole
   * rollout when its last records were still replay, else nothing is replay.
   */
  end(total: number, state: ForkReplayState): number;
}

export function trackForkReplayEnd(): ForkReplayEndTracker {
  let decided = false;
  let decidedEnd: number | undefined;
  return {
    step(step, index) {
      if (decided) {
        return;
      }
      if (step.settled === false) {
        decided = true;
      } else if (step.replayed === false) {
        decidedEnd = index;
        decided = true;
      }
    },
    isDecided: () => decided,
    end(total, state) {
      if (decided) {
        return decidedEnd ?? 0;
      }
      return state.phase === "turns" || state.phase === "second-replay" ? total : 0;
    }
  };
}

export function scanForkReplay(stamped: readonly StampedRecord[]): ForkReplayScan {
  let state = FORK_REPLAY_START;
  const end = trackForkReplayEnd();
  const records: (CodexRecordValue | undefined)[] = [];
  const payloads: (CodexPayloadValue | undefined)[] = [];
  for (const [index, { record, ts }] of stamped.entries()) {
    const rec = codexRecord(record.value);
    const payload = codexPayload(rec?.payload);
    records.push(rec);
    payloads.push(payload);
    const step = stepForkReplay(state, rec, payload, ts);
    end.step(step, index);
    state = step.state;
  }
  return { end: end.end(stamped.length, state), decided: end.isDecided(), records, payloads };
}
