import { describe, expect, it } from "vite-plus/test";

import type {
  SessionHead,
  SessionListError,
  SessionListFailure
} from "../../../domain/session/value-objects/session-head.js";
import type { SessionPlatform } from "../../spi.js";
import { discoverDirectories, listSubdirectory, rootFailure, statBelowRoot } from "./walk.js";

function fsError(code: string, syscall: string, path: string, description = "permission denied"): Error {
  return Object.assign(new Error(`${code}: ${description}, ${syscall} '${path}'`), { code, path });
}

const directory = { kind: "dir", size: 0, mtimeMs: 1 } as const;

/** `/r` is a directory; what its `stat` and `list` do is decided per test by `fail`. */
function platform(fail: { stat?: boolean; list?: boolean; code: string }): SessionPlatform {
  return {
    fs: {
      stat: (path) => (fail.stat ? Promise.reject(fsError(fail.code, "stat", path)) : Promise.resolve(directory)),
      list: (dir) =>
        fail.list ? Promise.reject(fsError(fail.code, "scandir", dir)) : Promise.resolve([{ name: "a", kind: "file" }]),
      async *read() {
        yield new Uint8Array();
      }
    }
  };
}

/** An error with a code `guardIo` does not know, as a file system raises one that is not about permissions. */
function oddError(code: string, syscall: string, path: string): Error {
  return Object.assign(new Error(`${code}: invalid argument, ${syscall} '${path}'`), { code });
}

describe("rootFailure", () => {
  it("is RootMissing for a path nothing is at, and undefined for one that is there", async () => {
    const absent: SessionPlatform = {
      fs: { ...platform({ code: "ENOENT" }).fs, stat: () => Promise.resolve(undefined) }
    };
    expect(await rootFailure(absent, "/r", undefined)).toEqual({ _tag: "RootMissing", path: "/r" });
    expect(await rootFailure(platform({ code: "ENOENT" }), "/r", undefined)).toBeUndefined();
  });

  it("is a ReadFailed of the root for whatever its stat raises, naming the root whatever path the error names", async () => {
    const denied = Object.assign(new Error("EACCES: permission denied, stat '/r/opencode.db'"), {
      code: "EACCES",
      path: "/r/opencode.db"
    });
    const failing: SessionPlatform = {
      fs: { ...platform({ code: "ENOENT" }).fs, stat: () => Promise.reject(denied) }
    };
    expect(await rootFailure(failing, "/r", undefined)).toEqual({
      _tag: "ReadFailed",
      path: "/r",
      message: "EACCES: permission denied, stat '/r/opencode.db'",
      cause: denied
    });
    // A code `guardIo` does not know, an error without one and a thrown `ENOENT` are the root's failure too: the
    // platform resolves `undefined` for a path nothing is at, so a thrown error never means the root is missing.
    const base = platform({ code: "ENOENT" }).fs;
    const raising = (error: Error): SessionPlatform => ({ fs: { ...base, stat: () => Promise.reject(error) } });
    const odd = oddError("EINVAL", "stat", "/r");
    expect(await rootFailure(raising(odd), "/r", undefined)).toEqual({
      _tag: "ReadFailed",
      path: "/r",
      message: "EINVAL: invalid argument, stat '/r'",
      cause: odd
    });
    expect(await rootFailure(raising(new TypeError("not a path")), "/r", undefined)).toEqual({
      _tag: "ReadFailed",
      path: "/r",
      message: "not a path",
      cause: expect.any(TypeError)
    });
    expect(await rootFailure(raising(fsError("ENOENT", "stat", "/r")), "/r", undefined)).toEqual({
      _tag: "ReadFailed",
      path: "/r",
      message: "ENOENT: permission denied, stat '/r'",
      cause: expect.any(Error)
    });
  });

  it("rejects with signal.reason once aborted, before or during the stat", async () => {
    const controller = new AbortController();
    const reason = new Error("stop");
    await expect(
      rootFailure(
        {
          fs: {
            stat: () => {
              controller.abort(reason);
              return Promise.reject(fsError("EACCES", "stat", "/r"));
            },
            list: (dir) => Promise.reject(dir),
            read: () => {
              throw new Error("unread");
            }
          }
        },
        "/r",
        controller.signal
      )
    ).rejects.toBe(reason);
    // Aborted before the call: nothing is stat'ed.
    let stats = 0;
    const counted: SessionPlatform = {
      fs: {
        ...platform({ code: "ENOENT" }).fs,
        stat: () => {
          stats += 1;
          return Promise.resolve(directory);
        }
      }
    };
    await expect(rootFailure(counted, "/r", controller.signal)).rejects.toBe(reason);
    expect(stats).toBe(0);
  });
});

