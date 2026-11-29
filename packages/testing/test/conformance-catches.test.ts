import { builtinSessionAdapters } from "./providers.js";
import { claudeCodeSessions } from "../../providers/claude-code/test/support.js";
import { fileURLToPath } from "node:url";

import {
  isSessionHead,
  readText,
  type SessionAdapter,
  type SessionListFailure,
  type Transcript
} from "@rivus/agent-kit-sessions/public";
import { describe, expect, it } from "vite-plus/test";

import { createMemoryPlatform } from "../src/memory-platform.js";
import { oversizedSession, sessionAdapterConformance } from "../src/session-adapter-conformance.js";
import { readTree } from "./support.js";

// Each broken adapter differs from the Claude Code one in a single way; the named check must reject it.

const claude = builtinSessionAdapters["claude-code"];
const platform = createMemoryPlatform({
  files: {
    ...(await readTree(
      fileURLToPath(new URL("../../providers/claude-code/test/fixtures/sessions/conformance", import.meta.url)),
      "/c"
    )),
    "/big/session.jsonl": oversizedSession('{"type":"user","sessionId":"b","message":{"content":"x"}}')
  }
});
const fixtures = {
  platform,
  root: "/c",
  sessions: claudeCodeSessions("/c"),
  oversized: { root: "/big", file: "/big/session.jsonl" }
};

function withLoad(change: (transcript: Transcript) => void): SessionAdapter {
  return {
    ...claude,
    async load(on, ref, options) {
      const transcript = await claude.load(on, ref, options);
      if (transcript.ok) {
        change(transcript.value);
      }
      return transcript;
    }
  };
}

async function failure(adapter: SessionAdapter, name: string): Promise<string> {
  const check = sessionAdapterConformance(adapter, fixtures).find((candidate) => candidate.name === name);
  expect(check).toBeDefined();
  try {
    await check!.run();
  } catch (error) {
    return (error as Error).message;
  }
  return "passed";
}

