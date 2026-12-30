import { describe, expect, it } from "vite-plus/test";

import { sqliteSessionMessageOf, type SqliteMessageTokens } from "../usage-decoders/sqlite-messages.js";
import { type SessionRows, type TableNames } from "./sqlite-queries.js";
import { translateSqliteSession } from "./sqlite-translate.js";
import { type SqliteSessionLayout } from "./sqlite.js";

const usageOf = (tokens: SqliteMessageTokens | undefined) =>
  tokens?.input !== undefined ? { inputTokens: tokens.input, outputTokens: tokens.output ?? 0 } : undefined;

const opencodeLayout: SqliteSessionLayout = {
  agent: "opencode",
  databaseFile: "opencode.db",
  sessionNoun: "an OpenCode session",
  softDeletes: false,
  messageSequence: false,
  v2Tables: true,
  message: (value, type) => sqliteSessionMessageOf(value, usageOf, type)
};

const zcodeLayout: SqliteSessionLayout = {
  agent: "zcode",
  databaseFile: "zcode.db",
  sessionNoun: "a ZCode session",
  softDeletes: true,
  messageSequence: true,
  message: (value) => sqliteSessionMessageOf(value, usageOf)
};

const v2Tables: TableNames = { session: "session_v2", message: "session_message", part: "session_part" };
const v1Tables: TableNames = { session: "session", message: "message", part: "part" };

function sessionRow(id: string): SessionRows["session"] {
  return {
    rowid: 1,
    id,
    parent_id: "",
    title: "Test",
    directory: "/work",
    time_created: 1000,
    time_updated: 9000,
    version: "1.0.0"
  };
}

function makeMessage(
  rowid: number,
  id: string,
  _sessionId: string,
  timeCreated: number,
  data: Record<string, unknown>,
  type?: string
): SessionRows["messages"][number] {
  return {
    rowid,
    id,
    time_created: timeCreated,
    data: JSON.stringify(data),
    type
  };
}

function makePart(
  rowid: number,
  id: string,
  messageId: string,
  _sessionId: string,
  timeCreated: number,
  data: Record<string, unknown>
): SessionRows["parts"][number] {
  return {
    rowid,
    id,
    message_id: messageId,
    time_created: timeCreated,
    data: JSON.stringify(data)
  };
}

