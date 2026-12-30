import { definedFields, err, ok } from "@rivus/agent-kit-catalog/spi";
import {
  assignSeq,
  catchIoFailure,
  createTranscript,
  discoverDirectories,
  edgeRecords,
  headRecords,
  mergeLanes,
  noteEventsTimeRange,
  readEdgesResult,
  readJsonlStream,
  readSessionJsonl,
  sessionHead,
  type JsonlRecords,
  type Lane,
  type SessionAdapter,
  type SessionHead,
  type SessionListFailure,
  type SessionPlatform,
  type SessionReadError,
  type TranscriptEvent
} from "@rivus/agent-kit-sessions/spi";
import { AGY_DISPLAY_NAME, AGY_HOME, AGY_ID, AGY_TRANSCRIPT_FULL_REL, AGY_TRANSCRIPT_REL } from "./facts.js";
import { agyConversationLocation, agyRoots, agySessionIdFromPath } from "./layout.js";
import { AGY_CAPABILITIES, createAgyTranslation } from "./sessions/events.js";
import { previewAgyRecords } from "./sessions/preview.js";
import { summarizeAgyRecords } from "./sessions/summarize.js";
import {
  agyIsSpawnedConversation,
  agyLane,
  agyTranscriptPath,
  agyUnavailableLane,
  createAgySpawnQueue,
  readAgyLaneRecords,
  type AgyChildLane
} from "./sessions/subagents.js";

// Antigravity CLI writes per-conversation JSONL step logs under
// `<home>/antigravity-cli/brain/<conversation-id>/.system_generated/logs/`: `transcript_full.jsonl` keeps complete
// content and `transcript.jsonl` truncates long fields. Discovery prefers `transcript_full.jsonl` when present and
// falls back to `transcript.jsonl` so each conversation yields one session.
//
// A subagent is a conversation of its own under the same brain root: the parent's `invoke_subagent` tool result names
// its conversation id, and its own transcript starts with the message that spawned it. Discovery lists no such
// conversation as a session; load attaches each one the root's records spawned as a lane after the root lane, then
// the lanes they spawned, in that order.

/** One subagent conversation's transcript: its path and records, or neither when the transcript did not read. */
async function readAgyChild(
  platform: SessionPlatform,
  lane: AgyChildLane,
  brainRoot: string | undefined,
  signal: AbortSignal | undefined
): Promise<{ path: string; records: JsonlRecords } | undefined> {
  const path =
    brainRoot === undefined
      ? undefined
      : await agyTranscriptPath(platform, `${brainRoot}/${lane.conversationId}`, signal);
  if (path === undefined) {
    return undefined;
  }
  const read = await readAgyLaneRecords(platform, path, signal);
  return read.ok ? { path, records: read.value } : undefined;
}

/**
 * The session of the conversation in `dir`: none for a conversation that is no session of its own, the failure item
 * of a transcript that cannot be read — listing goes on, as `discoverSessions` does — and the head otherwise.
 */
async function* readAgyConversation(
  platform: SessionPlatform,
  dir: string,
  conversation: string,
  signal: AbortSignal | undefined
): AsyncGenerator<SessionHead | SessionListFailure, void, undefined> {
  const fullPath = `${dir}/${AGY_TRANSCRIPT_FULL_REL}`;
  const compactPath = `${dir}/${AGY_TRANSCRIPT_REL}`;
  const full = await readEdgesResult(platform, fullPath, signal);
  if (!full.ok) {
    yield { ref: { agent: AGY_ID, path: fullPath }, error: full.error };
    return;
  }
  const path = full.value !== undefined ? fullPath : compactPath;
  let edges = full.value;
  if (edges === undefined) {
    const compact = await readEdgesResult(platform, compactPath, signal);
    if (!compact.ok) {
      yield { ref: { agent: AGY_ID, path: compactPath }, error: compact.error };
      return;
    }
    edges = compact.value;
  }
  if (edges === undefined) {
    return;
  }
  const head = headRecords(edges);
  if (agyIsSpawnedConversation(head[0], conversation)) {
    return;
  }
  const preview = edges.whole
    ? previewAgyRecords(head)
    : {
        ...previewAgyRecords(edgeRecords(edges), { allowFirstPrompt: false }),
        ...definedFields({ firstPrompt: previewAgyRecords(head).firstPrompt })
      };
  yield sessionHead(definedFields({ agent: AGY_ID, path, sessionId: conversation }), preview, {
    sizeBytes: edges.size,
    mtimeMs: edges.mtimeMs
  });
}

