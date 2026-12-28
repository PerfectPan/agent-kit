import * as z from "zod/mini";

import {
  AgentKitError,
  type CapabilityUnsupported,
  type CodingAgentId,
  definedFields,
  type Result,
  lookupService,
  err,
  ok,
  parseCodingAgentId
} from "@rivus/agent-kit-catalog/public";

import type { NoAdapterAccepted } from "../../domain/session/errors/session-read-error.js";
import type {
  SessionPromptsOptions,
  SessionSummaryWithPrompts
} from "../../domain/session/value-objects/session-summary.js";
import type { SessionRef } from "../../domain/session/value-objects/session-ref.js";
import { foldTranscript, summaryOf } from "../../domain/transcript/services/fold-transcript.js";
import { sessionPrompts, sessionRequestUsage } from "../../domain/transcript/services/turns.js";
import { type Transcript } from "../../domain/transcript/value-objects/transcript.js";
import type { TranscriptCursor, TranscriptUpdate } from "../../domain/transcript/value-objects/transcript-update.js";
import { catchIoFailure } from "../services/files/io-failure.js";
import { sessionPath } from "../services/files/session-path.js";
import type { SessionAdapter, SessionPlatform, SessionReadError } from "../spi.js";
import type { SessionProviders } from "../providers.js";

/**
 * A session to read. Without an `agent` (or with an id that does not parse), every adapter's `detect` decides. On a
 * platform whose `os` is `win32`, `\` in `path` reads as `/`, and the session's ref carries the path in that form.
 */
export interface SessionTarget {
  readonly agent?: CodingAgentId;
  readonly path: string;
  readonly sessionId?: string;
}

export interface LoadTranscriptOptions {
  readonly providers: SessionProviders;
  readonly signal?: AbortSignal;
  /** Called with the running total of bytes read across the session's files. */
  readonly onProgress?: (bytes: number) => void;
}

export interface LoadTranscriptIncrementalOptions extends LoadTranscriptOptions {
  /** Opaque cursor returned by an earlier `loadTranscriptIncremental` call on the same session. */
  readonly from?: TranscriptCursor;
}

interface CursorSlot {
  readonly agent: CodingAgentId;
  readonly path: string;
  readonly sessionId: string | undefined;
  readonly state: unknown;
  consumed: boolean;
}

const cursorSlots = new WeakMap<TranscriptCursor, CursorSlot>();

function createTranscriptCursor(
  agent: CodingAgentId,
  path: string,
  sessionId: string | undefined,
  state: unknown
): TranscriptCursor {
  const cursor: TranscriptCursor = Object.freeze({ agent, path });
  if (state !== undefined) {
    cursorSlots.set(cursor, { agent, path, sessionId, state, consumed: false });
  }
  return cursor;
}

function consumeCursorState(
  from: TranscriptCursor | undefined,
  agent: CodingAgentId,
  path: string,
  sessionId: string | undefined
): unknown {
  if (from === undefined) {
    return undefined;
  }
  const slot = cursorSlots.get(from);
  if (
    slot === undefined ||
    slot.consumed ||
    slot.agent !== agent ||
    slot.path !== path ||
    slot.sessionId !== sessionId
  ) {
    return undefined;
  }
  slot.consumed = true;
  return slot.state;
}

/** The expected failures of `loadTranscript` and `summarizeSession`. */
export type LoadTranscriptError = SessionReadError | NoAdapterAccepted | CapabilityUnsupported;

