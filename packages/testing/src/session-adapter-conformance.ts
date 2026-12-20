import { definedFields } from "@rivus/agent-kit-catalog/public";
import type { ByteRange } from "@rivus/agent-kit-platform/public";
import {
  type Capability,
  isSessionHead,
  type SessionAdapter,
  type SessionHead,
  type SessionListFailure,
  type SessionPlatform,
  type SessionRef
} from "@rivus/agent-kit-sessions/public";
import { isEqual } from "es-toolkit";

import { transcriptConformanceChecks } from "./session-transcript-checks.js";
import { type DirectoryDenial, unreadableDirectory } from "./unreadable-directory.js";

/** One fixture session and what its files demonstrate. */
export interface ConformanceSession {
  /** The session file `discover` must return. */
  readonly path: string;
  /** The session id, for a source that keeps several sessions in one file or database. */
  readonly sessionId?: string;
  /** Every JSONL file of the session; defaults to `[path]`. */
  readonly files?: readonly string[];
  /** Non-blank lines across `files`. Ignored when `recordKeys` names the records. */
  readonly records: number;
  /**
   * The records of a source with no lines to count, such as a SQLite database, as `${file}\0${line}` keys. When
   * present, the record accounting checks these keys instead of reading the files.
   */
  readonly recordKeys?: readonly string[];
  /** Capabilities this session demonstrates. */
  readonly capabilities: readonly Capability[];
  /** False when compaction boundaries do not identify replaced events; otherwise compaction fixtures must show shadowing. */
  readonly compactionShadowing?: boolean;
}

export interface SessionAdapterFixtures {
  readonly platform: SessionPlatform;
  /** A root whose sessions are exactly `sessions`. */
  readonly root: string;
  readonly sessions: readonly ConformanceSession[];
  /**
   * False when `discover` never lists the root and reads known paths below it instead, as an adapter with one
   * database file does. Such an adapter must still list the sessions of a root it cannot list.
   */
  readonly listsRoot?: false;
  /**
   * A root that lists `file`, a session larger than 128 KB, such as one built by `oversizedSession`. A source that
   * has no file ends, such as a database, leaves it undefined and skips the edge-budget check.
   */
  readonly oversized?: { readonly root: string; readonly file: string };
}

/** One named check; `run` rejects with an `Error` describing the first violation. */
export interface ConformanceCheck {
  readonly name: string;
  readonly run: () => Promise<void>;
}

interface ReadLog {
  /** The wrapped platform, whose reads are logged. */
  readonly platform: SessionPlatform;
  readonly bytes: Map<string, number>;
  readonly ranges: Map<string, { start: number; end: number }[]>;
}

const DISCOVER_BUDGET = 128 * 1024;
const EDGE_BUDGET = 64 * 1024;

/** A session file of more than 128 KB made by repeating one JSONL line. */
export function oversizedSession(line: string): string {
  const once = line.endsWith("\n") ? line : `${line}\n`;
  const lineBytes = new TextEncoder().encode(once).byteLength;
  return once.repeat(Math.floor(DISCOVER_BUDGET / lineBytes) + 1);
}

