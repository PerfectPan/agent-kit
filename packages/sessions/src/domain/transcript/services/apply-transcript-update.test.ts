import { describe, expect, it } from "vite-plus/test";
import { isAgentKitError } from "@rivus/agent-kit-catalog/public";

import type { Transcript } from "../value-objects/transcript.js";
import type { TranscriptUpdate } from "../value-objects/transcript-update.js";
import { applyTranscriptUpdate } from "./apply-transcript-update.js";

const cursor = { agent: "test-agent", path: "/session.jsonl" };

const baseTranscript: Transcript = {
  agent: "test-agent",
  agentVersion: "1.0.0",
  session: { id: "s1", startedAt: 100, endedAt: 100 },
  capabilities: ["requests"],
  agents: [{ id: "main" }],
  events: [
    {
      id: "e1",
      seq: 0,
      ts: 100,
      kind: "user",
      payload: { text: "hi" },
      source: { file: "/session.jsonl", offset: 0, length: 10, line: 1 },
      original: { text: "hi" }
    }
  ],
  skipped: [{ reason: "invalid-json", source: { file: "/session.jsonl", offset: 11, length: 4, line: 2 } }]
};

describe("applyTranscriptUpdate", () => {
  it("replaces the transcript on reset", () => {
    const reset: TranscriptUpdate = { kind: "reset", transcript: baseTranscript, cursor };
    expect(applyTranscriptUpdate(undefined, reset)).toEqual(baseTranscript);
  });

  it("appends events and replaces updated session metadata, lanes, capabilities, and skipped records", () => {
    const append: TranscriptUpdate = {
      kind: "append",
      agent: "test-agent",
      agentVersion: "1.0.0",
      session: { id: "s1", title: "hi", startedAt: 100, endedAt: 200 },
      capabilities: ["requests", "usage"],
      agents: [{ id: "main" }, { id: "sub-1", parentId: "main" }],
      events: [
        {
          id: "e2",
          seq: 1,
          ts: 200,
          kind: "assistant",
          payload: { text: "hello" },
          source: { file: "/session.jsonl", offset: 11, length: 12, line: 2 },
          original: { text: "hello" }
        }
      ],
      skipped: [],
      cursor
    };

    const merged = applyTranscriptUpdate(baseTranscript, append);
    expect(merged.events.map((event) => event.id)).toEqual(["e1", "e2"]);
    expect(merged.skipped).toEqual([]);
    expect(merged.session.title).toBe("hi");
    expect(merged.session.endedAt).toBe(200);
    expect(merged.capabilities).toEqual(["requests", "usage"]);
    expect(merged.agents).toEqual([{ id: "main" }, { id: "sub-1", parentId: "main" }]);
  });

  it("throws invalid-cursor when applying an append update without a base transcript", () => {
    const append: TranscriptUpdate = {
      kind: "append",
      agent: "test-agent",
      session: { id: "s1" },
      capabilities: [],
      agents: [{ id: "main" }],
      events: [],
      skipped: [],
      cursor
    };
    try {
      applyTranscriptUpdate(undefined, append);
      expect.unreachable("expected invalid-cursor error");
    } catch (error) {
      expect(isAgentKitError(error)).toBe(true);
      if (isAgentKitError(error)) {
        expect(error.code).toBe("invalid-cursor");
      }
    }
  });
});
