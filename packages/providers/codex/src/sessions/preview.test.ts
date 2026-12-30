import { isSessionHead } from "@rivus/agent-kit-sessions/public";
import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { codexSessionAdapter } from "../sessions.js";
import { previewCodexRecords } from "./preview.js";

const AT = "2026-01-01T00:00:00.000Z";
const LATER = "2026-01-01T00:05:00.000Z";

describe("previewCodexRecords", () => {
  it("reads a field of an unexpected type as absent", () => {
    const preview = previewCodexRecords([
      { timestamp: AT, type: "session_meta", payload: { id: 5, session_id: null, cwd: 7 } },
      { type: "response_item", payload: { type: "message", role: "user", content: 5 } }
    ]);
    expect(preview.sessionId).toBeUndefined();
    expect(preview.cwd).toBeUndefined();
    expect(preview.firstPrompt).toBeUndefined();
    // The record's time is of a known shape, so it still starts the session.
    expect([preview.startedAt, preview.lastAt]).toEqual([Date.parse(AT), Date.parse(AT)]);
  });

  it("names the session and cwd of a payload, and the first prompt of a bare user message", () => {
    expect(
      previewCodexRecords([
        { timestamp: AT, type: "session_meta", payload: { id: "cx-1", cwd: "/work/app" } },
        { type: "message", role: "user", content: [{ type: "input_text", text: "List the files" }] }
      ])
    ).toEqual({
      sessionId: "cx-1",
      cwd: "/work/app",
      startedAt: Date.parse(AT),
      lastAt: Date.parse(AT),
      firstPrompt: "List the files"
    });
  });

  it("skips firstPrompt when allowFirstPrompt is false while keeping metadata and timestamps", () => {
    expect(
      previewCodexRecords(
        [
          { timestamp: AT, type: "session_meta", payload: { id: "cx-2", cwd: "/work/app" } },
          { timestamp: LATER, type: "message", role: "user", content: [{ type: "input_text", text: "Late prompt" }] }
        ],
        { allowFirstPrompt: false }
      )
    ).toEqual({
      sessionId: "cx-2",
      cwd: "/work/app",
      startedAt: Date.parse(AT),
      lastAt: Date.parse(LATER)
    });
  });

  it("does not extract firstPrompt from a disconnected tail during discover", async () => {
    const path = "/codex/sessions/2026/01/01/rollout-big.jsonl";
    const meta = JSON.stringify({ timestamp: AT, type: "session_meta", payload: { id: "cx-big", cwd: "/work/big" } });
    const filler = JSON.stringify({
      timestamp: AT,
      type: "response_item",
      payload: { type: "function_call_output", output: "x".repeat(70 * 1024) }
    });
    const middle = JSON.stringify({
      timestamp: AT,
      type: "response_item",
      payload: { type: "function_call_output", output: "y".repeat(70 * 1024) }
    });
    const tail = JSON.stringify({
      timestamp: LATER,
      type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Prompt in tail" }] }
    });
    const platform = createMemoryPlatform({ files: { [path]: `${meta}\n${filler}\n${middle}\n${tail}\n` } });
    const heads = [];
    for await (const item of codexSessionAdapter.discover(platform, "/codex/sessions")) {
      if (isSessionHead(item)) {
        heads.push(item);
      }
    }
    expect(heads).toHaveLength(1);
    expect(heads[0]?.ref.sessionId).toBe("cx-big");
    expect(heads[0]?.cwd).toBe("/work/big");
    expect(heads[0]?.firstPrompt).toBeUndefined();
    expect(heads[0]?.startedAt).toBe(Date.parse(AT));
    expect(heads[0]?.lastActiveAt).toBe(Date.parse(LATER));
  });
});
