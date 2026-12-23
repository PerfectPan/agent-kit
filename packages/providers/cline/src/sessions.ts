import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  assignSeq,
  basenamePath,
  createTranscript,
  detectEventCapabilities,
  dirnamePath,
  discoverDirectories,
  listSubdirectory,
  markOrphanToolResults,
  mergeByTime,
  parseJson,
  readEdgesResult,
  readProgress,
  sessionHead,
  skipRecord,
  timeOf,
  type ParsedTranscript,
  type SessionAdapter,
  type SessionHead,
  type SessionListFailure,
  type SessionPlatform,
  type SessionPreview,
  type SessionReadError,
  type TranscriptEvent
} from "@rivus/agent-kit-sessions/spi";
import { CLINE_DISPLAY_NAME, CLINE_ID } from "./facts.js";
import { CLINE_SESSION_HOME, clineManifestPath, clineRoots, isClineMain } from "./layout.js";
import {
  clineManifestOf,
  clineMessageOf,
  clineSnapshotOf,
  clineText,
  type ClineManifest,
  type ClineSnapshot
} from "./records.js";
import { importedClineHistory, inheritedClineIds } from "./records/accounting.js";
import { readClineManifest, readClineSnapshot, type ClineFile } from "./records/read.js";
import { CLINE_CAPABILITIES, translateClineFile } from "./sessions/events.js";

const json = parseJson;

type ClineMessage = NonNullable<ReturnType<typeof clineMessageOf>>;

function isVisibleUserPrompt(message: ClineMessage | undefined): message is ClineMessage {
  return (
    message?.role === "user" &&
    !message.metadata?.displayOnly &&
    message.metadata?.displayRole !== "system" &&
    message.metadata?.kind !== "compaction" &&
    message.metadata?.kind !== "compaction_summary" &&
    Boolean(clineText(message)?.trim())
  );
}

function buildClinePreview(manifest: ClineManifest | undefined, snapshot: ClineSnapshot | undefined): SessionPreview {
  const messages = snapshot?.messages.map(clineMessageOf);
  const first = messages?.find(isVisibleUserPrompt);
  const firstTimestamp = messages?.find((message) => message?.ts !== undefined)?.ts;
  return definedFields({
    title: manifest?.metadata?.title,
    firstPrompt: manifest?.prompt || (first === undefined ? undefined : clineText(first)),
    cwd: manifest?.cwd ?? manifest?.workspace_root,
    startedAt: timeOf(manifest?.started_at) ?? firstTimestamp,
    lastAt: timeOf(snapshot?.updated_at) ?? timeOf(manifest?.ended_at)
  });
}

async function readClineChildFiles(
  platform: SessionPlatform,
  refPath: string,
  parentSessionId: string,
  signal: AbortSignal | undefined,
  progress: ReturnType<typeof readProgress>
): Promise<Result<ClineFile[], SessionReadError>> {
  const directory = dirnamePath(refPath);
  const children = await listSubdirectory(platform, directory, signal);
  if (!children.ok) {
    return err(children.error._tag === "RootMissing" ? { _tag: "SessionNotFound", path: directory } : children.error);
  }
  const mainName = basenamePath(refPath);
  const files: ClineFile[] = [];
  for (const entry of children.value) {
    if (entry.kind !== "file" || !entry.name.endsWith(".messages.json") || entry.name === mainName) {
      continue;
    }
    const child = await readClineSnapshot(platform, `${directory}/${entry.name}`, signal, progress);
    if (!child.ok) {
      return child;
    }
    const originParent = child.value.snapshot.origin?.parentThreadId;
    if (child.value.snapshot.agent !== "lead" && (originParent === undefined || originParent === parentSessionId)) {
      files.push(child.value);
    }
  }
  return ok(files);
}

function buildClineTranscript(
  main: ClineFile,
  files: readonly ClineFile[],
  metadata: ClineManifest | undefined,
  inherited: ReadonlySet<string>
): ParsedTranscript {
  const snapshot = main.snapshot;
  const parsed: ParsedTranscript = {
    session: definedFields({
      id: snapshot.sessionId,
      title: metadata?.metadata?.title ?? metadata?.prompt,
      cwd: metadata?.cwd ?? metadata?.workspace_root,
      startedAt: timeOf(metadata?.started_at),
      endedAt: timeOf(metadata?.ended_at),
      systemPrompt: snapshot.system_prompt
    }),
    agentVersion: snapshot.origin?.version,
    agents: [definedFields({ id: CLINE_ID, systemPrompt: snapshot.system_prompt })],
    events: [],
    skipped: []
  };
  const seen = new Set<string>();
  const groups = [
    translateClineFile(main, CLINE_ID, parsed, seen, inherited, importedClineHistory(snapshot, metadata))
  ];
  const sortedChildren = files
    .slice(1)
    .toSorted((a, b) => (timeOf(a.snapshot.updated_at) ?? 0) - (timeOf(b.snapshot.updated_at) ?? 0));
  for (const child of sortedChildren) {
    const laneId = child.snapshot.sessionId;
    if (parsed.agents.some((lane) => lane.id === laneId)) {
      skipRecord(parsed.skipped, child.record, "Duplicate lane snapshot");
      continue;
    }
    parsed.agents.push(
      definedFields({
        id: laneId,
        parentId: CLINE_ID,
        title: child.snapshot.origin?.subagent,
        systemPrompt: child.snapshot.system_prompt
      })
    );
    groups.push(
      translateClineFile(child, laneId, parsed, seen, inherited, importedClineHistory(child.snapshot, metadata))
    );
  }
  parsed.events = mergeByTime(
    groups.map((events) =>
      events.map((event) => ({
        record: { ...event.source, value: event },
        time: event.ts
      }))
    )
  ).map(({ record }) => record.value as TranscriptEvent);
  markOrphanToolResults(parsed.events);
  assignSeq(parsed.events);
  return parsed;
}

