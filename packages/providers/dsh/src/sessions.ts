import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  type Lane,
  type LoadOptions,
  MAIN_LANE_ID,
  type SessionAdapter,
  type SessionHead,
  type SessionListError,
  type SessionListFailure,
  type SessionPlatform,
  type SessionPromptsOptions,
  type SessionReadError,
  type SessionRef,
  type Transcript,
  type TranscriptEvent,
  createTranscript,
  EDGE_BYTES,
  finalizeTranscriptEvents,
  readBytes,
  readFailed,
  rootFailure,
  SESSION_TITLE_MAX,
  unknownFormatGeneration,
  walkFiles
} from "@rivus/agent-kit-sessions/spi";

import { DSH_DISPLAY_NAME, DSH_ID } from "./facts.js";
import {
  DSH_SESSION_FILES,
  dshIsCompressed,
  dshRoots,
  dshSessionIdOf,
  latestGenerationKeeper,
  resolveDshChildPath
} from "./layout.js";
import { type DshSubagentCatalogValue, dshEventOf, isDshSessionHeader } from "./records.js";
import { readDshHead } from "./records/zstd.js";
import {
  DSH_CAPABILITIES,
  createDshTranslation,
  dshCapabilities,
  dshInheritedSeedEndIndex
} from "./sessions/events.js";
import { previewDshText } from "./sessions/preview.js";
import {
  appendAll,
  mergeLaneEvents,
  readDshRecords,
  runDshRecords,
  summarizeDsh,
  undecodable
} from "./sessions/summarize.js";

function failure(path: string, error: SessionListError): SessionListFailure {
  return { ref: { agent: DSH_ID, path }, error };
}

function headOf(
  path: string,
  preview: ReturnType<typeof previewDshText>,
  file: { size: number; mtimeMs: number }
): SessionHead {
  const title = preview.title ?? preview.firstPrompt;
  return definedFields({
    ref: definedFields({
      agent: DSH_ID,
      path,
      sessionId: preview.sessionId
    }),
    lastActiveAt: preview.lastAt ?? file.mtimeMs,
    sizeBytes: file.size,
    title: title?.slice(0, SESSION_TITLE_MAX),
    cwd: preview.cwd,
    startedAt: preview.startedAt,
    firstPrompt: preview.firstPrompt
  });
}

async function readPlainTailLastAt(
  platform: SessionPlatform,
  path: string,
  size: number,
  signal: AbortSignal | undefined
): Promise<number | undefined> {
  const tail = await readBytes(platform, path, { start: size - EDGE_BYTES, end: size }, { signal });
  const last = new TextDecoder()
    .decode(tail)
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .at(-1);
  if (last === undefined) {
    return undefined;
  }
  try {
    return dshEventOf(JSON.parse(last) as unknown)?.time;
  } catch {
    // A cut first line of the tail is not a record; the head still describes the session.
    return undefined;
  }
}

/**
 * Discovery reads the frames in each file's first 64 KB, then previews the decoded prefix. It never reads a whole
 * log, so a large session costs one head slice.
 */
async function* discoverDsh(
  platform: SessionPlatform,
  root: string,
  options: { signal?: AbortSignal; onTotal?: (files: number) => void } = {}
): AsyncGenerator<SessionHead | SessionListFailure, void, undefined> {
  const missing = await rootFailure(platform, root, options.signal);
  if (missing !== undefined) {
    yield failure(root, missing);
    return;
  }
  const failures: SessionListFailure[] = [];
  let paths: string[];
  try {
    paths = await walkFiles(
      platform,
      root,
      DSH_SESSION_FILES,
      definedFields({
        signal: options.signal,
        onError: (dir: string, error: unknown) => failures.push(failure(dir, readFailed(dir, String(error), error)))
      })
    );
  } catch (error) {
    options.signal?.throwIfAborted();
    yield failure(root, readFailed(root, String(error), error));
    return;
  }
  for (const item of failures) {
    yield item;
  }
  // After a format migration both generations stay in the `<id>` directory, so only the newest generation lists:
  // the selection `latestGenerationKeeper` makes, shared with the usage decoder, so a file discovery previews is one
  // `load` can open. A directory that holds only an older generation still lists it, and `load` reports
  // `UnknownFormatGeneration` for it.
  const keep = latestGenerationKeeper();
  const listed = new Set(paths);
  paths = paths.filter((path) => keep(path, listed));
  options.onTotal?.(paths.length);
  for (const path of paths) {
    options.signal?.throwIfAborted();
    try {
      const stat = await platform.fs.stat(path, { followSymlinks: true });
      if (stat?.kind !== "file") {
        continue;
      }
      const head = await readDshHead(platform, path, stat.size, { signal: options.signal });
      if (head === undefined || "undecodable" in head) {
        yield failure(
          path,
          head === undefined
            ? readFailed(path, "the session file could not be decoded")
            : undecodable(path, head.undecodable)
        );
        continue;
      }
      // A compressed head that holds no complete frame, or whose decoded prefix exceeds the preview budget, has
      // nothing to preview: the head keeps the file's mtime as its last activity, like a compressed tail does.
      const preview = previewDshText("text" in head ? head.text : "");
      // Local subagent sessions are attached as lanes on their parent transcript, so hide them from the top-level list
      // while keeping standalone manual forks (which carry `parentSession` without `origin: "subagent"`) visible.
      if (preview.origin === "subagent") {
        continue;
      }
      // A plain log's tail holds its last activity; the head alone would report only the start. A compressed tail is
      // not a frame boundary, so a compressed log keeps the file's mtime as its last activity.
      if (!dshIsCompressed(path) && stat.size > EDGE_BYTES) {
        const time = await readPlainTailLastAt(platform, path, stat.size, options.signal);
        if (time !== undefined) {
          preview.lastAt = preview.lastAt === undefined ? time : Math.max(preview.lastAt, time);
        }
      }
      yield headOf(path, preview, stat);
    } catch (error) {
      options.signal?.throwIfAborted();
      yield failure(path, readFailed(path, String(error), error));
    }
  }
}

