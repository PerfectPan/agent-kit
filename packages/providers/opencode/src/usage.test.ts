import type { SourcePointer } from "@rivus/agent-kit-sessions/spi";
import { describe, expect, it } from "vite-plus/test";

import {
  LONGEST_MESSAGE_MS,
  RUNNING_IDS,
  createOpencodeSettlement,
  opencodeMessageUsage,
  opencodeQueryFloor,
  type OpencodeTableRow
} from "./usage.js";

const source: SourcePointer = { file: "msg_a.json", offset: 0, length: 10, line: 1 };

const messageRow = (
  extra: { readonly id?: string; readonly sessionId?: string; readonly settledAt?: number } = {}
) => ({
  ...extra,
  source
});

/**
 * One `message` row: opencode names each message after its row, so the id is a number in a string, which the
 * watermark and the running/reported memories compare.
 */
const tableRow = (id: string, updated: number, completed?: number, created = 1000): OpencodeTableRow => ({
  id,
  row: Number(id),
  updated,
  created,
  sessionId: "s",
  data: JSON.stringify({
    role: "assistant",
    id,
    sessionID: "s",
    time: completed === undefined ? undefined : { completed },
    tokens: { input: 1, output: 1, total: 2 }
  })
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
        messageRow()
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
      opencodeMessageUsage(
        { role: "assistant", tokens: { input: 1, output: 1 }, time },
        messageRow({ settledAt: 5000 })
      );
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
      expect(opencodeMessageUsage(value, messageRow({ settledAt: 1000 }))).toBeUndefined();
    }
  });

  it("reports a running message, and settles it at its creation or the row's time", () => {
    const message = { role: "assistant", tokens: { input: 1, output: 1 } };
    expect(opencodeMessageUsage(message, messageRow())).toBe("running");
    expect(opencodeMessageUsage({ ...message, time: { created: 1000 } }, messageRow())).toBe("running");
    expect(
      opencodeMessageUsage({ ...message, time: { created: 1000 } }, messageRow({ settledAt: 5000 }))
    ).toMatchObject({
      timestamp: 1000
    });
    expect(opencodeMessageUsage(message, messageRow({ settledAt: 5000 }))).toMatchObject({ timestamp: 5000 });
    expect(
      opencodeMessageUsage({ ...message, time: { created: 1000, completed: "soon" } }, messageRow({ settledAt: 5000 }))
    ).toMatchObject({ timestamp: 1000 });
  });

  it("reads a field of an unexpected type as absent", () => {
    const record = opencodeMessageUsage(
      { role: "assistant", sessionID: 5, tokens: { input: 1, cache: "no" } },
      messageRow({ sessionId: "ses", settledAt: 5000 })
    );
    expect(record).toMatchObject({ sessionId: "ses", usage: { inputTokens: 1 } });
    expect(record).not.toHaveProperty("model");
    const bare = opencodeMessageUsage(
      { role: "assistant", modelID: "", providerID: "", cost: "1", tokens: { input: 1, output: 1 } },
      messageRow({ settledAt: 5000 })
    );
    expect(bare).not.toHaveProperty("model");
    expect(bare).not.toHaveProperty("provider");
    expect(bare).not.toHaveProperty("costUsd");
    expect(
      opencodeMessageUsage({ role: "assistant", tokens: { input: 1, output: 1 } }, messageRow({ settledAt: 5000 }))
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
        messageRow()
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
        messageRow()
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

describe("opencode settlement", () => {
  it("reports a finished message once, and a running one when the page that finishes it arrives", () => {
    const settlement = createOpencodeSettlement("opencode.db", { final: false });
    expect(settlement.position()).toEqual({ row: 0, updated: 0, id: "" });
    expect(settlement.push([tableRow("1", 10, 10)])).toHaveLength(1);
    expect(settlement.push([tableRow("1", 11, 11)])).toHaveLength(0);
    expect(settlement.push([tableRow("2", 12)])).toHaveLength(0);
    expect(settlement.runningIds()).toEqual(["2"]);
    expect(settlement.push([tableRow("2", 13, 13)])).toHaveLength(1);
    expect(settlement.push([tableRow("3", 14)])).toHaveLength(0);
    expect(settlement.runningIds()).toEqual(["3"]);
  });

  it("follows the newest change through the first pass, then hands the position to the queries", () => {
    const settlement = createOpencodeSettlement("opencode.db", { final: false });
    settlement.push([tableRow("1", 5, 1), tableRow("2", 3, 1)]);
    expect(settlement.position()).toEqual({ row: 2, updated: 5, id: "1" });
    settlement.endByRow();
    expect(settlement.position().row).toBeUndefined();
    settlement.push([tableRow("9", 7, 1)]);
    expect(settlement.position()).toEqual({ updated: 7, id: "9" });
  });

  it("reports a message that never finished at its creation time once the decode is final", () => {
    const settlement = createOpencodeSettlement("opencode.db", { final: true });
    const records = settlement.push([tableRow("1", 10, undefined, 1234)]);
    expect(records).toHaveLength(1);
    expect(records[0]?.timestamp).toBe(1234);
    expect(settlement.runningIds()).toEqual([]);
  });

  it("continues from a saved state, reading a field of an unexpected type as absent", () => {
    const first = createOpencodeSettlement("opencode.db", { final: false });
    first.push([tableRow("1", 10, 1), tableRow("2", 11, 1)]);
    first.push([tableRow("3", 12)]);
    const saved = first.save() as { updated: unknown; id: unknown; reported: unknown; running: unknown };
    expect(saved).toMatchObject({ updated: 12, id: "3", row: 3 });
    const resumed = createOpencodeSettlement("opencode.db", {
      state: { ...saved, updated: "12", id: 3, reported: ["2", 5, "1"], running: "3" },
      final: false
    });
    expect(resumed.position()).toEqual({ row: 3, updated: 0, id: "" });
    expect(resumed.runningIds()).toEqual([]);
    // A still-remembered id counts again only after it changes; an id dropped from a broken list would report twice.
    expect(resumed.push([tableRow("1", 10, 1)])).toEqual([]);
    expect(resumed.push([tableRow("9", 14, 3)])).toHaveLength(1);
  });

  it("reports a message still running from a previous decode at its creation time when final", () => {
    const previous = createOpencodeSettlement("opencode.db", { final: false });
    previous.push([tableRow("1", 10)]);
    expect(previous.runningIds()).toEqual(["1"]);
    const settlement = createOpencodeSettlement("opencode.db", { state: previous.save(), final: true });
    const records = settlement.end([tableRow("1", 10, undefined, 1234)]);
    expect(records).toHaveLength(1);
    expect(records[0]?.timestamp).toBe(1234);
    expect(settlement.runningIds()).toEqual([]);
  });

  it("leaves the position alone when it settles the final look at the running messages", () => {
    const previous = createOpencodeSettlement("opencode.db", { final: false });
    previous.push([tableRow("1", 10)]);
    previous.endByRow();
    const settlement = createOpencodeSettlement("opencode.db", { state: previous.save(), final: true });
    settlement.push([tableRow("9", 30, 1)]);
    const before = settlement.position();
    expect(before).toEqual({ updated: 30, id: "9" });
    // The row is re-fetched by id: its `time_updated` is older than the watermark and must not move it back.
    expect(settlement.end([tableRow("1", 10, undefined, 1234)])).toHaveLength(1);
    expect(settlement.position()).toEqual(before);
  });

  it("forgets a running message whose row was deleted, and caps what the cursor remembers", () => {
    const settlement = createOpencodeSettlement("opencode.db", { final: false });
    for (let at = 0; at < RUNNING_IDS + 1; at++) {
      settlement.push([tableRow(String(at), at + 1)]);
    }
    expect(settlement.runningIds()).toHaveLength(RUNNING_IDS);
    expect(settlement.runningIds()).not.toContain("0");
    expect(settlement.end([tableRow("1", 1, 1)])).toHaveLength(1);
    expect(settlement.runningIds()).toEqual([]);
  });

  it("queries from a day before `since`, so a message created before it can still end inside the window", () => {
    expect(opencodeQueryFloor(undefined)).toBe(0);
    expect(opencodeQueryFloor(5 * LONGEST_MESSAGE_MS)).toBe(4 * LONGEST_MESSAGE_MS);
  });

  it("continues from a saved state, and stays silent about the messages it already reported", () => {
    const first = createOpencodeSettlement("opencode.db", { final: false });
    first.push([tableRow("1", 10, 10)]);
    const second = createOpencodeSettlement("opencode.db", { state: first.save(), final: false });
    expect(second.position()).toEqual({ row: 1, updated: 10, id: "1" });
    expect(second.push([tableRow("1", 10, 10)])).toHaveLength(0);
    expect(second.push([tableRow("1", 11, 11)])).toHaveLength(0);
    expect(second.push([tableRow("2", 12, 12)])).toHaveLength(1);
  });

  it("keeps the watermark when switching tables after the initial pass, and restarts if switched mid-pass", () => {
    const midPass = createOpencodeSettlement("opencode.db", { final: false });
    midPass.push([tableRow("1", 10, 10)]);
    const savedMidPass = midPass.save();
    expect(savedMidPass).not.toHaveProperty("table");
    const restarted = createOpencodeSettlement("opencode.db", {
      state: savedMidPass,
      final: false,
      table: "session_message"
    });
    expect(restarted.position()).toEqual({ row: 0, updated: 0, id: "" });
    expect(restarted.save()).toMatchObject({ table: "session_message", row: 0, updated: 0, id: "" });

    midPass.endByRow();
    const switched = createOpencodeSettlement("opencode.db", {
      state: midPass.save(),
      final: false,
      table: "session_message"
    });
    expect(switched.position()).toEqual({ updated: 10, id: "1" });
    expect(switched.save()).toMatchObject({ table: "session_message", updated: 10, id: "1" });
  });
});