export function check(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

/** Logs the bytes and ranges read through the returned platform, per path. */
function readLog(platform: SessionPlatform): ReadLog {
  const { fs } = platform;
  const bytes = new Map<string, number>();
  const ranges = new Map<string, { start: number; end: number }[]>();
  const record = (path: string, start: number, end: number): void => {
    bytes.set(path, (bytes.get(path) ?? 0) + end - start);
    ranges.set(path, [...(ranges.get(path) ?? []), { start, end }]);
  };
  return {
    bytes,
    ranges,
    platform: definedFields({
      fs: {
        stat: (path, options) => fs.stat(path, options),
        list: (dir) => fs.list(dir),
        async *read(path: string, range?: ByteRange) {
          const start = range?.start ?? 0;
          let end = start;
          try {
            for await (const chunk of fs.read(path, range)) {
              end += chunk.byteLength;
              yield chunk;
            }
          } finally {
            if (end > start) {
              record(path, start, end);
            }
          }
        }
      },
      sqlite: platform.sqlite,
      decompress: platform.decompress
    } satisfies SessionPlatform)
  };
}

/**
 * The checks every session adapter must pass, independent of a test runner: wire each into the runner, for example
 * `for (const { name, run } of sessionAdapterConformance(adapter, fixtures)) it(name, run)`.
 */
export function sessionAdapterConformance(
  adapter: SessionAdapter,
  fixtures: SessionAdapterFixtures
): ConformanceCheck[] {
  const { platform } = fixtures;
  const refOf = (session: ConformanceSession): SessionRef =>
    definedFields({
      agent: adapter.agent,
      path: session.path,
      sessionId: session.sessionId
    });

  const discover = async (root: string): Promise<{ found: string[]; reads: ReadLog }> => {
    const reads = readLog(platform);
    const found: string[] = [];
    for await (const item of adapter.discover(reads.platform, root)) {
      check(isSessionHead(item), `discover ${root} failed: ${isSessionHead(item) ? "" : JSON.stringify(item.error)}`);
      check(item.ref.agent === adapter.agent, `${item.ref.path}: head names agent ${item.ref.agent}`);
      found.push(item.ref.path);
    }
    return { found, reads };
  };

  /** Everything `discover` yields for the fixture root through a platform that denies `denial` of it. */
  const discoverDenied = async (
    denial: DirectoryDenial,
    options: { readonly signal?: AbortSignal; readonly beforeFailure?: () => void } = {}
  ): Promise<(SessionHead | SessionListFailure)[]> => {
    const items: (SessionHead | SessionListFailure)[] = [];
    const denied = unreadableDirectory(platform, fixtures.root, denial, options.beforeFailure);
    for await (const item of adapter.discover(denied, fixtures.root, definedFields({ signal: options.signal }))) {
      items.push(item);
    }
    return items;
  };

  const expectRootReadFailed = (
    items: readonly (SessionHead | SessionListFailure)[],
    what: string,
    /** Appended to the first message: the fixture option an adapter that fails this way may need. */
    hint = ""
  ): void => {
    const item = items.length === 1 ? items[0] : undefined;
    check(
      item !== undefined && !isSessionHead(item),
      `${what}: ${items.length} items, expected one ReadFailed for the root${hint}`
    );
    check(item.ref.agent === adapter.agent, `${what}: failure names agent ${item.ref.agent}`);
    check(item.ref.path === fixtures.root, `${what}: failure names ${item.ref.path}, not the root`);
    check(item.error._tag === "ReadFailed", `${what}: root reported as ${item.error._tag}`);
    check(item.error.path === fixtures.root, `${what}: ReadFailed names ${item.error.path}, not the root`);
    check(item.error.message.length > 0, `${what}: ReadFailed has no message`);
    check(item.error.cause !== undefined, `${what}: ReadFailed has no cause`);
  };

  return [
    {
      name: "discovers every fixture session within 128 KB per file",
      run: async () => {
        const { found, reads } = await discover(fixtures.root);
        const expected = fixtures.sessions.map((session) => session.path).toSorted();
        check(
          isEqual(found.toSorted(), expected),
          `discovered ${JSON.stringify(found)}, expected ${JSON.stringify(expected)}`
        );
        for (const [path, bytes] of reads.bytes) {
          check(bytes <= DISCOVER_BUDGET, `discover read ${bytes} bytes of ${path}`);
        }
      }
    },
    {
      name: "reports a missing root as RootMissing",
      run: async () => {
        const missing = `${fixtures.root}/no-such-root`;
        const items: (SessionHead | SessionListFailure)[] = [];
        for await (const item of adapter.discover(platform, missing)) {
          items.push(item);
        }
        const item = items.length === 1 ? items[0] : undefined;
        check(
          item !== undefined && !isSessionHead(item),
          `discover of a missing root yielded ${items.length} items, expected one RootMissing`
        );
        check(item.ref.path === missing, `missing root reported as ${item.ref.path}`);
        check(item.error._tag === "RootMissing", `missing root reported as ${item.error._tag}`);
        check(item.error.path === missing, `RootMissing names ${item.error.path}`);
      }
    },
    {
      name: "reports an unreadable root as one ReadFailed for the root",
      run: async () => {
        expectRootReadFailed(await discoverDenied({ list: true, enter: true }), "discover of an unreadable root");
      }
    },
    {
      name: "lists a root it can enter but not list",
      run: async () => {
        // Execute permission without read: every session below the root is reachable, only its listing is denied.
        const items = await discoverDenied({ list: true, enter: false });
        if (fixtures.listsRoot === false) {
          const failures = items.filter((item): item is SessionListFailure => !isSessionHead(item));
          check(failures.length === 0, `discover of an unlistable root failed: ${JSON.stringify(failures[0]?.error)}`);
          const found = items.flatMap((item) => (isSessionHead(item) ? [item.ref.path] : []));
          check(
            isEqual(found.toSorted(), fixtures.sessions.map((session) => session.path).toSorted()),
            `discover of an unlistable root discovered ${JSON.stringify(found)}`
          );
          return;
        }
        // An adapter that reads known paths below the root lists sessions here, or nothing, where one that lists
        // the root fails; the message names the fixture option that declares the former.
        expectRootReadFailed(
          items,
          "discover of a root it cannot list",
          "; set listsRoot: false in the fixtures when discover reads known paths below the root instead of listing it"
        );
      }
    },
    {
      name: "rejects with signal.reason when aborted on an unreadable root",
      run: async () => {
        const controller = new AbortController();
        const reason = new Error("aborted on an unreadable root");
        let rejected: unknown;
        let completed = false;
        try {
          await discoverDenied(
            { list: true, enter: true },
            { signal: controller.signal, beforeFailure: () => controller.abort(reason) }
          );
          completed = true;
        } catch (error) {
          rejected = error;
        }
        check(!completed, "discover of an unreadable root completed after the abort instead of rejecting");
        check(rejected === reason, `discover rejected with ${String(rejected)} instead of signal.reason`);
      }
    },
    {
      name: "reads at most 64 KB from each end of a large session",
      run: async () => {
        if (fixtures.oversized === undefined) {
          return;
        }
        const { file, root } = fixtures.oversized;
        const { found, reads } = await discover(root);
        check(found.includes(file), `discover ${root} did not list ${file}`);
        const bytes = reads.bytes.get(file) ?? 0;
        check(bytes > EDGE_BUDGET && bytes <= DISCOVER_BUDGET, `discover read ${bytes} bytes of ${file}`);
        const size = (await platform.fs.stat(file, { followSymlinks: true }))?.size ?? 0;
        const ranges = reads.ranges.get(file) ?? [];
        for (const range of ranges) {
          check(range.end - range.start <= EDGE_BUDGET, `discover read ${range.start}-${range.end} of ${file}`);
        }
        check(
          ranges.some((range) => range.end === size),
          `discover did not read the end of ${file}`
        );
      }
    },
    {
      name: "detects its own sessions",
      run: async () => {
        for (const session of fixtures.sessions) {
          check(await adapter.detect(platform, refOf(session)), `detect rejected ${session.path}`);
        }
      }
    },
    ...transcriptConformanceChecks(adapter, fixtures, refOf)
  ];
}
