import { describe, expect, it } from "vite-plus/test";
import { ok } from "@rivus/agent-kit-catalog/public";

import { applyTranscriptUpdate } from "../../domain/transcript/services/apply-transcript-update.js";
import type { Transcript } from "../../domain/transcript/value-objects/transcript.js";
import type { SessionAdapter, SessionPlatform } from "../spi.js";
import { loadTranscriptIncremental } from "./load-transcript.js";

const encoder = new TextEncoder();

function memoryPlatform(files: Record<string, string>): SessionPlatform {
  return {
    fs: {
      stat: async (path) =>
        path in files ? { kind: "file" as const, size: encoder.encode(files[path]).byteLength, mtimeMs: 1 } : undefined,
      list: async () => [],
      async *read(path) {
        if (path in files) {
          yield encoder.encode(files[path]);
        }
      }
    }
  };
}

function makeTranscript(agent: string, path: string, texts: readonly string[]): Transcript {
  return {
    agent,
    session: { id: "s1", startedAt: 100, endedAt: 100 + texts.length },
    capabilities: [],
    agents: [{ id: "main" }],
    events: texts.map((text, index) => ({
      id: `e${index + 1}`,
      seq: index,
      ts: 100 + index,
      kind: "user" as const,
      payload: { text },
      source: { file: path, offset: index * 10, length: 9, line: index + 1 },
      original: { text }
    })),
    skipped: []
  };
}

describe("loadTranscriptIncremental", () => {
  it("falls back cleanly to reset when an adapter does not implement loadIncremental", async () => {
    const platform = memoryPlatform({ "/a.jsonl": "line1\n" });
    const adapter: SessionAdapter = {
      specificationVersion: "sessions-v1",
      agent: "plain-agent",
      displayName: "Plain",
      capabilities: [],
      roots: () => [],
      async *discover() {},
      detect: async () => true,
      load: async (_platform, ref) => ok(makeTranscript("plain-agent", ref.path, ["one"]))
    };
    const providers = {
      sessions: { "plain-agent": adapter },
      identity: { "plain-agent": { id: "plain-agent", displayName: "Plain", aliases: [] } }
    };

    const first = await loadTranscriptIncremental(platform, { agent: "plain-agent", path: "/a.jsonl" }, { providers });
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    expect(first.value.kind).toBe("reset");
    expect(first.value.cursor).toEqual({ agent: "plain-agent", path: "/a.jsonl" });

    const second = await loadTranscriptIncremental(
      platform,
      { agent: "plain-agent", path: "/a.jsonl" },
      { providers, from: first.value.cursor }
    );
    expect(second.ok).toBe(true);
    if (!second.ok) {
      return;
    }
    expect(second.value.kind).toBe("reset");
  });

  it("advances opaque cursor state linearly and falls back to reset on cursor reuse, forgery, or path mismatch", async () => {
    const platform = memoryPlatform({
      "/a.jsonl": "line1\n",
      "/b.jsonl": "line1\n"
    });
    const receivedStates: unknown[] = [];

    const adapter: SessionAdapter = {
      specificationVersion: "sessions-v1",
      agent: "inc-agent",
      displayName: "Incremental",
      capabilities: [],
      roots: () => [],
      async *discover() {},
      detect: async () => true,
      load: async (_platform, ref) => ok(makeTranscript("inc-agent", ref.path, ["one"])),
      loadIncremental: async (_platform, ref, options) => {
        receivedStates.push(options?.state);
        if (options?.state === undefined) {
          return ok({
            kind: "reset",
            transcript: makeTranscript("inc-agent", ref.path, ["one"]),
            state: { count: 1 }
          });
        }
        const prev = options.state as { count: number };
        const nextCount = prev.count + 1;
        return ok({
          kind: "append",
          agent: "inc-agent",
          session: { id: "s1", startedAt: 100, endedAt: 100 + nextCount },
          capabilities: [],
          agents: [{ id: "main" }],
          events: [
            {
              id: `e${nextCount}`,
              seq: prev.count,
              ts: 100 + prev.count,
              kind: "user",
              payload: { text: `step-${nextCount}` },
              source: { file: ref.path, offset: prev.count * 10, length: 9, line: nextCount },
              original: { text: `step-${nextCount}` }
            }
          ],
          skipped: [],
          state: { count: nextCount }
        });
      }
    };
    const providers = {
      sessions: { "inc-agent": adapter },
      identity: { "inc-agent": { id: "inc-agent", displayName: "Incremental", aliases: [] } }
    };

    const r1 = await loadTranscriptIncremental(platform, { agent: "inc-agent", path: "/a.jsonl" }, { providers });
    expect(r1.ok).toBe(true);
    if (!r1.ok) {
      return;
    }
    expect(r1.value.kind).toBe("reset");
    let current = applyTranscriptUpdate(undefined, r1.value);

    // Linear advance uses the opaque cursor state.
    const r2 = await loadTranscriptIncremental(
      platform,
      { agent: "inc-agent", path: "/a.jsonl" },
      { providers, from: r1.value.cursor }
    );
    expect(r2.ok).toBe(true);
    if (!r2.ok) {
      return;
    }
    expect(r2.value.kind).toBe("append");
    current = applyTranscriptUpdate(current, r2.value);
    expect(current.events.map((e) => e.id)).toEqual(["e1", "e2"]);

    // Reusing an already-consumed cursor falls back safely to reset (state === undefined).
    const reused = await loadTranscriptIncremental(
      platform,
      { agent: "inc-agent", path: "/a.jsonl" },
      { providers, from: r1.value.cursor }
    );
    expect(reused.ok && reused.value.kind === "reset").toBe(true);

    // Passing a cursor for a different path falls back safely to reset.
    const mismatchedPath = await loadTranscriptIncremental(
      platform,
      { agent: "inc-agent", path: "/b.jsonl" },
      { providers, from: r2.value.cursor }
    );
    expect(mismatchedPath.ok && mismatchedPath.value.kind === "reset").toBe(true);

    // Passing a forged cursor falls back safely to reset.
    const forged = await loadTranscriptIncremental(
      platform,
      { agent: "inc-agent", path: "/a.jsonl" },
      { providers, from: { agent: "inc-agent", path: "/a.jsonl" } }
    );
    expect(forged.ok && forged.value.kind === "reset").toBe(true);

    expect(receivedStates).toEqual([undefined, { count: 1 }, undefined, undefined, undefined]);
  });

  it("returns SessionNotFound and respects AbortSignal", async () => {
    const platform = memoryPlatform({ "/a.jsonl": "line1\n" });
    const providers = { sessions: {}, identity: {} };

    const missing = await loadTranscriptIncremental(platform, { path: "/missing.jsonl" }, { providers });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error._tag).toBe("SessionNotFound");
    }

    const controller = new AbortController();
    const reason = new Error("stop");
    controller.abort(reason);
    await expect(
      loadTranscriptIncremental(platform, { path: "/a.jsonl" }, { providers, signal: controller.signal })
    ).rejects.toBe(reason);
  });
});
