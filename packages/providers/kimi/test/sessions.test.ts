import { fileURLToPath } from "node:url";

import { isSessionHead, type SessionListFailure, type SessionPlatform } from "@rivus/agent-kit-sessions/public";
import { createMemoryPlatform, unreadableDirectory } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { readTree } from "../../../testing/test/support.js";
import { kimiSessionAdapter } from "../src/sessions.js";

// The fixture tree under `/kimi/sessions/wd_demo_111111111111`, plus a copy of one of its sessions under a second
// work directory, so a failing directory under the first leaves something to list.
const root = "/kimi/sessions";
const work = `${root}/wd_demo_111111111111`;
const copy = `${root}/wd_other_222222222222/session_copy/agents/main/wire.jsonl`;
const wireOf = (session: string): string => `${work}/${session}/agents/main/wire.jsonl`;
const files = await readTree(fileURLToPath(new URL("fixtures", import.meta.url)), "/kimi");
const base = createMemoryPlatform({
  files: { ...files, [copy]: files[wireOf("session_demo-1")]! },
  chunkSize: 1000
});

/** The session paths `discover` lists under the root, and the failure items it yields beside them. */
async function discover(platform: SessionPlatform): Promise<{ heads: string[]; failures: SessionListFailure[] }> {
  const heads: string[] = [];
  const failures: SessionListFailure[] = [];
  for await (const item of kimiSessionAdapter.discover(platform, root)) {
    if (isSessionHead(item)) {
      heads.push(item.ref.path);
    } else {
      failures.push(item);
    }
  }
  return { heads: heads.toSorted(), failures };
}

/** The fixture platform on which `list` of `dir` rejects with `ENOENT`, as a directory gone since the root listed it. */
function listFails(dir: string): SessionPlatform {
  const { fs } = base;
  return {
    fs: {
      stat: (path, options) => fs.stat(path, options),
      list: (target) =>
        target === dir
          ? Promise.reject(
              Object.assign(new Error(`ENOENT: no such file or directory, scandir '${dir}'`), {
                code: "ENOENT",
                path: dir
              })
            )
          : fs.list(target),
      read: (path, range) => fs.read(path, range)
    }
  };
}

describe("kimi discover below its work directories", () => {
  it("skips a work directory removed since the root listed it", async () => {
    const { heads, failures } = await discover(listFails(work));
    expect(failures).toEqual([]);
    expect(heads).toEqual([copy]);
  });

  it("reports a work directory it cannot list and goes on with the others", async () => {
    const { heads, failures } = await discover(unreadableDirectory(base, work, { list: true, enter: true }));
    expect(failures).toEqual([
      {
        ref: { agent: "kimi", path: work },
        error: {
          _tag: "ReadFailed",
          path: work,
          message: `EACCES: permission denied, scandir '${work}'`,
          cause: expect.any(Error)
        }
      }
    ]);
    expect(heads).toEqual([copy]);
  });

  it("reports a session directory it cannot enter and goes on with the other sessions", async () => {
    const session = `${work}/session_demo-2`;
    const { heads, failures } = await discover(unreadableDirectory(base, session, { list: true, enter: true }));
    expect(failures).toEqual([
      {
        ref: { agent: "kimi", path: wireOf("session_demo-2") },
        error: {
          _tag: "ReadFailed",
          path: wireOf("session_demo-2"),
          message: `EACCES: permission denied, stat '${wireOf("session_demo-2")}'`,
          cause: expect.any(Error)
        }
      }
    ]);
    expect(heads).toEqual([wireOf("session_demo-1"), wireOf("session_demo-3"), copy]);
  });
});