describe("listSubdirectory", () => {
  it("is ok with the entries of a directory that lists, and with none for one that is gone meanwhile", async () => {
    expect(await listSubdirectory(platform({ code: "ENOENT" }), "/r/w", undefined)).toEqual({
      ok: true,
      value: [{ name: "a", kind: "file" }]
    });
    expect(await listSubdirectory(platform({ list: true, code: "ENOENT" }), "/r/w", undefined)).toEqual({
      ok: true,
      value: []
    });
  });

  it("is err with the ReadFailed of the directory when it cannot be listed, and rejects for an error that is not one of the file system", async () => {
    expect(await listSubdirectory(platform({ list: true, code: "EACCES" }), "/r/w", undefined)).toEqual({
      ok: false,
      error: {
        _tag: "ReadFailed",
        path: "/r/w",
        message: "EACCES: permission denied, scandir '/r/w'",
        cause: expect.any(Error)
      }
    });
    // Below the root, a code that is not about permissions stays a defect: only the root gets the catch-all.
    const base = platform({ code: "ENOENT" }).fs;
    const odd = oddError("EINVAL", "scandir", "/r/w");
    await expect(
      listSubdirectory({ fs: { ...base, list: () => Promise.reject(odd) } }, "/r/w", undefined)
    ).rejects.toBe(odd);
    const defect: SessionPlatform = {
      fs: {
        stat: () => Promise.resolve(directory),
        list: () => Promise.reject(new TypeError("not a directory")),
        async *read() {
          yield new Uint8Array();
        }
      }
    };
    await expect(listSubdirectory(defect, "/r/w", undefined)).rejects.toThrow("not a directory");
  });

  it("rejects with signal.reason when aborted", async () => {
    const controller = new AbortController();
    const reason = new Error("stop");
    const aborting = platform({ list: true, code: "EACCES" });
    const { fs } = aborting;
    const onAbort: SessionPlatform = {
      fs: {
        stat: (path, options) => fs.stat(path, options),
        list: (dir) => {
          controller.abort(reason);
          return fs.list(dir);
        },
        read: (path, range) => fs.read(path, range)
      }
    };
    await expect(listSubdirectory(onAbort, "/r/w", controller.signal)).rejects.toBe(reason);
  });
});

