import { describe, expect, it } from "vite-plus/test";

import type { SourcePointer } from "@rivus/agent-kit-sessions/spi";
import { opencodeMessageUsage } from "./usage.js";

const source: SourcePointer = { file: "msg_a.json", offset: 0, length: 10, line: 1 };

const row = (extra: { readonly id?: string; readonly sessionId?: string; readonly settledAt?: number } = {}) => ({
  ...extra,
  source
});

describe("opencode message usage", () => {
  it("counts a finished assistant message, adding the cache and reasoning back", () => {
    expect(
      opencodeMessageUsage(
        {
          id: "msg_a",
          role: "assistant",
          sessionID: "ses",
          modelID: "m",
          providerID: "p",
          cost: 0.5,
          time: { created: 1000, completed: 2000 },
          tokens: { input: 10, output: 5, reasoning: 2, total: 19, cache: { read: 3, write: 1 } }
        },
        row()
      )
    ).toEqual(
      expect.objectContaining({
        requestId: "msg_a",
        sessionId: "ses",
        model: "m",
        provider: "p",
        costUsd: 0.5,
        costSource: "agent",
        timestamp: 2000,
        durationMs: 1000,
        usage: {
          inputTokens: 14,
          outputTokens: 7,
          totalTokens: 19,
          cacheReadTokens: 3,
          cacheWriteTokens: 1,
          reasoningTokens: 2
        }
      })
    );
  });

  it("records the request's duration as completed − created, and leaves it absent without a sound span", () => {
    const record = (time: unknown): ReturnType<typeof opencodeMessageUsage> =>
      opencodeMessageUsage({ role: "assistant", tokens: { input: 1, output: 1 }, time }, row({ settledAt: 5000 }));
    expect(record({ created: 1000, completed: 2500 })).toMatchObject({ durationMs: 1500 });
    expect(record({ created: 1000, completed: 1000 })).toMatchObject({ durationMs: 0 });
    // No completion, a completion before the creation, or a time that is not a finite number: no duration.
    for (const time of [
      { created: 1000 },
      { completed: 2000 },
      {},
      { created: 2000, completed: 1000 },
      { created: "1000", completed: 2000 },
      { created: 1000, completed: Number.NaN },
      { created: Number.POSITIVE_INFINITY, completed: Number.POSITIVE_INFINITY }
    ]) {
      expect(record(time)).not.toHaveProperty("durationMs");
    }
  });

  it("leaves a message out when it is not an object, is no assistant, or has no token counts", () => {
    for (const value of [null, 5, "assistant", { role: "user" }, { role: "assistant", tokens: "10" }]) {
      expect(opencodeMessageUsage(value, row({ settledAt: 1000 }))).toBeUndefined();
    }
  });

  it("reports a running message, and settles it at its creation or the row's time", () => {
    const message = { role: "assistant", tokens: { input: 1, output: 1 } };
    expect(opencodeMessageUsage(message, row())).toBe("running");
    expect(opencodeMessageUsage({ ...message, time: { created: 1000 } }, row())).toBe("running");
    expect(opencodeMessageUsage({ ...message, time: { created: 1000 } }, row({ settledAt: 5000 }))).toMatchObject({
      timestamp: 1000
    });
    expect(opencodeMessageUsage(message, row({ settledAt: 5000 }))).toMatchObject({ timestamp: 5000 });
    expect(
      opencodeMessageUsage({ ...message, time: { created: 1000, completed: "soon" } }, row({ settledAt: 5000 }))
    ).toMatchObject({ timestamp: 1000 });
  });

  it("reads a field of an unexpected type as absent", () => {
    const record = opencodeMessageUsage(
      { role: "assistant", sessionID: 5, tokens: { input: 1, cache: "no" } },
      row({ sessionId: "ses", settledAt: 5000 })
    );
    expect(record).toMatchObject({ sessionId: "ses", usage: { inputTokens: 1 } });
    expect(record).not.toHaveProperty("model");
    const bare = opencodeMessageUsage(
      { role: "assistant", modelID: "", providerID: "", cost: "1", tokens: { input: 1, output: 1 } },
      row({ settledAt: 5000 })
    );
    expect(bare).not.toHaveProperty("model");
    expect(bare).not.toHaveProperty("provider");
    expect(bare).not.toHaveProperty("costUsd");
    expect(
      opencodeMessageUsage({ role: "assistant", tokens: { input: 1, output: 1 } }, row({ settledAt: 5000 }))
    ).toMatchObject({ sessionId: "unknown" });
  });

  it("reads OpenCode v2 session_message rows using row.type and nested model metadata", () => {
    expect(
      opencodeMessageUsage(
        {
          model: { id: "gemini-4-neon", providerID: "google-ai-plan", variant: "xhigh" },
          cost: 0,
          time: { created: 1000, completed: 2500 },
          tokens: { input: 100, output: 20, reasoning: 30, cache: { read: 400, write: 0 } }
        },
        { id: "msg_v2", sessionId: "ses_v2", type: "assistant", created: 1000, source }
      )
    ).toEqual(
      expect.objectContaining({
        requestId: "msg_v2",
        sessionId: "ses_v2",
        model: "gemini-4-neon",
        provider: "google-ai-plan",
        costUsd: 0,
        costSource: "agent",
        timestamp: 2500,
        durationMs: 1500,
        usage: {
          inputTokens: 500,
          outputTokens: 50,
          totalTokens: 550,
          cacheReadTokens: 400,
          cacheWriteTokens: 0,
          reasoningTokens: 30
        }
      })
    );
    for (const type of ["user", "idle", "system", "synthetic"]) {
      expect(
        opencodeMessageUsage(
          {
            role: "assistant",
            time: { created: 1000, completed: 2000 },
            tokens: { input: 5, output: 2 }
          },
          { type, source }
        )
      ).toBeUndefined();
    }
    // Row type wins over a conflicting JSON role, and v1 rows without row.type ignore v2-only fields.
    expect(
      opencodeMessageUsage(
        { role: "user", time: { created: 1000, completed: 2000 }, tokens: { input: 5, output: 2 } },
        { id: "msg_override", type: "assistant", source }
      )
    ).toMatchObject({ requestId: "msg_override", usage: { inputTokens: 5, outputTokens: 2 } });
    expect(
      opencodeMessageUsage(
        { role: "compaction", status: "completed", time: { created: 1000 }, tokens: { input: 5, output: 2 } },
        row()
      )
    ).toBeUndefined();
    expect(
      opencodeMessageUsage(
        {
          role: "assistant",
          model: { id: "nested", providerID: "p" },
          time: { created: 1000, completed: 2000 },
          tokens: { input: 1, output: 1 }
        },
        row()
      )
    ).not.toHaveProperty("model");
  });

  it("counts completed or errored v2 compaction rows with tokens and does not settle running ones early", () => {
    expect(
      opencodeMessageUsage(
        {
          status: "completed",
          reason: "auto",
          model: { id: "gemini-4-neon", providerID: "google-ai-plan" },
          cost: 0,
          time: { created: 3000 },
          tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 80, write: 0 } }
        },
        { id: "msg_cmp", sessionId: "ses_v2", type: "compaction", created: 3000, source }
      )
    ).toEqual(
      expect.objectContaining({
        requestId: "msg_cmp",
        sessionId: "ses_v2",
        model: "gemini-4-neon",
        provider: "google-ai-plan",
        timestamp: 3000,
        usage: {
          inputTokens: 90,
          outputTokens: 7,
          totalTokens: 97,
          cacheReadTokens: 80,
          cacheWriteTokens: 0,
          reasoningTokens: 2
        }
      })
    );
    for (const status of ["error", "failed"]) {
      expect(
        opencodeMessageUsage(
          { status, time: { created: 3000 }, tokens: { input: 4, output: 2 } },
          { id: `msg_cmp_${status}`, type: "compaction", created: 3000, source }
        )
      ).toMatchObject({ requestId: `msg_cmp_${status}`, timestamp: 3000, usage: { inputTokens: 4, outputTokens: 2 } });
    }
    // Migrated v1 compaction rows carry status:"completed" without tokens.
    expect(
      opencodeMessageUsage(
        { status: "completed", reason: "manual", time: { created: 3000 } },
        { id: "msg_cmp_old", sessionId: "ses_v2", type: "compaction", created: 3000, source }
      )
    ).toBeUndefined();
    // An in-flight compaction waits even if time.completed is present, settling only when the decode is final.
    const inFlight = {
      status: "running",
      time: { created: 3000, completed: 3500 },
      tokens: { input: 1, output: 1 }
    };
    expect(opencodeMessageUsage(inFlight, { id: "msg_cmp_run", type: "compaction", source })).toBe("running");
    const settled = opencodeMessageUsage(inFlight, { id: "msg_cmp_run", type: "compaction", settledAt: 4000, source });
    expect(settled).toMatchObject({ timestamp: 3000 });
    expect(settled).not.toHaveProperty("durationMs");
  });
});
