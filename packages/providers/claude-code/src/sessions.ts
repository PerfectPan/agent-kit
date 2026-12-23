import { CLAUDE_CODE_ID, CLAUDE_CODE_DISPLAY_NAME, CLAUDE_CODE_SESSION_SUFFIX } from "./facts.js";
import { definedFields, ok, type Result } from "@rivus/agent-kit-catalog/spi";

import {
  CLAUDE_CODE_SESSION_FILES,
  CLAUDE_CODE_SUBAGENT_DEPTH,
  claudeCodeAgentIdFromFile,
  claudeCodeAgentIdOfRecord,
  claudeCodeAgentMeta,
  type ClaudeCodeAgentMeta,
  claudeCodeMetaPath,
  claudeCodeRoots,
  claudeCodeSubagentDir,
  claudeCodeSubagentFile,
  looksLikeClaudeCodeSession
} from "./layout.js";
import { previewClaudeCodeRecords } from "./sessions/preview.js";
import {
  CLAUDE_CODE_CAPABILITIES,
  type ClaudeCodeTranslateOptions,
  claudeCodeCapabilities,
  translateClaudeCodeRecords
} from "./sessions/events.js";
import { loadClaudeCodeIncremental } from "./sessions/incremental.js";
import { summarizeClaudeCodeRecords } from "./sessions/summarize.js";
import type { SessionPromptsOptions, SessionRef, SessionSummaryWithPrompts } from "@rivus/agent-kit-sessions/spi";
import {
  catchIoFailure,
  catchSessionRead,
  createTranscript,
  discoverSessions,
  EDGE_BYTES,
  mergeByTime,
  mergeByTimeStream,
  readBytes,
  readJsonlRecords,
  readJsonlStream,
  readLines,
  type ReadProgress,
  readProgress,
  type SkippedRecord,
  type SourcedRecord,
  type TimedRecord,
  timedRecord,
  type Transcript,
  walkFiles
} from "@rivus/agent-kit-sessions/spi";
import type { LoadOptions, SessionAdapter, SessionPlatform, SessionReadError } from "@rivus/agent-kit-sessions/spi";

const AGENT = CLAUDE_CODE_ID;

const UTF8_BOM = [0xef, 0xbb, 0xbf];

export interface SubagentFileStamp {
  readonly path: string;
  readonly followSymlinks: boolean;
  readonly stat: Awaited<ReturnType<SessionPlatform["fs"]["stat"]>>;
}

export interface SubagentFiles {
  readonly subagentDir: string;
  readonly subagentPaths: string[];
  readonly fileStamps: SubagentFileStamp[];
  readonly groups: SourcedRecord[][];
  readonly agentForFile: Map<string, string>;
  readonly metas: Map<string, ClaudeCodeAgentMeta>;
  readonly skipped: SkippedRecord[];
}

export async function listSubagentFiles(
  platform: SessionPlatform,
  dir: string,
  signal: AbortSignal | undefined,
  match: (name: string) => boolean = () => true
): Promise<string[]> {
  if ((await platform.fs.stat(dir, { followSymlinks: true }))?.kind !== "dir") {
    return [];
  }
  return walkFiles(platform, dir, { match, maxDepth: CLAUDE_CODE_SUBAGENT_DEPTH }, { signal });
}

async function readWholeFile(
  platform: SessionPlatform,
  path: string,
  reason: string
): Promise<{ stamp: SubagentFileStamp; skipped: SkippedRecord }> {
  const stat = await platform.fs.stat(path);
  const size = stat?.size ?? 0;
  return {
    stamp: { path, followSymlinks: false, stat },
    skipped: { reason, source: { file: path, offset: 0, length: size, line: 1 } }
  };
}

/**
 * Reads the session's subagent directory. Meta files and files that hold no records become whole-file skipped
 * records; a meta file that is not JSON is skipped as `invalid-json` and gives its lane no title.
 * When `collectStamps` is true, stats each file before reading so concurrent writes are caught on the next check.
 */