describe("discoverDirectories", () => {
  const rootMissing = (path: string): SessionListFailure => ({
    ref: { agent: "demo", path },
    error: { _tag: "RootMissing", path }
  });
  const rootItem = (error: SessionListError): SessionListFailure => ({ ref: { agent: "demo", path: "/r" }, error });

  /** Collects what `discover` of `/r` yields without reading any directory, under the given `signal`, into `into`. */
  const discoverRoot = async (
    into: (SessionHead | SessionListFailure)[],
    root: SessionPlatform,
    signal?: AbortSignal
  ): Promise<void> => {
    for await (const item of discoverDirectories(root, "demo", "/r", { signal }, () => {
      throw new Error("read must not run");
    })) {
      into.push(item);
    }
  };

  it("yields what read yields for each directory below the root, and nothing for a file beside them", async () => {
    const base = platform({ code: "ENOENT" });
    const listed: SessionPlatform = {
      fs: {
        ...base.fs,
        list: () =>
          Promise.resolve([
            { name: "a", kind: "file" },
            { name: "b", kind: "dir" }
          ])
      }
    };
    const items: (SessionHead | SessionListFailure)[] = [];
    for await (const item of discoverDirectories(listed, "demo", "/r", {}, async function* (entry) {
      yield rootMissing(`/r/${entry.name}`);
    })) {
      items.push(item);
    }
    expect(items).toEqual([rootMissing("/r/b")]);
  });

  it("yields the root's failure item alone when it is missing, cannot be stat'ed or cannot be listed", async () => {
    const absent: SessionPlatform = {
      fs: { ...platform({ code: "ENOENT" }).fs, stat: () => Promise.resolve(undefined) }
    };
    const items: (SessionHead | SessionListFailure)[] = [];
    await discoverRoot(items, absent);
    expect(items).toEqual([rootItem({ _tag: "RootMissing", path: "/r" })]);
    items.length = 0;
    await discoverRoot(items, platform({ list: true, code: "EACCES" }));
    expect(items).toEqual([
      rootItem({
        _tag: "ReadFailed",
        path: "/r",
        message: "EACCES: permission denied, scandir '/r'",
        cause: expect.any(Error)
      })
    ]);
    items.length = 0;
    await discoverRoot(items, platform({ stat: true, code: "EACCES" }));
    expect(items).toEqual([
      rootItem({
        _tag: "ReadFailed",
        path: "/r",
        message: "EACCES: permission denied, stat '/r'",
        cause: expect.any(Error)
      })
    ]);
  });

  it("yields the root's failure item for a stat or list error of any kind, as discoverSessions does for its walk", async () => {
    // A code `guardIo` does not know (`EINVAL`, an unknown one on Windows) and an error without one: at the root,
    // nothing short of an abort ends the listing, so one adapter's odd error cannot reject the whole `listSessions`.
    const base = platform({ code: "ENOENT" }).fs;
    const items: (SessionHead | SessionListFailure)[] = [];
    const odd = oddError("EINVAL", "scandir", "/r");
    await discoverRoot(items, { fs: { ...base, list: () => Promise.reject(odd) } });
    expect(items).toEqual([
      rootItem({ _tag: "ReadFailed", path: "/r", message: "EINVAL: invalid argument, scandir '/r'", cause: odd })
    ]);
    items.length = 0;
    await discoverRoot(items, { fs: { ...base, stat: () => Promise.reject(oddError("UNKNOWN", "stat", "/r")) } });
    expect(items).toEqual([
      rootItem({
        _tag: "ReadFailed",
        path: "/r",
        message: "UNKNOWN: invalid argument, stat '/r'",
        cause: expect.any(Error)
      })
    ]);
    items.length = 0;
    await discoverRoot(items, { fs: { ...base, list: () => Promise.reject(new TypeError("not a directory")) } });
    expect(items).toEqual([
      rootItem({ _tag: "ReadFailed", path: "/r", message: "not a directory", cause: expect.any(TypeError) })
    ]);
  });

  it("rejects with signal.reason before reading once aborted, and when the abort lands on the failing list", async () => {
    const reason = new Error("stop");
    const controller = new AbortController();
    controller.abort(reason);
    const aborted: (SessionHead | SessionListFailure)[] = [];
    await expect(discoverRoot(aborted, platform({ code: "ENOENT" }), controller.signal)).rejects.toBe(reason);
    expect(aborted).toEqual([]);
    const landing = new AbortController();
    const { fs } = platform({ list: true, code: "EACCES" });
    const onAbort: SessionPlatform = {
      fs: {
        stat: (path, options) => fs.stat(path, options),
        list: (dir) => {
          landing.abort(reason);
          return fs.list(dir);
        },
        read: (path, range) => fs.read(path, range)
      }
    };
    await expect(discoverRoot([], onAbort, landing.signal)).rejects.toBe(reason);
  });
});

