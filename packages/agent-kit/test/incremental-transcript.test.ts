import { describe, expect, it } from "vite-plus/test";
import { ok } from "../src/catalog.js";
import { createMemoryPlatform } from "../src/testing.js";
import { applyTranscriptUpdate, loadTranscript, loadTranscriptIncremental } from "../src/transcript.js";

const enc = new TextEncoder();
const cxLine = (s: number, type: string, payload: unknown) =>
  JSON.stringify({ timestamp: `2026-12-22T01:00:0${s}Z`, type, payload }) + "\n";
const msg = (s: number, id: string, role: "user" | "assistant", text: string) =>
  cxLine(s, "response_item", {
    type: "message",
    id,
    role,
    content: [{ type: role === "user" ? "input_text" : "output_text", text }]
  });
const tok = (s: number, i: number, o: number) =>
  cxLine(s, "event_msg", {
    type: "token_count",
    info: { last_token_usage: { input_tokens: i, output_tokens: o, total_tokens: i + o } }
  });

describe("@rivus/agent-kit/transcript incremental reading", () => {
  it("appends built-in sessions and falls back to reset for non-incremental adapters", async () => {
    const cxPath = "/fake-home/.codex/sessions/2026/12/22/rollout-inc.jsonl";
    const gemPath = "/fake-home/.gemini/tmp/p/chats/session-1.json";
    const head =
      cxLine(0, "session_meta", { id: "cx-1", cwd: "/work" }) +
      cxLine(1, "turn_context", { model: "gpt-5.3-codex" }) +
      msg(2, "u1", "user", "hi") +
      msg(3, "a1", "assistant", "yo") +
      tok(4, 10, 5);
    let bytes = enc.encode(head);
    const gem =
      '{"sessionId":"g1","projectHash":"p","startTime":"2026-12-22T01:00:00Z","messages":[{"id":"m1","timestamp":"2026-12-22T01:00:01Z","type":"user","content":"hi"}]}';
    const base = createMemoryPlatform({ files: { [gemPath]: gem } });
    const id = { dev: 1n, ino: 9n, birthtimeNs: 1n };
    const platform = {
      ...base,
      fs: {
        ...base.fs,
        stat: async (p: string, o?: { followSymlinks?: boolean }) =>
          p === cxPath
            ? { kind: "file" as const, size: bytes.byteLength, mtimeMs: 1, identity: id }
            : base.fs.stat(p, o),
        async *read(p: string, r?: { readonly start: number; readonly end?: number }) {
          if (p !== cxPath) {
            yield* base.fs.read(p, r);
            return;
          }
          const end = Math.min(r?.end ?? bytes.byteLength, bytes.byteLength);
          if (end > (r?.start ?? 0)) {
            yield bytes.subarray(r?.start ?? 0, end);
          }
        }
      }
    };

    const s1 = await loadTranscriptIncremental(platform, { path: cxPath });
    expect(s1.ok && s1.value.kind).toBe("reset");
    bytes = enc.encode(head + msg(5, "u2", "user", "next") + msg(6, "a2", "assistant", "ok") + tok(7, 20, 8));
    const s2 = await loadTranscriptIncremental(platform, { path: cxPath }, s1.ok ? { from: s1.value.cursor } : {});
    expect(s2.ok && s2.value.kind).toBe("append");
    const full = await loadTranscript(platform, { path: cxPath });
    if (s1.ok && s2.ok && full.ok) {
      expect(applyTranscriptUpdate(applyTranscriptUpdate(undefined, s1.value), s2.value)).toEqual(full.value);
    }

    const g1 = await loadTranscriptIncremental(platform, { agent: "gemini-cli", path: gemPath });
    const g2 = await loadTranscriptIncremental(
      platform,
      { agent: "gemini-cli", path: gemPath },
      g1.ok ? { from: g1.value.cursor } : {}
    );
    const fullG = await loadTranscript(platform, { agent: "gemini-cli", path: gemPath });
    expect(g1.ok && g1.value.kind).toBe("reset");
    expect(g2.ok && g2.value.kind === "reset" && g2.value.transcript).toEqual(fullG.ok && fullG.value);
  });

  it("routes incremental calls through providers overrides", async () => {
    const path = "/fake-home/.gemini/override.json";
    const custom = {
      agent: "gemini-cli",
      session: { id: "o1", startedAt: 1, endedAt: 1 },
      capabilities: [],
      agents: [{ id: "main" }],
      events: [],
      skipped: []
    };
    const sessions = {
      specificationVersion: "sessions-v1" as const,
      agent: "gemini-cli",
      displayName: "Override",
      capabilities: [],
      roots: () => [],
      async *discover() {},
      detect: async () => true,
      load: async () => ok(custom),
      loadIncremental: async () => ok({ kind: "reset" as const, transcript: custom, state: undefined })
    };
    const res = await loadTranscriptIncremental(
      createMemoryPlatform({ files: { [path]: "{}" } }),
      { agent: "gemini-cli", path },
      { providers: [{ id: "gemini-cli", sessions }] }
    );
    expect(res.ok && res.value.kind === "reset" && res.value.transcript).toEqual(custom);
  });
});
