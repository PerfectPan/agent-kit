import { AgentKitError, definedFields } from "@rivus/agent-kit-catalog/public";

import type { Transcript } from "../value-objects/transcript.js";
import type { TranscriptUpdate } from "../value-objects/transcript-update.js";

/**
 * Folds a `TranscriptUpdate` onto the caller's current `Transcript`. A `'reset'` update replaces the transcript
 * wholesale; an `'append'` update appends the new events and replaces the updated session metadata, lanes,
 * capabilities, and skipped records.
 */
export function applyTranscriptUpdate(current: Transcript | undefined, update: TranscriptUpdate): Transcript {
  if (update.kind === "reset") {
    return update.transcript;
  }
  if (current === undefined) {
    throw new AgentKitError("invalid-cursor", "Cannot apply an incremental append update without a base transcript");
  }
  return definedFields({
    agent: update.agent,
    agentVersion: update.agentVersion,
    session: update.session,
    capabilities: [...update.capabilities],
    agents: [...update.agents],
    events: [...current.events, ...update.events],
    skipped: [...update.skipped]
  });
}