describe("statBelowRoot", () => {
  const agent = "zcode";
  const nested = "/r/cli/db/db.sqlite";
  const denied = fsError("EACCES", "stat", nested);
  const failed = (path: string, error: SessionListError): SessionListFailure => ({ ref: { agent, path }, error });
  const rootFailureOf = (error: Error): SessionListError => ({
    _tag: "ReadFailed",
    path: "/r",
    message: error.message,
    cause: error
  });
  /**
   * A platform whose `stat` is a directory for every path but those `absent`, for which it resolves `undefined`,
   * rejects with the `Error` a path of `raises` names whatever the options, and rejects with the `Error` a path of
   * `links` names only when the stat follows symlinks, as the stat of a link into a directory that cannot be
   * entered does.
   */
  const stated = (
    options: { absent?: string[]; raises?: Record<string, Error>; links?: Record<string, Error> } = {}
  ): SessionPlatform => ({
    fs: {
      stat: (path, statOptions) => {
        const error = options.raises?.[path] ?? (statOptions?.followSymlinks ? options.links?.[path] : undefined);
        if (error !== undefined) {
          return Promise.reject(error);
        }
        return Promise.resolve(options.absent?.includes(path) ? undefined : directory);
      },
      list: (dir) => Promise.reject(dir),
      async *read() {
        yield new Uint8Array();
      }
    }
  });
  const database = (platform: SessionPlatform, path = nested, signal?: AbortSignal) =>
    statBelowRoot(platform, agent, "/r", path, signal);

  it("is the file's stat for a database file, and the root's RootMissing when nothing is at the path or it is not a file", async () => {
    const file = { kind: "file", size: 3, mtimeMs: 2 } as const;
    const withDatabase: SessionPlatform = { fs: { ...stated().fs, stat: () => Promise.resolve(file) } };
    expect(await database(withDatabase)).toEqual({ ok: true, value: file });
    // A directory at the path, or nothing: the root has no database, so no session.
    expect(await database(stated())).toEqual({ ok: false, error: failed("/r", { _tag: "RootMissing", path: "/r" }) });
    expect(await database(stated({ absent: [nested] }))).toEqual({
      ok: false,
      error: failed("/r", { _tag: "RootMissing", path: "/r" })
    });
  });

  it("is RootMissing when the root is gone meanwhile, and the root's own failure when the database directly below it cannot be stat'ed", async () => {
    expect(await database(stated({ absent: ["/r"], raises: { [nested]: denied } }))).toEqual({
      ok: false,
      error: failed("/r", { _tag: "RootMissing", path: "/r" })
    });
    // OpenCode's database is its own probe: a root whose entry cannot be stat'ed cannot be entered.
    expect(await database(stated({ raises: { "/r/opencode.db": denied } }), "/r/opencode.db")).toEqual({
      ok: false,
      error: failed("/r", rootFailureOf(denied))
    });
  });

  it("names the file when the first path below the root can be stat'ed, and the root when that stat raises", async () => {
    // The root can be entered: only a directory on the way to the file cannot, and that is the file's failure.
    expect(await database(stated({ raises: { [nested]: denied } }))).toEqual({
      ok: false,
      error: failed(nested, { _tag: "ReadFailed", path: nested, message: denied.message, cause: denied })
    });
    // The root cannot be entered: whichever error the probe raises, the root's failure keeps the file's message.
    for (const probe of [fsError("EACCES", "stat", "/r/cli"), new TypeError("not a path")]) {
      expect(await database(stated({ raises: { [nested]: denied, "/r/cli": probe } }))).toEqual({
        ok: false,
        error: failed("/r", rootFailureOf(denied))
      });
    }
    // A root spelled with a trailing slash, `/` on POSIX included, has the same first path below it probed.
    for (const [root, file] of [
      ["/", "/cli/db/db.sqlite"],
      ["C:/", "C:/cli/db/db.sqlite"]
    ] as const) {
      const error = fsError("EACCES", "stat", file);
      expect(await statBelowRoot(stated({ raises: { [file]: error } }), agent, root, file, undefined)).toEqual({
        ok: false,
        error: failed(file, { _tag: "ReadFailed", path: file, message: error.message, cause: error })
      });
    }
  });

  it("names the file, not the root, when only following a symlink below the root fails", async () => {
    // `cli` links to a directory that cannot be entered: following it fails, while stat'ing `cli` itself, which
    // is all entering the root takes, succeeds, so the root is not the one to fix.
    expect(
      await database(stated({ raises: { [nested]: denied }, links: { "/r/cli": fsError("EACCES", "stat", "/r/cli") } }))
    ).toEqual({
      ok: false,
      error: failed(nested, { _tag: "ReadFailed", path: nested, message: denied.message, cause: denied })
    });
    // The same for a database directly below the root that links to a file out of reach.
    const loop = fsError("ELOOP", "stat", "/r/opencode.db");
    expect(await database(stated({ links: { "/r/opencode.db": loop } }), "/r/opencode.db")).toEqual({
      ok: false,
      error: failed("/r/opencode.db", {
        _tag: "ReadFailed",
        path: "/r/opencode.db",
        message: loop.message,
        cause: loop
      })
    });
  });

  it("is the root's own failure when the root itself cannot be stat'ed, without probing below it", async () => {
    let stats = 0;
    const unstatable: SessionPlatform = {
      fs: {
        stat: (path) => {
          stats += 1;
          return Promise.reject(path === "/r" ? fsError("EACCES", "stat", "/r") : denied);
        },
        list: (dir) => Promise.reject(dir),
        async *read() {
          yield new Uint8Array();
        }
      }
    };
    expect(await database(unstatable)).toEqual({
      ok: false,
      error: failed("/r", {
        _tag: "ReadFailed",
        path: "/r",
        message: "EACCES: permission denied, stat '/r'",
        cause: expect.any(Error)
      })
    });
    // The database's stat and the root's; the path below the root is not probed.
    expect(stats).toBe(2);
  });

  it("rejects with signal.reason once aborted, before it stats anything", async () => {
    const controller = new AbortController();
    const reason = new Error("stop");
    controller.abort(reason);
    let stats = 0;
    const counted: SessionPlatform = {
      fs: {
        ...stated().fs,
        stat: () => {
          stats += 1;
          return Promise.resolve(directory);
        }
      }
    };
    await expect(database(counted, nested, controller.signal)).rejects.toBe(reason);
    expect(stats).toBe(0);
  });
});