export async function readSubagents(
  platform: SessionPlatform,
  sessionPath: string,
  signal: AbortSignal | undefined,
  progress: ReadProgress,
  collectStamps = false
): Promise<SubagentFiles> {
  const subagentDir = claudeCodeSubagentDir(sessionPath);
  const files = await listSubagentFiles(platform, subagentDir, signal);
  const out: SubagentFiles = {
    subagentDir,
    subagentPaths: files,
    fileStamps: [],
    groups: [],
    agentForFile: new Map(),
    metas: new Map(),
    skipped: []
  };
  const metaFiles = new Set<string>();
  const transcriptPaths: string[] = [];

  for (const path of files) {
    const kind = claudeCodeSubagentFile(path.slice(path.lastIndexOf("/") + 1));
    if (kind === "transcript") {
      if (collectStamps) {
        const stat = await platform.fs.stat(path, { followSymlinks: true });
        out.fileStamps.push({ path, followSymlinks: true, stat });
      }
      const { records, skipped } = await readJsonlRecords(platform, path, { signal, progress });
      out.agentForFile.set(path, claudeCodeAgentIdFromFile(path, records));
      out.groups.push(records);
      out.skipped.push(...skipped);
      transcriptPaths.push(path);
    } else if (kind === "meta") {
      metaFiles.add(path);
    } else {
      const whole = await readWholeFile(platform, path, "journal");
      if (collectStamps) {
        out.fileStamps.push(whole.stamp);
      }
      out.skipped.push(whole.skipped);
    }
  }
  for (const path of transcriptPaths) {
    const metaPath = claudeCodeMetaPath(path);
    if (!metaFiles.delete(metaPath)) {
      continue;
    }
    if (collectStamps) {
      const stat = await platform.fs.stat(metaPath, { followSymlinks: true });
      out.fileStamps.push({ path: metaPath, followSymlinks: true, stat });
    }
    const bytes = await readBytes(platform, metaPath, undefined, { signal, progress });
    // Like `splitLines`, the pointer starts after a UTF-8 byte order mark, so it addresses exactly the JSON text.
    const start = UTF8_BOM.every((byte, at) => bytes[at] === byte) ? UTF8_BOM.length : 0;
    const source = { file: metaPath, offset: start, length: bytes.byteLength - start, line: 1 };
    try {
      out.metas.set(
        out.agentForFile.get(path)!,
        claudeCodeAgentMeta(JSON.parse(new TextDecoder().decode(bytes.subarray(start))))
      );
      out.skipped.push({ reason: "agent-meta", source });
    } catch {
      out.skipped.push({ reason: "invalid-json", source });
    }
  }
  for (const path of metaFiles) {
    const whole = await readWholeFile(platform, path, "agent-meta");
    if (collectStamps) {
      out.fileStamps.push(whole.stamp);
    }
    out.skipped.push(whole.skipped);
  }
  return out;
}

export function claudeCodeTranslateOptions(
  ref: SessionRef,
  nested: Pick<SubagentFiles, "agentForFile" | "metas">
): ClaudeCodeTranslateOptions {
  return definedFields({
    sessionId: ref.sessionId,
    path: ref.path,
    agentForFile: (file: string) => nested.agentForFile.get(file),
    agentMeta: nested.metas
  });
}

async function loadClaudeCode(
  platform: SessionPlatform,
  ref: SessionRef,
  options: LoadOptions = {}
): Promise<Result<Transcript, SessionReadError>> {
  const files = await catchIoFailure(platform, ref.path, options.signal, async (guarded) => {
    const progress = readProgress(options.onProgress);
    return {
      main: await readJsonlRecords(guarded, ref.path, { signal: options.signal, progress }),
      nested: await readSubagents(guarded, ref.path, options.signal, progress)
    };
  });
  if (!files.ok) {
    return files;
  }
  const { main, nested } = files.value;
  const translated = translateClaudeCodeRecords(
    mergeByTime([main.records, ...nested.groups].map((records) => records.map(timedRecord))),
    claudeCodeTranslateOptions(ref, nested)
  );
  if (!translated.ok) {
    return translated;
  }
  const parsed = translated.value;
  parsed.skipped.push(...main.skipped, ...nested.skipped);
  options.signal?.throwIfAborted();
  return ok(createTranscript(AGENT, claudeCodeCapabilities(parsed.events), parsed));
}

/**
 * The transcript files of the session's subagent directory. The meta and journal files the summary never reads are
 * not opened: `load` turns them into skipped records, which no summary number reads.
 */
async function subagentTranscriptFiles(
  platform: SessionPlatform,
  sessionPath: string,
  signal: AbortSignal | undefined
): Promise<string[]> {
  return listSubagentFiles(
    platform,
    claudeCodeSubagentDir(sessionPath),
    signal,
    (name) => claudeCodeSubagentFile(name) === "transcript"
  );
}

/** The lane state of one subagent transcript file, resolved before the pass reads its first record. */
interface FileLane {
  agentId?: string;
  resolved: boolean;
}

/**
 * Streams one transcript file's records. For a subagent file, the records before the first one naming an `agentId`
 * wait for it — the pass reads their lane through it, and `claudeCodeAgentIdFromFile` applies the same file-name
 * fallback when the file ends without one. The main file's records (`lanes` undefined) need no lane, because their
 * records carry their own `agentId`.
 */
