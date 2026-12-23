import { loadTranscript as contextLoadTranscript } from "@rivus/agent-kit-sessions/public";
import { loadTranscriptIncremental as contextLoadTranscriptIncremental } from "@rivus/agent-kit-sessions/public";
import { summarizeSession as contextSummarizeSession } from "@rivus/agent-kit-sessions/public";
import { sessionsTable } from "./providers/sessions.js";
import { identityTable } from "./providers/identity.js";
import type { Provider, ProviderOptions } from "./providers/types.js";

export { applyTranscriptUpdate, SESSION_SUMMARY_VERSION } from "@rivus/agent-kit-sessions/public";
export type {
  Capability,
  Lane,
  LoadTranscriptError,
  PromptSnapshotPayload,
  SessionRequestUsage,
  SessionSummary,
  SessionTarget,
  SourcePointer,
  Transcript,
  TranscriptAppend,
  TranscriptCursor,
  TranscriptEvent,
  TranscriptEventKind,
  TranscriptEventOf,
  TranscriptEventPayloads,
  TranscriptReset,
  TranscriptSession,
  TranscriptUpdate
} from "@rivus/agent-kit-sessions/public";

type LoadTranscriptOptions = ProviderOptions<Parameters<typeof contextLoadTranscript>[2]>;
type LoadTranscriptIncrementalOptions = ProviderOptions<Parameters<typeof contextLoadTranscriptIncremental>[2]>;

type SessionProviders = {
  sessions: ReturnType<typeof sessionsTable>;
  identity: ReturnType<typeof identityTable>;
};

function resolveSessionOptions<T extends { readonly providers?: readonly Provider[] }>(
  options: T
): Omit<T, "providers"> & { providers: SessionProviders } {
  return {
    ...options,
    providers: { sessions: sessionsTable(options.providers), identity: identityTable(options.providers) }
  };
}

export function loadTranscript(
  platform: Parameters<typeof contextLoadTranscript>[0],
  target: Parameters<typeof contextLoadTranscript>[1],
  options: LoadTranscriptOptions = {}
): ReturnType<typeof contextLoadTranscript> {
  return contextLoadTranscript(platform, target, resolveSessionOptions(options));
}

export function loadTranscriptIncremental(
  platform: Parameters<typeof contextLoadTranscriptIncremental>[0],
  target: Parameters<typeof contextLoadTranscriptIncremental>[1],
  options: LoadTranscriptIncrementalOptions = {}
): ReturnType<typeof contextLoadTranscriptIncremental> {
  return contextLoadTranscriptIncremental(platform, target, resolveSessionOptions(options));
}

export function summarizeSession(
  platform: Parameters<typeof contextSummarizeSession>[0],
  target: Parameters<typeof contextSummarizeSession>[1],
  options: ProviderOptions<Parameters<typeof contextSummarizeSession>[2]> = {}
): ReturnType<typeof contextSummarizeSession> {
  return contextSummarizeSession(platform, target, resolveSessionOptions(options));
}