async function resolveTarget(
  platform: SessionPlatform,
  given: SessionTarget,
  options: LoadTranscriptOptions
): Promise<Result<{ adapter: SessionAdapter; ref: SessionRef }, LoadTranscriptError>> {
  const target = { ...given, path: sessionPath(given.path, platform.os) };
  const table = options.providers.sessions;
  options.signal?.throwIfAborted();
  const info = await catchIoFailure(platform, target.path, options.signal, (guarded) =>
    guarded.fs.stat(target.path, { followSymlinks: true })
  );
  if (!info.ok) {
    return info;
  }
  if (info.value === undefined) {
    return err({ _tag: "SessionNotFound", path: target.path });
  }
  const ref = (agent: CodingAgentId): SessionRef =>
    definedFields({
      agent,
      path: target.path,
      sessionId: target.sessionId
    });
  const named = target.agent === undefined ? undefined : parseCodingAgentId(target.agent, options.providers.identity);
  if (named?.ok) {
    const found = lookupService(named.value, table);
    return found.ok ? ok({ adapter: found.value, ref: ref(found.value.agent) }) : found;
  }
  for (const adapter of Object.values(table)) {
    options.signal?.throwIfAborted();
    if (!adapter) {
      continue;
    }
    const detected = await catchIoFailure(platform, target.path, options.signal, (guarded) =>
      adapter.detect(guarded, ref(adapter.agent))
    );
    options.signal?.throwIfAborted();
    if (!detected.ok) {
      return detected;
    }
    if (detected.value) {
      return ok({ adapter, ref: ref(adapter.agent) });
    }
  }
  return err({ _tag: "NoAdapterAccepted", path: target.path });
}

/**
 * Reads every file of a session into one Transcript. Expected failures are values: `SessionNotFound`,
 * `CapabilityUnsupported` (the named agent has no adapter), `NoAdapterAccepted` (detection found none),
 * `UnknownFormatGeneration` and `ReadFailed`. An abort rejects with `signal.reason`; only defects throw.
 */
async function resolveTargetOrAbort(
  platform: SessionPlatform,
  target: SessionTarget,
  options: Omit<LoadTranscriptOptions, "onProgress">
): Promise<
  Result<Awaited<ReturnType<typeof resolveTarget>> extends Result<infer T, unknown> ? T : never, LoadTranscriptError>
> {
  const resolved = await resolveTarget(platform, target, options);
  if (!resolved.ok) {
    options.signal?.throwIfAborted();
  }
  return resolved;
}

async function loadFullFromAdapter(
  adapter: SessionAdapter,
  platform: SessionPlatform,
  ref: SessionRef,
  options: LoadTranscriptOptions
): Promise<Result<Transcript, SessionReadError>> {
  const transcript = await adapter.load(
    platform,
    ref,
    definedFields({ signal: options.signal, onProgress: options.onProgress })
  );
  options.signal?.throwIfAborted();
  return transcript;
}

async function withResolvedAdapter<T>(
  platform: SessionPlatform,
  target: SessionTarget,
  options: Omit<LoadTranscriptOptions, "onProgress">,
  run: (adapter: SessionAdapter, ref: SessionRef) => Promise<Result<T, SessionReadError>>
): Promise<Result<T, LoadTranscriptError>> {
  const resolved = await resolveTargetOrAbort(platform, target, options);
  if (!resolved.ok) {
    return resolved;
  }
  return run(resolved.value.adapter, resolved.value.ref);
}

export function loadTranscript(
  platform: SessionPlatform,
  target: SessionTarget,
  options: LoadTranscriptOptions
): Promise<Result<Transcript, LoadTranscriptError>> {
  return withResolvedAdapter(platform, target, options, (adapter, ref) =>
    loadFullFromAdapter(adapter, platform, ref, options)
  );
}

/**
 * Reads a session incrementally from an earlier `TranscriptCursor` when the adapter supports it, returning either an
 * `'append'` delta (newly parsed events plus updated session metadata, lanes, capabilities, and skipped records) or a
 * full `'reset'` replacement whenever earlier events changed, the source was rewritten/truncated, the cursor is
 * stale/mismatched, or the adapter has no incremental support.
 */