async function* discoverMain(
  platform: SessionPlatform,
  directory: string,
  signal: AbortSignal | undefined
): AsyncGenerator<SessionHead | SessionListFailure> {
  const id = basenamePath(directory);
  const path = `${directory}/${id}.messages.json`;
  const ref = { agent: CLINE_ID, path, sessionId: id };
  const edges = await readEdgesResult(platform, path, signal);
  if (!edges.ok) {
    yield { ref, error: edges.error };
    return;
  }
  if (edges.value === undefined) {
    return;
  }
  const manifestEdges = await readEdgesResult(platform, clineManifestPath(path), signal);
  if (!manifestEdges.ok) {
    yield { ref, error: manifestEdges.error };
    return;
  }
  const manifest = manifestEdges.value?.whole ? clineManifestOf(json(manifestEdges.value.head)) : undefined;
  const snapshot = edges.value.whole ? clineSnapshotOf(json(edges.value.head)) : undefined;
  const preview = buildClinePreview(manifest, snapshot);
  yield sessionHead(ref, preview, { sizeBytes: edges.value.size, mtimeMs: edges.value.mtimeMs });
}

export const clineSessionAdapter: SessionAdapter = {
  specificationVersion: "sessions-v1",
  agent: CLINE_ID,
  displayName: CLINE_DISPLAY_NAME,
  home: CLINE_SESSION_HOME,
  capabilities: CLINE_CAPABILITIES,
  roots: clineRoots,
  async *discover(platform, root, options = {}) {
    const heads: (SessionHead | SessionListFailure)[] = [];
    for await (const head of discoverDirectories(platform, CLINE_ID, root, options, (entry) =>
      discoverMain(platform, `${root}/${entry.name}`, options.signal)
    )) {
      heads.push(head);
    }
    options.onTotal?.(heads.filter((head) => !("error" in head)).length);
    for (const head of heads) {
      options.signal?.throwIfAborted();
      yield head;
    }
  },
  async detect(platform, ref) {
    if (!isClineMain(ref.path)) {
      return false;
    }
    const read = await readEdgesResult(platform, ref.path, undefined);
    if (!read.ok || read.value === undefined) {
      return false;
    }
    if (read.value.whole) {
      return clineSnapshotOf(json(read.value.head))?.version === 1;
    }
    const edges = await readEdgesResult(platform, clineManifestPath(ref.path), undefined);
    return edges.ok && edges.value?.whole === true && clineManifestOf(json(edges.value.head)) !== undefined;
  },
  async load(platform, ref, options = {}) {
    const progress = readProgress(options.onProgress);
    const main = await readClineSnapshot(platform, ref.path, options.signal, progress);
    if (!main.ok) {
      return main;
    }
    const manifest = await readClineManifest(platform, clineManifestPath(ref.path), options.signal, progress);
    if (!manifest.ok) {
      return manifest;
    }
    const inherited = await inheritedClineIds(platform, ref.path, manifest.value, options.signal);
    if (!inherited.ok) {
      return inherited;
    }
    const files: ClineFile[] = [main.value];
    if (isClineMain(ref.path)) {
      const children = await readClineChildFiles(
        platform,
        ref.path,
        main.value.snapshot.sessionId,
        options.signal,
        progress
      );
      if (!children.ok) {
        return children;
      }
      files.push(...children.value);
    }
    const parsed = buildClineTranscript(main.value, files, manifest.value, inherited.value);
    const capabilities = detectEventCapabilities(parsed.events);
    if (files.some((file) => file.snapshot.system_prompt)) {
      capabilities.push("systemPrompt");
    }
    if (parsed.agents.length > 1) {
      capabilities.push("subagents");
    }
    options.signal?.throwIfAborted();
    return ok(createTranscript(CLINE_ID, capabilities, parsed));
  }
};