async function* laneRecords(
  platform: SessionPlatform,
  file: string,
  lanes: Map<string, FileLane> | undefined,
  signal: AbortSignal | undefined
): AsyncGenerator<TimedRecord, void, undefined> {
  const lane = lanes?.get(file) ?? (lanes === undefined ? undefined : { resolved: false });
  if (lanes !== undefined && lane !== undefined) {
    lanes.set(file, lane);
  }
  const waiting: TimedRecord[] = [];
  for await (const record of readJsonlStream(platform, file, { signal })) {
    if (lane === undefined || lane.resolved) {
      yield timedRecord(record);
      continue;
    }
    const id = claudeCodeAgentIdOfRecord(record.value);
    if (!id) {
      // An empty `agentId` names no lane, exactly as `claudeCodeAgentIdFromFile` skips it.
      waiting.push(timedRecord(record));
      continue;
    }
    lane.agentId = id;
    lane.resolved = true;
    yield* waiting;
    waiting.length = 0;
    yield timedRecord(record);
  }
  if (lane !== undefined && !lane.resolved) {
    lane.agentId = claudeCodeAgentIdFromFile(file, []);
    lane.resolved = true;
    yield* waiting;
  }
}

/**
 * The summary in one bounded pass over the records, with the result `foldTranscript(load(...))` gives. Unlike
 * `loadClaudeCode` it holds no records: the files stream through `mergeByTimeStream`, and the pass keeps only the
 * running numbers.
 */
function summarizeClaudeCode(
  platform: SessionPlatform,
  ref: SessionRef,
  signal: AbortSignal | undefined,
  prompts: SessionPromptsOptions | undefined
): Promise<Result<SessionSummaryWithPrompts, SessionReadError>> {
  return catchSessionRead(platform, ref.path, signal, async (guarded) => {
    const lanes = new Map<string, FileLane>();
    const files = await subagentTranscriptFiles(guarded, ref.path, signal);
    const groups = [ref.path, ...files].map((file) =>
      laneRecords(guarded, file, file === ref.path ? undefined : lanes, signal)
    );
    const summarized = await summarizeClaudeCodeRecords(mergeByTimeStream(groups), {
      agentForFile: (file) => lanes.get(file)?.agentId,
      prompts
    });
    signal?.throwIfAborted();
    return summarized;
  });
}

export const claudeCodeSessionAdapter: SessionAdapter = {
  specificationVersion: "sessions-v1",
  agent: AGENT,
  displayName: CLAUDE_CODE_DISPLAY_NAME,
  capabilities: CLAUDE_CODE_CAPABILITIES,
  roots: claudeCodeRoots,
  discover(platform, root, options = {}) {
    return discoverSessions(platform, AGENT, root, {
      ...options,
      files: CLAUDE_CODE_SESSION_FILES,
      preview: previewClaudeCodeRecords
    });
  },
  async detect(platform, ref) {
    if (looksLikeClaudeCodeSession(ref.path, undefined)) {
      return true;
    }
    const info = await platform.fs.stat(ref.path, { followSymlinks: true });
    if (info?.kind !== "file") {
      return false;
    }
    const head = await readBytes(platform, ref.path, { start: 0, end: EDGE_BYTES });
    const text = new TextDecoder().decode(head);
    if (looksLikeClaudeCodeSession(ref.path, text)) {
      return true;
    }
    if (!ref.path.endsWith(CLAUDE_CODE_SESSION_SUFFIX) || info.size <= head.byteLength) {
      return false;
    }
    const lines = text.split("\n");
    const unfinished = lines.pop();
    if (!unfinished?.trimStart().startsWith("{") || lines.some((line) => line.trim())) {
      return false;
    }
    // Only finish an oversized first nonblank record; a foreign header must not pull in its long next message.
    for await (const line of readLines(platform, ref.path)) {
      if (line.text.trim()) {
        return looksLikeClaudeCodeSession(ref.path, line.text);
      }
    }
    return false;
  },
  load: loadClaudeCode,
  loadIncremental: (platform, ref, options = {}) => loadClaudeCodeIncremental(platform, ref, options, loadClaudeCode),
  summarize: (platform, ref, options = {}) => summarizeClaudeCode(platform, ref, options.signal, options.prompts)
};

export {
  CLAUDE_CODE_CAPABILITIES,
  translateClaudeCodeRecords,
  type ClaudeCodeTranslateOptions
} from "./sessions/events.js";