describe("sessionAdapterConformance", () => {
  it("allows boundaries without replacement metadata but still validates any shadow links they emit", async () => {
    const boundaryFixtures = {
      ...fixtures,
      sessions: fixtures.sessions.map((session) => ({ ...session, compactionShadowing: false }))
    };
    const runShadowing = (adapter: SessionAdapter) =>
      sessionAdapterConformance(adapter, boundaryFixtures)
        .find((check) => check.name === "points shadowedBy at a later compaction on the same lane")!
        .run();
    await expect(
      runShadowing(withLoad((transcript) => transcript.events.forEach((event) => delete event.shadowedBy)))
    ).resolves.toBeUndefined();
    await expect(
      runShadowing(
        withLoad((transcript) => {
          transcript.events[0]!.shadowedBy = "missing";
        })
      )
    ).rejects.toThrow("is not a compaction");
  });

  it("rejects a discover that reads whole files", async () => {
    const greedy: SessionAdapter = {
      ...claude,
      async *discover(on, root, options) {
        for await (const item of claude.discover(on, root, options)) {
          await readText(on, item.ref.path);
          yield item;
        }
      }
    };
    const name = "reads at most 64 KB from each end of a large session";
    expect(await failure(claude, name)).toBe("passed");
    expect(await failure(greedy, name)).toMatch(/read \d+ bytes/);
  });

  const requests = (t: Transcript) => t.events.filter((event) => event.kind === "request");
  it.each<[string, string, (transcript: Transcript) => void]>([
    ["a dropped record", "accounts for every input record", (t) => void t.events.splice(0, 1)],
    ["a wrong seq", "seq matches the event index", (t) => void (t.events[1]!.seq = 0)],
    [
      "a dangling parent",
      "resolves every reference between events and lanes",
      (t) => void (t.events[0]!.parentId = "x")
    ],
    [
      "a spawnEventId that names a missing event",
      "resolves every reference between events and lanes",
      (t) => {
        const lane = t.agents.find((agent) => agent.spawnEventId !== undefined);
        if (lane) {
          lane.spawnEventId = "missing";
        }
      }
    ],
    ["an unknown lane", "resolves every reference between events and lanes", (t) => void (t.events[0]!.agentId = "x")],
    [
      "a missing orphan flag",
      "pairs tool results or flags them orphan",
      (t) => void (t.events.find((event) => event.kind === "tool_call")!.payload.callId = "renamed")
    ],
    [
      "an undeclared capability",
      "shows each claimed capability and no undeclared one",
      (t) => void t.capabilities.push("systemPrompt")
    ],
    [
      "null usage",
      "shows each claimed capability and no undeclared one",
      // A broken adapter writes what the payload type forbids.
      (t) => requests(t).forEach((event) => void Object.assign(event.payload, { usage: null }))
    ],
    [
      "no shadowing after a compaction",
      "points shadowedBy at a later compaction on the same lane",
      (t) => t.events.forEach((event) => delete event.shadowedBy)
    ],
    [
      "a shifted source pointer",
      "reads each source pointer back to original",
      (t) => void (t.events[0]!.source = { ...t.events[0]!.source, offset: t.events[0]!.source.offset + 1 })
    ]
  ])("rejects %s through the check that owns it", async (_defect, name, change) => {
    expect(await failure(claude, name)).toBe("passed");
    expect(await failure(withLoad(change), name)).not.toBe("passed");
  });

  /** An adapter whose `discover` yields Claude Code's heads and rewrites each of its failure items. */
  function withFailures(rewrite: (item: SessionListFailure) => SessionListFailure): SessionAdapter {
    return {
      ...claude,
      async *discover(on, root, options) {
        for await (const item of claude.discover(on, root, options)) {
          yield isSessionHead(item) ? item : rewrite(item);
        }
      }
    };
  }

  const unreadable = "reports an unreadable root as one ReadFailed for the root";
  it("rejects a discover that reads an unreadable root as empty", async () => {
    const silent: SessionAdapter = {
      ...claude,
      async *discover(on, root, options) {
        for await (const item of claude.discover(on, root, options)) {
          if (isSessionHead(item)) {
            yield item;
          }
        }
      }
    };
    expect(await failure(claude, unreadable)).toBe("passed");
    expect(await failure(silent, unreadable)).toMatch(/^discover of an unreadable root: 0 items/);
  });

  it("rejects an unreadable root reported by a path below it, as RootMissing, or without its cause", async () => {
    const below = withFailures((item) => ({
      ref: { ...item.ref, path: `${item.ref.path}/opencode.db` },
      error: { _tag: "ReadFailed", path: `${item.error.path}/opencode.db`, message: "EACCES", cause: new Error() }
    }));
    expect(await failure(below, unreadable)).toMatch(/failure names .*opencode\.db, not the root/);
    const missing = withFailures((item) => ({ ref: item.ref, error: { _tag: "RootMissing", path: item.error.path } }));
    expect(await failure(missing, unreadable)).toMatch(/root reported as RootMissing/);
    const causeless = withFailures((item) => ({
      ref: item.ref,
      error: { _tag: "ReadFailed", path: item.error.path, message: "EACCES" }
    }));
    expect(await failure(causeless, unreadable)).toMatch(/ReadFailed has no cause/);
  });

  it("rejects a missing root reported as ReadFailed", async () => {
    const name = "reports a missing root as RootMissing";
    const readFailed = withFailures((item) => ({
      ref: item.ref,
      error: { _tag: "ReadFailed", path: item.error.path, message: "gone", cause: new Error() }
    }));
    expect(await failure(claude, name)).toBe("passed");
    expect(await failure(readFailed, name)).toMatch(/missing root reported as ReadFailed/);
  });

  it("rejects a discover that returns instead of rejecting after an abort", async () => {
    const name = "rejects with signal.reason when aborted on an unreadable root";
    const stubborn: SessionAdapter = {
      ...claude,
      async *discover(on, root, options) {
        try {
          yield* claude.discover(on, root, options);
        } catch (error) {
          if (!options?.signal?.aborted) {
            throw error;
          }
        }
      }
    };
    expect(await failure(claude, name)).toBe("passed");
    expect(await failure(stubborn, name)).toMatch(/completed after the abort/);
  });
});
