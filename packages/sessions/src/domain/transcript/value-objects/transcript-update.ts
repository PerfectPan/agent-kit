import type { CodingAgentId } from "@rivus/agent-kit-catalog/public";

import type { SkippedRecord } from "./source-pointer.js";
import type { TranscriptEvent } from "./transcript-event.js";
import type { Capability, Lane, Transcript, TranscriptSession } from "./transcript.js";

/**
 * Opaque handle returned by `loadTranscriptIncremental`. Pass it back to the next call on the same session to
 * advance from the last read position instead of re-reading or re-decompressing prior content.
 */
export interface TranscriptCursor {
  readonly agent: CodingAgentId;
  readonly path: string;
}

/** Common payload carried by both adapter-level and public incremental append updates. */
export interface TranscriptAppendBase {
  readonly kind: "append";
  readonly agent: CodingAgentId;
  readonly agentVersion?: string;
  readonly session: TranscriptSession;
  readonly capabilities: Capability[];
  readonly agents: Lane[];
  /** Newly parsed events in transcript order, continuing immediately after the previous transcript's last `seq`. */
  readonly events: TranscriptEvent[];
  /** Updated skipped records across the session, in transcript order. */
  readonly skipped: SkippedRecord[];
}

/**
 * Incremental delta produced when an adapter safely advances from the previous cursor without modifying any
 * previously emitted event.
 */
export interface TranscriptAppend extends TranscriptAppendBase {
  readonly cursor: TranscriptCursor;
}

/**
 * Full replacement produced on the initial read, when the adapter has no incremental support, or whenever prior
 * events changed or incremental resume is unsafe (truncation, rewrite, compaction shadowing, or reordering).
 */
export interface TranscriptReset {
  readonly kind: "reset";
  readonly transcript: Transcript;
  readonly cursor: TranscriptCursor;
}

/** Result of one `loadTranscriptIncremental` step: either a tail append delta or a full transcript replacement. */
export type TranscriptUpdate = TranscriptAppend | TranscriptReset;