export function loadTranscriptIncremental(
  platform: SessionPlatform,
  target: SessionTarget,
  options: LoadTranscriptIncrementalOptions
): Promise<Result<TranscriptUpdate, LoadTranscriptError>> {
  return withResolvedAdapter<TranscriptUpdate>(platform, target, options, async (adapter, ref) => {
    if (!adapter.loadIncremental) {
      const transcript = await loadFullFromAdapter(adapter, platform, ref, options);
      if (!transcript.ok) {
        return transcript;
      }
      return ok({
        kind: "reset",
        transcript: transcript.value,
        cursor: createTranscriptCursor(adapter.agent, ref.path, ref.sessionId, undefined)
      });
    }
    const state = consumeCursorState(options.from, adapter.agent, ref.path, ref.sessionId);
    const updated = await adapter.loadIncremental(
      platform,
      ref,
      definedFields({ signal: options.signal, onProgress: options.onProgress, state })
    );
    options.signal?.throwIfAborted();
    if (!updated.ok) {
      return updated;
    }
    if (updated.value.kind === "reset") {
      const cursor = createTranscriptCursor(adapter.agent, ref.path, ref.sessionId, updated.value.state);
      return ok({ kind: "reset", transcript: updated.value.transcript, cursor });
    }
    const { state: nextState, ...appendFields } = updated.value;
    const cursor = createTranscriptCursor(adapter.agent, ref.path, ref.sessionId, nextState);
    return ok({ ...appendFields, cursor });
  });
}

// `Number.isInteger` preserves integers above `MAX_SAFE_INTEGER` (such as the generous cap in tests).
const PromptsOptionsSchema = z.object({
  limit: z.number().check(z.refine(Number.isInteger), z.gte(0)),
  maxChars: z.number().check(z.refine(Number.isInteger), z.gte(1))
});

/** The user prompts a caller asked a summary pass to collect, with the caps they carry. */
function promptsOption(options: { readonly prompts?: SessionPromptsOptions }): SessionPromptsOptions | undefined {
  const rejected = (): AgentKitError =>
    new AgentKitError(
      "invalid-prompts",
      `prompts.limit must be a non-negative integer and prompts.maxChars a positive integer, got ${JSON.stringify(options.prompts)}`
    );
  // A JS caller can pass `null`, or any other value, where the type says the option is absent.
  if (options.prompts === undefined) {
    return undefined;
  }
  const parsed = z.safeParse(PromptsOptionsSchema, options.prompts);
  if (!parsed.success) {
    throw rejected();
  }
  return parsed.data;
}

/**
 * The adapter's own summary pass when it has one, else `foldTranscript` of the loaded transcript — the same numbers
 * either way, so a cache of summaries cannot tell them apart. With `prompts`, the summary also carries the main
 * lane's user prompts: from the pass for an adapter that implements one, else from the loaded transcript, always by
 * the kit's prompt rule (`sessionPrompts`). With `requestUsage: true`, it also carries each request's billed fields
 * in transcript order, as `sessionRequestUsage` reads them from the loaded transcript; without it they stay out.
 */
export async function summarizeSession(
  platform: SessionPlatform,
  target: SessionTarget,
  options: Omit<LoadTranscriptOptions, "onProgress"> & {
    readonly prompts?: SessionPromptsOptions;
    readonly requestUsage?: boolean;
  }
): Promise<Result<SessionSummaryWithPrompts, LoadTranscriptError>> {
  const prompts = promptsOption(options);
  const resolved = await resolveTargetOrAbort(platform, target, options);
  if (!resolved.ok) {
    return resolved;
  }
  const { adapter, ref } = resolved.value;
  const signal = definedFields({ signal: options.signal });
  const asked = prompts === undefined ? signal : { ...signal, prompts };
  if (adapter.summarize) {
    const summary = await adapter.summarize(platform, ref, asked);
    options.signal?.throwIfAborted();
    if (!summary.ok) {
      return summary;
    }
    // An adapter that leaves the billed fields out (the conformance suite fails it) gives none: absent, not empty.
    const { requestUsage, ...rest } = summaryOf(summary.value);
    return ok(options.requestUsage === true && requestUsage !== undefined ? { ...rest, requestUsage } : rest);
  }
  const transcript = await adapter.load(platform, ref, signal);
  options.signal?.throwIfAborted();
  if (!transcript.ok) {
    return transcript;
  }
  const summary: SessionSummaryWithPrompts = foldTranscript(transcript.value);
  return ok({
    ...summary,
    ...definedFields({
      prompts: prompts === undefined ? undefined : sessionPrompts(transcript.value, prompts),
      requestUsage: options.requestUsage === true ? sessionRequestUsage(transcript.value) : undefined
    })
  });
}