function unavailableLane(entry: DshSubagentCatalogValue, parentId: string): Lane {
  return definedFields({
    id: entry.childId,
    parentId,
    title: entry.label,
    unavailable: true as const
  });
}

async function loadDsh(
  platform: SessionPlatform,
  ref: SessionRef,
  options: LoadOptions = {}
): Promise<Result<Transcript, SessionReadError>> {
  const split = await readDshRecords(platform, ref, options.signal);
  if (!split.ok) {
    return split;
  }
  const { records, skipped } = split.value;
  if (records.length === 0) {
    return err(unknownFormatGeneration(DSH_ID, { file: ref.path, offset: 0, length: 0, line: 1 }));
  }
  const translation = createDshTranslation(
    definedFields({
      retain: true,
      sessionId: ref.sessionId,
      inheritedSeedEndIndex: dshInheritedSeedEndIndex(records)
    })
  );
  const ran = runDshRecords(records, translation);
  if (!ran.ok) {
    return ran;
  }
  const parsed = translation.finish();
  appendAll(parsed.skipped, skipped);

  const visited = new Set<string>([parsed.session.id, dshSessionIdOf(ref.path)]);
  const eventGroups: (readonly TranscriptEvent[])[] = [parsed.events];

  async function attachChildren(
    parentPath: string,
    parentLaneId: string,
    entries: readonly DshSubagentCatalogValue[]
  ): Promise<void> {
    for (const entry of entries) {
      options.signal?.throwIfAborted();
      if (entry.mode === "external" || visited.has(entry.childId)) {
        continue;
      }
      visited.add(entry.childId);
      const childPath = await resolveDshChildPath(platform, parentPath, entry.childId, options.signal);
      if (childPath === undefined) {
        parsed.agents.push(unavailableLane(entry, parentLaneId));
        continue;
      }
      const childSplit = await readDshRecords(
        platform,
        { agent: DSH_ID, path: childPath, sessionId: entry.childId },
        options.signal
      );
      if (!childSplit.ok || childSplit.value.records.length === 0) {
        parsed.agents.push(unavailableLane(entry, parentLaneId));
        continue;
      }
      const childTranslation = createDshTranslation({
        retain: true,
        sessionId: entry.childId,
        agentId: entry.childId,
        inheritedSeedEndIndex: dshInheritedSeedEndIndex(childSplit.value.records),
        stripInheritedSeed: true
      });
      const childRan = runDshRecords(childSplit.value.records, childTranslation);
      if (!childRan.ok) {
        parsed.agents.push(unavailableLane(entry, parentLaneId));
        continue;
      }
      const childParsed = childTranslation.finish();
      parsed.agents.push(
        definedFields({
          id: entry.childId,
          parentId: parentLaneId,
          title: entry.label,
          systemPrompt: childTranslation.systemPrompt()
        })
      );
      eventGroups.push(childParsed.events);
      appendAll(parsed.skipped, childParsed.skipped);
      appendAll(parsed.skipped, childSplit.value.skipped);
      await attachChildren(childPath, entry.childId, childTranslation.subagents());
    }
  }

  await attachChildren(ref.path, MAIN_LANE_ID, translation.subagents());

  if (eventGroups.length > 1) {
    const merged = mergeLaneEvents(eventGroups);
    finalizeTranscriptEvents(merged);
    parsed.events = merged;
    const lastEvent = merged.at(-1);
    if (lastEvent !== undefined) {
      parsed.session.endedAt =
        parsed.session.endedAt === undefined ? lastEvent.ts : Math.max(parsed.session.endedAt, lastEvent.ts);
    }
  }

  return ok(createTranscript(DSH_ID, dshCapabilities(parsed), parsed));
}

async function detectDsh(platform: SessionPlatform, ref: SessionRef): Promise<boolean> {
  if (!ref.path.includes("session")) {
    return false;
  }
  let head: Awaited<ReturnType<typeof readDshHead>>;
  try {
    head = await readDshHead(platform, ref.path, Number.MAX_SAFE_INTEGER);
  } catch {
    return false;
  }
  if (head === undefined || "undecodable" in head) {
    return false;
  }
  if (!("text" in head)) {
    // A compressed session whose first frame spans past the head cap decodes no text, but the file name pattern
    // and the zstd frame magic identify it; decoding the whole file would cost a read detection does not need.
    return true;
  }
  const line = head.text.split("\n").find((candidate) => candidate.trim().length > 0);
  if (line === undefined) {
    return false;
  }
  try {
    return isDshSessionHeader(JSON.parse(line) as unknown);
  } catch {
    return false;
  }
}

/**
 * DeepSeek Harness stores one append-only, optionally Zstandard-compressed JSONL log per session under
 * `<home>/sessions/<encoded cwd>/<id>/session.v4.jsonl.zstd`. Each row is a session event; the header is v4.
 */
export const dshSessionAdapter: SessionAdapter = {
  specificationVersion: "sessions-v1",
  agent: DSH_ID,
  displayName: DSH_DISPLAY_NAME,
  capabilities: DSH_CAPABILITIES,
  roots: dshRoots,
  discover: discoverDsh,
  detect: detectDsh,
  load: loadDsh,
  summarize: (platform, ref, options = {}) =>
    summarizeDsh(platform, ref, options.signal, options.prompts as SessionPromptsOptions | undefined)
};