export const agySessionAdapter: SessionAdapter = {
  specificationVersion: "sessions-v1",
  agent: AGY_ID,
  displayName: AGY_DISPLAY_NAME,
  capabilities: AGY_CAPABILITIES,
  home: AGY_HOME,
  roots: agyRoots,
  async *discover(platform, root, options = {}) {
    yield* discoverDirectories(platform, AGY_ID, root, options, (entry) =>
      readAgyConversation(platform, `${root}/${entry.name}`, entry.name, options.signal)
    );
  },
  async detect(platform, ref) {
    const info = await platform.fs.stat(ref.path, { followSymlinks: true });
    const normalized = ref.path.replaceAll("\\", "/");
    return (
      info?.kind === "file" &&
      (normalized.endsWith(`/${AGY_TRANSCRIPT_FULL_REL}`) || normalized.endsWith(`/${AGY_TRANSCRIPT_REL}`))
    );
  },
  async load(platform, ref, options = {}) {
    const file = await readSessionJsonl(platform, ref.path, options);
    if (!file.ok) {
      return file;
    }
    const rootId = ref.sessionId ?? agySessionIdFromPath(ref.path);
    const sessionTimeRange: { startedAt?: number; lastAt?: number } = {};
    const translation = createAgyTranslation({ retain: true });
    for (const record of file.value.records) {
      translation.step(record);
    }
    noteEventsTimeRange(sessionTimeRange, translation.events);
    const lanes: Lane[] = [{ id: AGY_ID }];
    const laneEvents: TranscriptEvent[][] = [translation.events];
    const skipped = [...file.value.skipped];
    const brainRoot = agyConversationLocation(ref.path)?.brainRoot;
    const queue = createAgySpawnQueue(rootId);
    queue.enqueue(translation.spawns, AGY_ID);
    for (let lane = queue.next(); lane !== undefined; lane = queue.next()) {
      options.signal?.throwIfAborted();
      // A subagent whose transcript is missing or could not be read is a lane without events, so the parent's
      // record of it stays visible; the parent's transcript still loads.
      const child = await readAgyChild(platform, lane, brainRoot, options.signal);
      if (child === undefined) {
        lanes.push(agyUnavailableLane(lane));
        continue;
      }
      const childTranslation = createAgyTranslation({ retain: true, laneId: lane.conversationId });
      for (const record of child.records.records) {
        childTranslation.step(record);
      }
      noteEventsTimeRange(sessionTimeRange, childTranslation.events);
      const childParsed = childTranslation.finish({ id: lane.conversationId }, []);
      laneEvents.push(childTranslation.events);
      skipped.push(...child.records.skipped, ...childParsed.skipped);
      lanes.push(agyLane(lane));
      queue.enqueue(childTranslation.spawns, lane.conversationId);
    }

    const parsed = translation.finish(
      definedFields({ id: rootId, startedAt: sessionTimeRange.startedAt, endedAt: sessionTimeRange.lastAt }),
      lanes
    );
    // Merge finalized per-lane events chronologically without reordering any lane, matching summarizeAgyRecords.
    const events = mergeLanes(laneEvents);
    assignSeq(events);
    options.signal?.throwIfAborted();
    return ok(
      createTranscript(AGY_ID, AGY_CAPABILITIES, {
        ...parsed,
        events,
        agents: lanes,
        skipped: [...skipped, ...parsed.skipped]
      })
    );
  },
  summarize: (platform, ref, options = {}) =>
    catchIoFailure(platform, ref.path, options.signal, (guarded) =>
      summarizeAgyRecords({
        platform: guarded,
        records: readJsonlStream(guarded, ref.path, definedFields({ signal: options.signal })),
        rootId: ref.sessionId ?? agySessionIdFromPath(ref.path),
        brainRoot: agyConversationLocation(ref.path)?.brainRoot,
        signal: options.signal,
        prompts: options.prompts
      })
    ).then((outcome) => (outcome.ok ? outcome.value : err(outcome.error as SessionReadError)))
};
