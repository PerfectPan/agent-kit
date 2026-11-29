import type { CodingAgentId } from "@rivus/agent-kit-catalog/public";
import type { DirEntry } from "@rivus/agent-kit-platform/public";

import { joinPath } from "../../../lib/paths.js";
import type {
  SessionHead,
  SessionListError,
  SessionListFailure
} from "../../../domain/session/value-objects/session-head.js";
import type { SessionPlatform } from "../../spi.js";
import { guardIo, readFailed, type GuardedIo } from "./io-failure.js";

/** Which files under a directory a walk returns. Symlinks are not followed, so a link cycle cannot trap it. */
export interface WalkSpec {
  match(name: string): boolean;
  skipDir?(name: string): boolean;
  /** Directory levels below the start that the walk enters. */
  maxDepth: number;
}

export interface WalkOptions {
  readonly signal?: AbortSignal;
  /**
   * Called for a directory below `dir` that cannot be listed; the walk then goes on without it. Without it, that
   * error rejects the walk. An error listing `dir` itself always rejects.
   */
  readonly onError?: (dir: string, error: unknown) => void;
}

/** Paths of the matching files under `dir`, depth first in listing order. */
export async function walkFiles(
  platform: SessionPlatform,
  dir: string,
  spec: WalkSpec,
  options: WalkOptions = {}
): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string, depth: number): Promise<void> => {
    options.signal?.throwIfAborted();
    let entries: Awaited<ReturnType<SessionPlatform["fs"]["list"]>>;
    try {
      entries = await platform.fs.list(current);
    } catch (error) {
      if (current === dir || !options.onError || options.signal?.aborted) {
        throw error;
      }
      options.onError(current, error);
      return;
    }
    for (const entry of entries) {
      if (entry.kind === "dir" && spec.skipDir?.(entry.name)) {
        continue;
      }
      const path = joinPath(current, entry.name);
      if (entry.kind === "file" && spec.match(entry.name)) {
        out.push(path);
      } else if (entry.kind === "dir" && depth < spec.maxDepth) {
        await walk(path, depth + 1);
      }
    }
  };
  await walk(dir, 0);
  return out;
}

/** The entries of a directory, or the failure item a `discover` yields for that directory instead. */
export type DirectoryListing = { readonly entries: readonly DirEntry[] } | { readonly error: SessionListError };

/**
 * The failure of `root` for a file system error a call on it raised: `RootMissing` when the root is gone, and
 * `ReadFailed` naming the root otherwise, whatever path the error names. An error that is not a file system error
 * rejects as a defect.
 */
function rootError(io: GuardedIo, error: unknown, root: string): SessionListError {
  const failure = io.failure(error, root);
  if (failure === undefined) {
    throw error;
  }
  return failure._tag === "SessionNotFound"
    ? { _tag: "RootMissing", path: root }
    : readFailed(root, failure.message, failure.cause);
}

/**
 * Why a `discover` cannot list `root`: `RootMissing` when nothing is at the path, and `ReadFailed` for the root when
 * a file system error keeps it from being stat'ed, since a root that cannot be stat'ed cannot be read either.
 * `undefined` when the root is there. An abort rejects, and an error that is not a file system error rejects as a
 * defect.
 */
export async function rootFailure(
  platform: SessionPlatform,
  root: string,
  signal: AbortSignal | undefined
): Promise<SessionListError | undefined> {
  const io = guardIo(platform);
  try {
    return (await io.platform.fs.stat(root, { followSymlinks: true })) === undefined
      ? { _tag: "RootMissing", path: root }
      : undefined;
  } catch (error) {
    signal?.throwIfAborted();
    return rootError(io, error, root);
  }
}

/**
 * The entries of `root` for a `discover` that reads the directory tree itself, as `walkFiles` serves one that walks
 * it: a missing or unreadable root is the failure item of the root instead of its entries. An abort and a defect
 * reject.
 */
async function listRoot(
  platform: SessionPlatform,
  root: string,
  signal: AbortSignal | undefined
): Promise<DirectoryListing> {
  const failure = await rootFailure(platform, root, signal);
  if (failure !== undefined) {
    return { error: failure };
  }
  const io = guardIo(platform);
  try {
    return { entries: await io.platform.fs.list(root) };
  } catch (error) {
    signal?.throwIfAborted();
    return { error: rootError(io, error, root) };
  }
}

/**
 * Lists `root` for the `discover` of `agent` whose sessions live in the directories directly below it: yields the
 * failure item for the root when it is missing or cannot be listed, and otherwise what `read` yields for each of
 * those directories, checking `signal` between them. A failure item `read` yields does not end the listing. An abort
 * rejects with `signal.reason`.
 */
export async function* discoverDirectories(
  platform: SessionPlatform,
  agent: CodingAgentId,
  root: string,
  options: { readonly signal?: AbortSignal },
  read: (entry: DirEntry) => AsyncIterable<SessionHead | SessionListFailure>
): AsyncGenerator<SessionHead | SessionListFailure, void, undefined> {
  const { signal } = options;
  signal?.throwIfAborted();
  const rootListing = await listRoot(platform, root, signal);
  if ("error" in rootListing) {
    yield { ref: { agent, path: root }, error: rootListing.error };
    return;
  }
  signal?.throwIfAborted();
  for (const entry of rootListing.entries) {
    signal?.throwIfAborted();
    if (entry.kind === "dir") {
      yield* read(entry);
    }
  }
}

/**
 * The entries of a directory below the root that `discover` listed a moment ago: none when it is gone (`ENOENT`),
 * since a directory removed since is not a failure, and the failure item of `dir` when it cannot be listed. An abort
 * rejects, and an error that is not a file system error rejects as a defect.
 */
export async function listSubdirectory(
  platform: SessionPlatform,
  dir: string,
  signal: AbortSignal | undefined
): Promise<DirectoryListing> {
  const io = guardIo(platform);
  try {
    return { entries: await io.platform.fs.list(dir) };
  } catch (error) {
    signal?.throwIfAborted();
    const failure = io.failure(error, dir);
    if (failure === undefined) {
      throw error;
    }
    return failure._tag === "SessionNotFound" ? { entries: [] } : { error: failure };
  }
}
