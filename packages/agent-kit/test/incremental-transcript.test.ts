import { describe, expect, it } from "vite-plus/test";
import { createMemoryPlatform } from "../src/testing.js";
import { applyTranscriptUpdate, loadTranscript, loadTranscriptIncremental } from "../src/transcript.js";

const encoder = new TextEncoder();

describe("@rivus/agent-kit/transcript incremental reading", () => {
  it("routes Codex and Claude Code sessions incrementally and falls back to reset for non-incremental adapters", async () => {
    const codexPath = "/fake-home/.codex/sessions/2026/12/22/rollout-inc.jsonl";
    const codexInitial = [
      JSON.stringify({
        timestamp: "2026-12-22T01:00:00.000Z",
        type: "session_meta",
        payload: { id: "codex-shell-1", cwd: "/work", cli_version: "0.99.0" }
      }),
      JSON.stringify({
        timestamp: "2026-12-22T01:00:01.000Z",
        type: "turn_context",
        payload: { model: "gpt-5.3-codex" }
      }),
      JSON.stringify({
        timestamp: "2026-12-22T01:00:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          id: "u1",
          role: "user",
          content: [{ type: "input_text", text: "first prompt" }]
        }
      }),
      JSON.stringify({
        timestamp: "2026-12-22T01:00:03.000Z",
        type: "response_item",
        payload: {
          type: "message",
          id: "a1",
          role: "assistant",
          content: [{ type: "output_text", text: "first reply" }]
        }
      }),
      JSON.stringify({
        timestamp: "2026-12-22T01:00:04.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { last_token_usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } }
        }
      }),
      ""
    ].join("\n");

    const codexTail = [
      JSON.stringify({
        timestamp: "2026-12-22T01:00:05.000Z",
        type: "response_item",
        payload: {
          type: "message",
          id: "u2",
          role: "user",
          content: [{ type: "input_text", text: "second prompt" }]
        }
      }),
      JSON.stringify({
        timestamp: "2026-12-22T01:00:06.000Z",
        type: "response_item",
        payload: {
          type: "message",
          id: "a2",
          role: "assistant",
          content: [{ type: "output_text", text: "second reply" }]
        }
      }),
      JSON.stringify({
        timestamp: "2026-12-22T01:00:07.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { last_token_usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 } }
        }
      }),
      ""
    ].join("\n");

    let codexBytes = encoder.encode(codexInitial);
    const geminiPath = "/fake-home/.gemini/tmp/proj/chats/session-2026-12-22-abc.json";
    const geminiJson = JSON.stringify({
      sessionId: "gem-1",
      projectHash: "proj",
      startTime: "2026-12-22T01:00:00.000Z",
      lastUpdated: "2026-12-22T01:00:05.000Z",
      messages: [
        { id: "m1", timestamp: "2026-12-22T01:00:01.000Z", type: "user", content: "hello" },
        { id: "m2", timestamp: "2026-12-22T01:00:02.000Z", type: "gemini", content: "world" }
      ]
    });

    const base = createMemoryPlatform({
      files: {
        [geminiPath]: geminiJson
      }
    });
    const platform = {
      ...base,
      fs: {
        ...base.fs,
        stat: async (path: string, options?: { followSymlinks?: boolean }) => {
          if (path === codexPath) {
            return {
              kind: "file" as const,
              size: codexBytes.byteLength,
              mtimeMs: 1000,
              identity: { dev: 1n, ino: 10n, birthtimeNs: 1000n }
            };
          }
          return base.fs.stat(path, options);
        },
        async *read(path: string, range?: { readonly start: number; readonly end?: number }) {
          if (path === codexPath) {
            const start = range?.start ?? 0;
            const end = Math.min(range?.end ?? codexBytes.byteLength, codexBytes.byteLength);
            if (end > start) {
              yield codexBytes.subarray(start, end);
            }
            return;
          }
          yield* base.fs.read(path, range);
        }
      }
    };

    // Auto-detected Codex session: reset -> append with strict equivalence to loadTranscript.
    const step1 = await loadTranscriptIncremental(platform, { path: codexPath });
    expect(step1.ok).toBe(true);
    if (!step1.ok) {
      return;
    }
    expect(step1.value.kind).toBe("reset");
    let current = applyTranscriptUpdate(undefined, step1.value);

    codexBytes = encoder.encode(`${codexInitial}${codexTail}`);
    const step2 = await loadTranscriptIncremental(platform, { path: codexPath }, { from: step1.value.cursor });
    expect(step2.ok).toBe(true);
    if (!step2.ok) {
      return;
    }
    expect(step2.value.kind).toBe("append");
    if (step2.value.kind !== "append") {
      return;
    }
    expect(step2.value.events.length).toBeGreaterThan(0);
    current = applyTranscriptUpdate(current, step2.value);

    const fullCodex = await loadTranscript(platform, { path: codexPath });
    expect(fullCodex.ok).toBe(true);
    if (fullCodex.ok) {
      expect(current).toEqual(fullCodex.value);
    }

    // Whole-file JSON adapter (gemini-cli) has no incremental support and always returns reset cleanly.
    const g1 = await loadTranscriptIncremental(platform, { agent: "gemini-cli", path: geminiPath });
    expect(g1.ok).toBe(true);
    if (!g1.ok) {
      return;
    }
    expect(g1.value.kind).toBe("reset");
    const g2 = await loadTranscriptIncremental(
      platform,
      { agent: "gemini-cli", path: geminiPath },
      { from: g1.value.cursor }
    );
    expect(g2.ok).toBe(true);
    if (!g2.ok) {
      return;
    }
    expect(g2.value.kind).toBe("reset");
    if (g2.value.kind !== "reset") {
      return;
    }
    const fullGemini = await loadTranscript(platform, { agent: "gemini-cli", path: geminiPath });
    expect(fullGemini.ok).toBe(true);
    if (fullGemini.ok) {
      expect(g2.value.transcript).toEqual(fullGemini.value);
    }
  });
});
