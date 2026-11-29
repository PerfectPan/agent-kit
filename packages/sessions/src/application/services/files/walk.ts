import { type CodingAgentId, err, ok, type Result } from "@rivus/agent-kit-catalog/public";
import type { DirEntry, FileStat } from "@rivus/agent-kit-platform/public";

import type { ReadFailed } from "../../../domain/session/errors/session-read-error.js";
import type {
  SessionHead,
  SessionListError,
  SessionListFailure
} from "../../../domain/session/value-objects/session-head.js";
import { joinPath } from "../../../lib/paths.js";
import type { SessionPlatform } from "../../spi.js";
import { catchIoFailure, thrown } from "./io-failure.js";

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

/**
 * `read` on the root, as a `Result`: whatever it raises is the root's own `ReadFailed`, as the walk of
 * `discoverSessions` reports a listing of the root that failed. The root is reported for any error on it, not only
 * the errno codes `catchIoFailure` knows (`EINVAL`, `ENOTSUP` or an unknown code on Windows included), so that one
 * adapter's odd file system error does not reject the whole `listSessions` and end the listing of the agents after
 * it; a host fixing the root is told the right path either way. Only an abort still rejects, with `signal.reason`.
 * The reads below the root are not all that forgiving: `listSubdirectory` and `readEdgesResult` go through
 * `catchIoFailure`, where an error that is not a file system error is a defect and rejects, while `statBelowRoot`
 * and the walk of `walkFiles` turn any error into a failure item, as the root does. This helper also serves the probe
 * of the first path below the root that `fileBelowRootFailure` runs through here, whose failure only tells that the
 * root cannot be entered and is not reported.
 */
async function rootReadFailed<T>(
  path: string,
  signal: AbortSignal | undefined,
  read: () => Promise<T>
): Promise<Result<T, ReadFailed>> {
  try {
    signal?.throwIfAborted();
    return ok(await read());
  } catch (error) {
    signal?.throwIfAborted();
    return err(thrown(path, error));
  }
}

/**
 * Why a `discover` cannot list `root`: `RootMissing` when nothing is at the path, and `ReadFailed` for the root when
 * its `stat` raises, since a root that cannot be stat'ed cannot be read either. `undefined` when the root is there.
 * An abort rejects with `signal.reason`.
 */
export async function rootFailure(
  platform: SessionPlatform,
  root: string,
  signal: AbortSignal | undefined
): Promise<SessionListError | undefined> {
  const stated = await rootReadFailed(root, signal, () => platform.fs.stat(root, { followSymlinks: true }));
  if (!stated.ok) {
    return stated.error;
  }
  return stated.value === undefined ? { _tag: "RootMissing", path: root } : undefined;
}

/**
 * The entries of `root` for a `discover` that reads the directory tree itself, as `walkFiles` serves one that walks
 * it: a missing root, or one that cannot be stat'ed or listed, is the failure of the root instead of its entries.
 */
async function listRoot(
  platform: SessionPlatform,
  root: string,
  signal: AbortSignal | undefined
): Promise<Result<readonly DirEntry[], SessionListError>> {
  const missing = await rootFailure(platform, root, signal);
  if (missing !== undefined) {
    return err(missing);
  }
  return rootReadFailed(root, signal, () => platform.fs.list(root));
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
  if (!rootListing.ok) {
    yield { ref: { agent, path: root }, error: rootListing.error };
    return;
  }
  signal?.throwIfAborted();
  for (const entry of rootListing.value) {
    signal?.throwIfAborted();
    if (entry.kind === "dir") {
      yield* read(entry);
    }
  }
}

/**
 * The entries of a directory below the root that `discover` listed a moment ago: none when it is gone (`ENOENT`),
 * since a directory removed since is not a failure, and `err` with the failure of `dir` when it cannot be listed. An
 * abort rejects, and an error that is not a file system error rejects as a defect: this and `readEdgesResult` are
 * the reads below the root that keep `catchIoFailure`'s distinction, which the walk's own reads do not
 * (`rootReadFailed` says why the root differs).
 */
