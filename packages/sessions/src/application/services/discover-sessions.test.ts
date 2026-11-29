import { describe, expect, it } from "vite-plus/test";

import type { SessionHead, SessionListFailure } from "../../domain/session/value-objects/session-head.js";
import { discoverSessions } from "./discover-sessions.js";
import type { SessionPlatform } from "../spi.js";

const encoder = new TextEncoder();
const content = encoder.encode('{"sessionId":"s"}\n');

/** /r/good/s.jsonl is readable; listing /r/bad fails the way an unreadable directory does. */
const platform: SessionPlatform = {
  fs: {
    async stat(path) {
      return path.endsWith(".jsonl")
        ? { kind: "file", size: content.length, mtimeMs: 7 }
        : { kind: "dir", size: 0, mtimeMs: 7 };
    },
    async list(dir) {
      if (dir === "/r") {
        return [
          { name: "good", kind: "dir" },
          { name: "bad", kind: "dir" }
        ];
      }
      if (dir === "/r/good") {
        return [{ name: "s.jsonl", kind: "file" }];
      }
      throw Object.assign(new Error(`EACCES: ${dir}`), { code: "EACCES" });
    },
    async *read() {
      yield content;
    }
  }
};

async function discover(root: string, on: SessionPlatform = platform): Promise<(SessionHead | SessionListFailure)[]> {
  const items: (SessionHead | SessionListFailure)[] = [];
  const options = { files: { match: (name: string) => name.endsWith(".jsonl"), maxDepth: 3 }, preview: () => ({}) };
  for await (const item of discoverSessions(on, "demo", root, options)) {
    items.push(item);
  }
  return items;
}

describe("discoverSessions", () => {
  it("reports an unreadable directory as its own failure and keeps the sessions found elsewhere", async () => {
    expect(await discover("/r")).toEqual([
      {
        ref: { agent: "demo", path: "/r/bad" },
        error: expect.objectContaining({ _tag: "ReadFailed", path: "/r/bad", message: "EACCES: /r/bad" })
      },
      { ref: { agent: "demo", path: "/r/good/s.jsonl" }, lastActiveAt: 7, sizeBytes: content.length }
    ]);
  });

  it("reports a root that cannot be listed as one failure", async () => {
    expect(await discover("/r/bad")).toEqual([
      { ref: { agent: "demo", path: "/r/bad" }, error: expect.objectContaining({ _tag: "ReadFailed" }) }
    ]);
  });

  it("reports a root whose stat fails as one failure of the root", async () => {
    // The root cannot even be stat'ed, as when its parent gives no execute permission.
    const denied: SessionPlatform = {
      fs: {
        stat: (path) => Promise.reject(Object.assign(new Error(`EACCES: ${path}`), { code: "EACCES" })),
        list: (dir) => platform.fs.list(dir),
        read: (path, range) => platform.fs.read(path, range)
      }
    };
    expect(await discover("/r", denied)).toEqual([
      {
        ref: { agent: "demo", path: "/r" },
        error: expect.objectContaining({
          _tag: "ReadFailed",
          path: "/r",
          message: "EACCES: /r",
          cause: expect.any(Error)
        })
      }
    ]);
  });

  it("reports a missing root as RootMissing", async () => {
    const absent: SessionPlatform = {
      fs: {
        ...platform.fs,
        stat: (path) => Promise.resolve(path.endsWith(".jsonl") ? { kind: "file", size: 0, mtimeMs: 1 } : undefined)
      }
    };
    expect(await discover("/nowhere", absent)).toEqual([
      { ref: { agent: "demo", path: "/nowhere" }, error: { _tag: "RootMissing", path: "/nowhere" } }
    ]);
  });
});
