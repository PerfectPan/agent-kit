import { describe, expect, it } from "vite-plus/test";

import type {
  SessionHead,
  SessionListError,
  SessionListFailure
} from "../../../domain/session/value-objects/session-head.js";
import type { SessionPlatform } from "../../spi.js";
import { discoverDirectories, listSubdirectory, rootFailure } from "./walk.js";

function fsError(code: "EACCES" | "ENOENT", syscall: string, path: string): Error {
  return Object.assign(new Error(`${code}: permission denied, ${syscall} '${path}'`), { code, path });
}

/** `/r` is a directory; what its `stat` and `list` do is decided per test by `fail`. */
function platform(fail: { stat?: boolean; list?: boolean; code: "EACCES" | "ENOENT" }): SessionPlatform {
  return {
    fs: {
      stat: (path) =>
        fail.stat
          ? Promise.reject(fsError(fail.code, "stat", path))
          : Promise.resolve({ kind: "dir", size: 0, mtimeMs: 1 }),
      list: (dir) =>
        fail.list ? Promise.reject(fsError(fail.code, "scandir", dir)) : Promise.resolve([{ name: "a", kind: "file" }]),
      async *read() {
        yield new Uint8Array();
      }
    }
  };
}

describe("rootFailure", () => {
  it("is RootMissing for a path nothing is at, and undefined for one that is there", async () => {
    const absent: SessionPlatform = {
      fs: { ...platform({ code: "ENOENT" }).fs, stat: () => Promise.resolve(undefined) }
    };
    expect(await rootFailure(absent, "/r", undefined)).toEqual({ _tag: "RootMissing", path: "/r" });
    expect(await rootFailure(platform({ code: "ENOENT" }), "/r", undefined)).toBeUndefined();
  });

  it("is a ReadFailed of the root when its stat fails on the file system, naming the root whatever path the error names", async () => {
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
    const gone: SessionPlatform = {
      fs: { ...failing.fs, stat: () => Promise.reject(fsError("ENOENT", "stat", "/r")) }
    };
    expect(await rootFailure(gone, "/r", undefined)).toEqual({ _tag: "RootMissing", path: "/r" });
  });

  it("rejects for a stat error that is not one of the file system", async () => {
    const defect: SessionPlatform = {
      fs: { ...platform({ code: "ENOENT" }).fs, stat: () => Promise.reject(new TypeError("not a path")) }
    };
    await expect(rootFailure(defect, "/r", undefined)).rejects.toThrow("not a path");
  });

  it("rejects with signal.reason once aborted", async () => {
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
  });
});

describe("listSubdirectory", () => {
  it("is the entries of a directory that lists, and none for one that is gone meanwhile", async () => {
    expect(await listSubdirectory(platform({ code: "ENOENT" }), "/r/w", undefined)).toEqual({
      entries: [{ name: "a", kind: "file" }]
    });
    expect(await listSubdirectory(platform({ list: true, code: "ENOENT" }), "/r/w", undefined)).toEqual({
      entries: []
    });
  });

  it("is a ReadFailed of the directory when it cannot be listed, and rejects for an error that is not one of the file system", async () => {
    const listing = await listSubdirectory(platform({ list: true, code: "EACCES" }), "/r/w", undefined);
    expect(listing).toEqual({
      error: {
        _tag: "ReadFailed",
        path: "/r/w",
        message: "EACCES: permission denied, scandir '/r/w'",
        cause: expect.any(Error)
      }
    });
    const defect: SessionPlatform = {
      fs: {
        stat: () => Promise.resolve({ kind: "dir", size: 0, mtimeMs: 1 }),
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

  it("yields the root's failure item alone when it is missing, cannot be listed or cannot be stat'ed", async () => {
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

  it("rejects for a list error that is not one of the file system", async () => {
    const defect: SessionPlatform = {
      fs: { ...platform({ code: "ENOENT" }).fs, list: () => Promise.reject(new TypeError("not a directory")) }
    };
    await expect(discoverRoot([], defect)).rejects.toThrow("not a directory");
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