export async function listSubdirectory(
  platform: SessionPlatform,
  dir: string,
  signal: AbortSignal | undefined
): Promise<Result<readonly DirEntry[], SessionListError>> {
  const listed = await catchIoFailure(platform, dir, signal, (guarded) => guarded.fs.list(dir));
  if (listed.ok) {
    return listed;
  }
  return listed.error._tag === "SessionNotFound" ? ok([]) : err(listed.error);
}

/**
 * The first path below `root` on the way to `path`: `<root>/cli` for `<root>/cli/db/db.sqlite`, and `path` itself
 * when it lies directly below the root or is not below it at all. A root spelled with a trailing slash, `/` on
 * POSIX, names the same directory as one without.
 */
function firstBelow(root: string, path: string): string {
  const base = root.length > 1 && root.endsWith("/") ? root.slice(0, -1) : root;
  const prefix = base === "/" ? "/" : `${base}/`;
  if (!path.startsWith(prefix) || path.length <= prefix.length) {
    return path;
  }
  const rest = path.slice(prefix.length);
  const cut = rest.indexOf("/");
  return cut < 0 ? path : `${prefix}${rest.slice(0, cut)}`;
}

/**
 * The failure of a `discover` that reads the file at `path` below `root` instead of listing the root, when the
 * `stat` of that file raised: the root's own when the root is gone or its `stat` raises, since none of its sessions
 * can be listed then, as for an adapter that walks its root, or when the first path below the root cannot be stat'ed;
 * otherwise the file's, as for any file below the root that cannot be read. That probe does not follow a symlink:
 * stat'ing `<root>/cli` without following it takes the root's execute permission alone, so it fails exactly when the
 * root cannot be entered, and a directory on the way to the file that cannot be entered, such as ZCode's
 * `<root>/cli/db`, or one that `cli` links to, is reported as the file's failure and not taken for the root. The
 * probe is the database itself when it lies directly below the root, as OpenCode's and DimCode's do. An abort
 * rejects with `signal.reason`.
 */
async function fileBelowRootFailure(
  platform: SessionPlatform,
  root: string,
  path: string,
  error: unknown,
  signal: AbortSignal | undefined
): Promise<SessionListError> {
  const missing = await rootFailure(platform, root, signal);
  if (missing !== undefined) {
    return missing;
  }
  const probe = firstBelow(root, path);
  const entered = await rootReadFailed(probe, signal, () => platform.fs.stat(probe, { followSymlinks: false }));
  return entered.ok ? thrown(path, error) : thrown(root, error);
}

/**
 * The database a `discover` reads at `path` below `root` instead of listing the root, as a `Result`: `ok` with the
 * file's `stat`; `err` with the root's `RootMissing` when nothing is at `path` or it is not a file, since a root
 * without its database holds no session; and `err` with the failure item of the root when the `stat` raises because
 * the root is gone or cannot be entered, since none of its sessions can be listed then, as for an adapter that walks
 * its root, or with that of the file when the root can be entered, as for any file below the root that cannot be
 * read (`fileBelowRootFailure` says how that is told). An abort rejects with `signal.reason`.
 */
export async function statBelowRoot(
  platform: SessionPlatform,
  agent: CodingAgentId,
  root: string,
  path: string,
  signal: AbortSignal | undefined
): Promise<Result<FileStat, SessionListFailure>> {
  const failed = (at: string, error: SessionListError): Result<FileStat, SessionListFailure> =>
    err({ ref: { agent, path: at }, error });
  signal?.throwIfAborted();
  let info: FileStat | undefined;
  try {
    info = await platform.fs.stat(path, { followSymlinks: true });
  } catch (error) {
    const unreachable = await fileBelowRootFailure(platform, root, path, error, signal);
    return failed(unreachable.path, unreachable);
  }
  return info?.kind === "file" ? ok(info) : failed(root, { _tag: "RootMissing", path: root });
}
