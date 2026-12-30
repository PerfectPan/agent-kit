import { CODEX_ID, CODEX_DISPLAY_NAME } from "./facts.js";
import { definedFields, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import { CODEX_SESSION_FILES, codexRoots, looksLikeCodexSession } from "./layout.js";
import { previewCodexRecords } from "./sessions/preview.js";
import { CODEX_CAPABILITIES, codexCapabilities, translateCodexRecords } from "./sessions/events.js";
import { loadCodexIncremental } from "./sessions/incremental.js";
import { summarizeCodexRecords } from "./sessions/summarize.js";
import {
  type FileEdges,
  type SessionPreview,
  type SessionRef,
  createTranscript,
  discoverSessions,
  headRecords,
  mergeByTime,
  type TimedRecord,
  type Transcript,
  timedRecord,
  readEdges,
  catchSessionRead,
  readJsonlStream,
  readSessionJsonl,
  type LoadOptions,
  type SessionAdapter,
  type SessionPlatform,
  type SessionReadError
} from "@rivus/agent-kit-sessions/spi";

const AGENT = CODEX_ID;

function previewCodexEdges(records: readonly Record<string, unknown>[], edges: FileEdges): SessionPreview {
  if (edges.whole) {
    return previewCodexRecords(records);
  }
  const full = previewCodexRecords(records, { allowFirstPrompt: false });
  const head = previewCodexRecords(headRecords(edges));
  return {
    ...full,
    ...definedFields({ firstPrompt: head.firstPrompt })
  };
}

async function loadCodex(
  platform: SessionPlatform,
  ref: SessionRef,
  options: LoadOptions = {}
): Promise<Result<Transcript, SessionReadError>> {
  const read = await readSessionJsonl(platform, ref.path, options);
  if (!read.ok) {
    return read;
  }
  const { records, skipped } = read.value;
  const translated = translateCodexRecords(mergeByTime([records.map(timedRecord)]), {
    sessionId: ref.sessionId,
    path: ref.path
  });
  if (!translated.ok) {
    return translated;
  }
  const parsed = translated.value;
  parsed.skipped.push(...skipped);
  options.signal?.throwIfAborted();
  return ok(createTranscript(AGENT, codexCapabilities(parsed.session, parsed.events), parsed));
}

/** The rollout's records in file order with their own times, one at a time; a read stops when the loop leaves. */
function timedLines(
  platform: SessionPlatform,
  file: string,
  signal: AbortSignal | undefined
): AsyncGenerator<TimedRecord, void, undefined> {
  return (async function* () {
    for await (const record of readJsonlStream(platform, file, { signal })) {
      yield timedRecord(record);
    }
  })();
}

export const codexSessionAdapter: SessionAdapter = {
  specificationVersion: "sessions-v1",
  agent: AGENT,
  displayName: CODEX_DISPLAY_NAME,
  capabilities: CODEX_CAPABILITIES,
  roots: codexRoots,
  discover: (platform, root, options = {}) =>
    discoverSessions(platform, AGENT, root, {
      ...options,
      files: CODEX_SESSION_FILES,
      preview: previewCodexEdges
    }),
  async detect(platform, ref) {
    if (looksLikeCodexSession(ref.path, undefined)) {
      return true;
    }
    // A head in another format is `false`; an IO error must reach the caller's `catchIoFailure`.
    return looksLikeCodexSession(ref.path, (await readEdges(platform, ref.path))?.head);
  },
  load: loadCodex,
  loadIncremental: loadCodexIncremental,
  summarize: (platform, ref, options = {}) =>
    catchSessionRead(platform, ref.path, options.signal, (guarded) =>
      summarizeCodexRecords(
        () => timedLines(guarded, ref.path, options.signal),
        options.prompts === undefined ? {} : { prompts: options.prompts }
      )
    )
};

export { CODEX_CAPABILITIES, translateCodexRecords, type CodexTranslateOptions } from "./sessions/events.js";