describe("translateSqliteSession compaction shadowing", () => {
  it("shadows OpenCode v2 messages before metadata.keepID and keeps payload.summary", () => {
    const rows: SessionRows = {
      session: sessionRow("ses_v2"),
      entries: [],
      messages: [
        makeMessage(1, "m1", "ses_v2", 1000, { text: "old user", time: { created: 1000 } }, "user"),
        makeMessage(
          2,
          "m2",
          "ses_v2",
          2000,
          { content: [{ type: "text", text: "old assistant" }], time: { created: 2000, completed: 2100 } },
          "assistant"
        ),
        makeMessage(3, "m3", "ses_v2", 3000, { text: "keep user", time: { created: 3000 } }, "user"),
        makeMessage(
          4,
          "m4",
          "ses_v2",
          4000,
          {
            status: "completed",
            reason: "auto",
            summary: "Earlier work summary.",
            metadata: { keepID: "m3", recent: "recent-id" },
            preCompactTokenCount: 1200,
            time: { created: 4000 },
            tokens: { input: 10, output: 5 }
          },
          "compaction"
        ),
        makeMessage(5, "m5", "ses_v2", 5000, { text: "after", time: { created: 5000 } }, "user")
      ],
      parts: []
    };
    const transcript = translateSqliteSession(opencodeLayout, v2Tables, rows, "/tmp/opencode.db", 1);
    const compaction = transcript.events.find((event) => event.kind === "compaction")!;
    expect(compaction.payload).toEqual({
      trigger: "auto",
      preTokens: 1200,
      summary: "Earlier work summary."
    });
    expect(transcript.events.map((event) => [event.kind, event.payload.text ?? "", event.shadowedBy])).toEqual([
      ["user", "old user", compaction.id],
      ["request", "", compaction.id],
      ["assistant", "old assistant", compaction.id],
      ["user", "keep user", undefined],
      ["request", "", undefined],
      ["compaction", "", undefined],
      ["user", "after", undefined]
    ]);
  });

  it("shadows OpenCode v2 messages before compaction when metadata.keepID is absent or unresolved and omits blank summary", () => {
    const rows: SessionRows = {
      session: sessionRow("ses_v2_blank"),
      entries: [],
      messages: [
        makeMessage(1, "m1", "ses_v2_blank", 1000, { text: "drop me", time: { created: 1000 } }, "user"),
        makeMessage(
          2,
          "m2",
          "ses_v2_blank",
          2000,
          {
            status: "completed",
            reason: "manual",
            summary: "   ",
            metadata: { keepID: "missing-id" },
            time: { created: 2000 }
          },
          "compaction"
        )
      ],
      parts: []
    };
    const transcript = translateSqliteSession(opencodeLayout, v2Tables, rows, "/tmp/opencode.db", 1);
    const compaction = transcript.events.find((event) => event.kind === "compaction")!;
    expect(compaction.payload).toEqual({ trigger: "manual" });
    expect(transcript.events.find((event) => event.kind === "user")?.shadowedBy).toBe(compaction.id);
  });

  it("does not let an OpenCode v2 compaction with tokens and no keepID shadow its own request event", () => {
    const rows: SessionRows = {
      session: sessionRow("ses_v2_self_req"),
      entries: [],
      messages: [
        makeMessage(1, "m1", "ses_v2_self_req", 1000, { text: "old user", time: { created: 1000 } }, "user"),
        makeMessage(
          2,
          "m2",
          "ses_v2_self_req",
          2000,
          {
            status: "completed",
            reason: "auto",
            summary: "Compacted.",
            time: { created: 2000 },
            tokens: { input: 20, output: 10 }
          },
          "compaction"
        )
      ],
      parts: []
    };
    const transcript = translateSqliteSession(opencodeLayout, v2Tables, rows, "/tmp/opencode.db", 1);
    const compaction = transcript.events.find((event) => event.kind === "compaction")!;
    expect(transcript.events.map((event) => [event.kind, event.payload.text ?? "", event.shadowedBy])).toEqual([
      ["user", "old user", compaction.id],
      ["request", "", undefined],
      ["compaction", "", undefined]
    ]);
  });

  it("shadows OpenCode v1 messages before tail_start_id and ignores boolean summary flag on assistant messages", () => {
    const rows: SessionRows = {
      session: sessionRow("ses_v1"),
      entries: [],
      messages: [
        makeMessage(1, "m1", "ses_v1", 1000, { role: "user", time: { created: 1000 } }),
        makeMessage(2, "m2", "ses_v1", 2000, { role: "user", time: { created: 2000 } }),
        makeMessage(3, "m3", "ses_v1", 3000, { role: "user", time: { created: 3000 } }),
        makeMessage(4, "m4", "ses_v1", 4000, { role: "assistant", summary: true, time: { created: 4000 } })
      ],
      parts: [
        makePart(1, "p1", "m1", "ses_v1", 1000, { type: "text", text: "drop" }),
        makePart(2, "p2", "m2", "ses_v1", 2000, { type: "text", text: "keep tail" }),
        makePart(3, "p3", "m3", "ses_v1", 3000, { type: "compaction", auto: true, tail_start_id: "m2" }),
        makePart(4, "p4", "m4", "ses_v1", 4000, { type: "text", text: "summary reply" })
      ]
    };
    const transcript = translateSqliteSession(opencodeLayout, v1Tables, rows, "/tmp/opencode.db", 1);
    const compaction = transcript.events.find((event) => event.kind === "compaction")!;
    expect(compaction.payload).toEqual({ trigger: "auto" });
    expect(transcript.events.map((event) => [event.kind, event.payload.text ?? "", event.shadowedBy])).toEqual([
      ["user", "drop", compaction.id],
      ["user", "keep tail", undefined],
      ["compaction", "", undefined],
      ["request", "", undefined],
      ["assistant", "summary reply", undefined]
    ]);
  });

  it("applies ZCode preservedSegment, summaryMessageIds, postTokens, and ignores interrupted/duplicate mirrors", () => {
    const rows: SessionRows = {
      session: sessionRow("ses_z"),
      entries: [],
      messages: [
        makeMessage(1, "m0", "ses_z", 1000, { role: "user", time: { created: 1000 } }),
        makeMessage(2, "m1", "ses_z", 2000, { role: "user", time: { created: 2000 } }),
        makeMessage(3, "m2", "ses_z", 3000, { role: "assistant", time: { created: 3000 } }),
        makeMessage(4, "m3", "ses_z", 3500, { role: "user", time: { created: 3500 } }),
        makeMessage(5, "m4", "ses_z", 4000, { role: "assistant", time: { created: 4000 } }),
        makeMessage(6, "m5", "ses_z", 4500, { role: "assistant", time: { created: 4500 } }),
        makeMessage(7, "m6", "ses_z", 5000, { role: "user", time: { created: 5000 } }),
        makeMessage(8, "m7", "ses_z", 6000, { role: "user", time: { created: 6000 } })
      ],
      parts: [
        makePart(1, "p0", "m0", "ses_z", 1000, { type: "text", text: "before head" }),
        makePart(2, "p1", "m1", "ses_z", 2000, { type: "text", text: "in segment head" }),
        makePart(3, "p2", "m2", "ses_z", 3000, { type: "text", text: "in segment tail" }),
        makePart(4, "p3", "m3", "ses_z", 3500, { type: "text", text: "between tail and compaction" }),
        makePart(5, "p4", "m4", "ses_z", 4000, {
          type: "compaction",
          operationId: "op-interrupted",
          trigger: "auto",
          timelineStatus: "interrupted",
          preCompactTokenCount: 900
        }),
        makePart(6, "p5", "m5", "ses_z", 4500, {
          type: "compaction",
          operationId: "op-1",
          trigger: "auto",
          timelineStatus: "completed",
          preCompactTokenCount: 1500
        }),
        makePart(7, "p6", "m6", "ses_z", 5000, {
          type: "compaction",
          operationId: "op-1",
          compactBoundary: {
            trigger: "auto",
            preCompactTokenCount: 1500,
            postCompactTokenCount: 400,
            truePostCompactTokenCount: 320,
            lastSummarizedMessageId: "m0",
            preservedSegment: {
              anchorMessageId: "m1",
              headMessageId: "m1",
              tailMessageId: "m2"
            },
            summaryMessageIds: ["m7"]
          }
        }),
        makePart(8, "p7", "m7", "ses_z", 6000, { type: "text", text: "ZCode summary" })
      ]
    };
    const transcript = translateSqliteSession(zcodeLayout, v1Tables, rows, "/tmp/zcode.db", 1);
    const compactions = transcript.events.filter((event) => event.kind === "compaction");
    expect(compactions).toHaveLength(1);
    const surviving = compactions[0]!;
    const summaryEvent = transcript.events.find(
      (event) => event.kind === "user" && event.payload.text === "ZCode summary"
    )!;
    expect(summaryEvent.payload.compactSummary).toBe(true);
    expect(summaryEvent.shadowedBy).toBeUndefined();
    expect(surviving.payload).toEqual({
      trigger: "auto",
      preTokens: 1500,
      postTokens: 320,
      summaryEventId: summaryEvent.id
    });
    expect(transcript.capabilities).toContain("compactionTokens");
    expect(transcript.skipped.filter((skip) => skip.reason === "compaction:interrupted")).toHaveLength(1);
    expect(transcript.skipped.filter((skip) => skip.reason === "duplicate-compaction")).toHaveLength(1);
    // Every shadowed event points to the surviving compactBoundary event, never the removed mirror.
    expect(transcript.events.map((event) => [event.kind, event.payload.text ?? "", event.shadowedBy])).toEqual([
      ["user", "before head", surviving.id],
      ["user", "in segment head", undefined],
      ["request", "", undefined],
      ["assistant", "in segment tail", undefined],
      ["user", "between tail and compaction", surviving.id],
      ["request", "", surviving.id],
      ["request", "", surviving.id],
      ["compaction", "", undefined],
      ["user", "ZCode summary", undefined]
    ]);
  });

  it("does not shadow events when only an interrupted ZCode compaction exists and keeps summary before compaction", () => {
    const onlyInterrupted: SessionRows = {
      session: sessionRow("ses_zi"),
      entries: [],
      messages: [
        makeMessage(1, "m0", "ses_zi", 1000, { role: "user", time: { created: 1000 } }),
        makeMessage(2, "m1", "ses_zi", 2000, { role: "assistant", time: { created: 2000 } })
      ],
      parts: [
        makePart(1, "p0", "m0", "ses_zi", 1000, { type: "text", text: "still visible" }),
        makePart(2, "p1", "m1", "ses_zi", 2000, {
          type: "compaction",
          operationId: "op-i",
          timelineStatus: "interrupted"
        })
      ]
    };
    const interruptedTranscript = translateSqliteSession(zcodeLayout, v1Tables, onlyInterrupted, "/tmp/zcode.db", 1);
    expect(interruptedTranscript.events.every((event) => event.shadowedBy === undefined)).toBe(true);
    expect(interruptedTranscript.events.some((event) => event.kind === "compaction")).toBe(false);

    const priorSummary: SessionRows = {
      session: sessionRow("ses_zs"),
      entries: [],
      messages: [
        makeMessage(1, "m0", "ses_zs", 1000, { role: "user", time: { created: 1000 } }),
        makeMessage(2, "m1", "ses_zs", 2000, { role: "user", time: { created: 2000 } }),
        makeMessage(3, "m2", "ses_zs", 3000, { role: "user", time: { created: 3000 } }),
        makeMessage(4, "m3", "ses_zs", 4000, { role: "user", time: { created: 4000 } })
      ],
      parts: [
        makePart(1, "p0", "m0", "ses_zs", 1000, { type: "text", text: "drop" }),
        makePart(2, "p1", "m1", "ses_zs", 2000, { type: "text", text: "prior summary" }),
        makePart(3, "p2", "m2", "ses_zs", 3000, { type: "text", text: "kept head" }),
        makePart(4, "p3", "m3", "ses_zs", 4000, {
          type: "compaction",
          summaryMessageId: "m1",
          postCompactTokenCount: 250,
          compactBoundary: {
            trigger: "manual",
            preservedSegment: { headMessageId: "m2" }
          }
        })
      ]
    };
    const summaryTranscript = translateSqliteSession(zcodeLayout, v1Tables, priorSummary, "/tmp/zcode.db", 1);
    const compaction = summaryTranscript.events.find((event) => event.kind === "compaction")!;
    const sum = summaryTranscript.events.find((event) => event.payload.text === "prior summary")!;
    expect(compaction.payload).toEqual({
      trigger: "manual",
      postTokens: 250,
      summaryEventId: sum.id
    });
    expect(sum.payload.compactSummary).toBe(true);
    expect(summaryTranscript.capabilities).toContain("compactionTokens");
    expect(summaryTranscript.events.map((event) => [event.payload.text ?? event.kind, event.shadowedBy])).toEqual([
      ["drop", compaction.id],
      ["prior summary", undefined],
      ["kept head", undefined],
      ["compaction", undefined]
    ]);
  });

  it("keeps earlier compaction's shadowedBy when a second compaction runs", () => {
    const rows: SessionRows = {
      session: sessionRow("ses_multi"),
      entries: [],
      messages: [
        makeMessage(1, "m0", "ses_multi", 1000, { text: "one", time: { created: 1000 } }, "user"),
        makeMessage(2, "m1", "ses_multi", 2000, { text: "two", time: { created: 2000 } }, "user"),
        makeMessage(
          3,
          "c1",
          "ses_multi",
          3000,
          { status: "completed", reason: "auto", metadata: { keepID: "m1" }, time: { created: 3000 } },
          "compaction"
        ),
        makeMessage(4, "m2", "ses_multi", 4000, { text: "three", time: { created: 4000 } }, "user"),
        makeMessage(
          5,
          "c2",
          "ses_multi",
          5000,
          { status: "completed", reason: "manual", metadata: { keepID: "m2" }, time: { created: 5000 } },
          "compaction"
        )
      ],
      parts: []
    };
    const transcript = translateSqliteSession(opencodeLayout, v2Tables, rows, "/tmp/opencode.db", 1);
    const [c1, c2] = transcript.events.filter((event) => event.kind === "compaction");
    expect(transcript.events.map((event) => [event.payload.text ?? event.kind, event.shadowedBy])).toEqual([
      ["one", c1!.id],
      ["two", c2!.id],
      ["compaction", undefined],
      ["three", undefined],
      ["compaction", undefined]
    ]);
  });
});
