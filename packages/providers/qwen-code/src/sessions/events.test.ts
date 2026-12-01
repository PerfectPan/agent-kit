import { expect, it } from "vite-plus/test";
import type { SourcedRecord } from "@rivus/agent-kit-sessions/spi";
import { translateQwenRecords } from "./events.js";

function records(values: readonly Record<string, unknown>[]): SourcedRecord[] {
  return values.map((value, index) => ({
    value: { sessionId: "s1", timestamp: "2026-11-29T10:00:00Z", ...value },
    file: "/data/projects/demo/chats/s1.jsonl",
    line: index + 1,
    offset: index * 100,
    length: 100
  }));
}

it("selects the active parent chain after rewind and retains evidence of discarded records", () => {
  const result = translateQwenRecords(
    records([
      { uuid: "u1", parentUuid: null, type: "user", message: { parts: [{ text: "First" }] } },
      { uuid: "a1", parentUuid: "u1", type: "assistant", message: { parts: [{ text: "Kept" }] } },
      { uuid: "u2", parentUuid: "a1", type: "user", message: { parts: [{ text: "Abandoned" }] } },
      { uuid: "a2", parentUuid: "u2", type: "assistant", message: { parts: [{ text: "Discarded" }] } },
      { uuid: "rewind", parentUuid: "a1", type: "system", subtype: "rewind", systemPayload: { truncatedCount: 2 } },
      { uuid: "u3", parentUuid: "rewind", type: "user", message: { parts: [{ text: "Replacement" }] } },
      { uuid: "sidecar", parentUuid: "a2", type: "system", subtype: "generated_ui_state" }
    ]),
    "s1"
  );
  expect(result.ok).toBe(true);
  if (!result.ok) {
    return;
  }
  expect(result.value.events.filter((event) => event.kind === "user").map((event) => event.payload.text)).toEqual([
    "First",
    "Replacement"
  ]);
  expect(result.value.skipped.filter((item) => item.reason === "inactive-branch")).toHaveLength(3);
});

it("keeps forked messages but excludes inherited spend and does not fabricate missing usage", () => {
  const result = translateQwenRecords(
    records([
      {
        uuid: "a1",
        parentUuid: null,
        type: "assistant",
        forkedFrom: { sessionId: "parent", messageUuid: "a1" },
        usageMetadata: { promptTokenCount: 100 },
        message: { parts: [{ text: "Inherited" }] }
      },
      { uuid: "a2", parentUuid: "a1", type: "assistant", message: { parts: [{ text: "New" }] } }
    ]),
    "s1"
  );
  expect(result.ok).toBe(true);
  if (!result.ok) {
    return;
  }
  const requests = result.value.events.filter((event) => event.kind === "request");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.payload).not.toHaveProperty("usage");
  expect(result.value.events.filter((event) => event.kind === "assistant")).toHaveLength(2);
});

it("retains fragment provenance and bills the last usage of one UUID once", () => {
  const result = translateQwenRecords(
    records([
      {
        uuid: "a1",
        parentUuid: null,
        type: "assistant",
        model: "qwen3-coder",
        usageMetadata: { promptTokenCount: 10 },
        message: { parts: [{ text: "First chunk" }] }
      },
      {
        uuid: "a1",
        parentUuid: "wrong",
        type: "assistant",
        usageMetadata: { promptTokenCount: 20 },
        message: { parts: [{ text: "Second chunk" }] }
      }
    ]),
    "s1"
  );
  expect(result.ok).toBe(true);
  if (!result.ok) {
    return;
  }
  const requests = result.value.events.filter((event) => event.kind === "request");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.payload).toMatchObject({ model: "qwen3-coder", usage: { inputTokens: 20 } });
  expect(result.value.events.filter((event) => event.kind === "assistant").map((event) => event.source.line)).toEqual([
    1, 2
  ]);
});

it("refuses managed transcripts instead of returning an empty legacy session", () => {
  expect(
    translateQwenRecords(
      records([{ uuid: "m1", parentUuid: null, type: "system", subtype: "managed_session_header_v1" }]),
      "s1"
    )
  ).toMatchObject({ ok: false, error: { _tag: "UnknownFormatGeneration", line: 1 } });
});

it("joins user text parts, ignores synthetic skill requests and excludes inherited telemetry from fallback selection", () => {
  const result = translateQwenRecords(
    records([
      {
        uuid: "api",
        parentUuid: null,
        type: "system",
        subtype: "ui_telemetry",
        forkedFrom: { sessionId: "parent" },
        systemPayload: { uiEvent: { "event.name": "qwen-code.api_response", input_token_count: 99 } }
      },
      {
        uuid: "user",
        parentUuid: "api",
        type: "user",
        message: { parts: [{ text: "Inspect " }, { text: "the code" }] }
      },
      {
        uuid: "skill",
        parentUuid: "user",
        type: "assistant",
        clientInitiatedSkills: true,
        message: { parts: [{ text: "Skill context" }] }
      },
      {
        uuid: "reply",
        parentUuid: "skill",
        type: "assistant",
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 },
        message: { parts: [{ text: "Done" }] }
      }
    ]),
    "s1"
  );
  expect(result.ok).toBe(true);
  if (!result.ok) {
    return;
  }
  expect(result.value.events.filter((event) => event.kind === "user").map((event) => event.payload.text)).toEqual([
    "Inspect the code"
  ]);
  const requests = result.value.events.filter((event) => event.kind === "request");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.payload.usage).toEqual({ inputTokens: 10, outputTokens: 2, totalTokens: 12 });
});

it("refuses mixed session identities instead of splicing unrelated conversations", () => {
  expect(
    translateQwenRecords(
      records([
        { uuid: "a", parentUuid: null, type: "user" },
        { uuid: "b", parentUuid: "a", type: "assistant", sessionId: "other" }
      ]),
      "s1"
    )
  ).toMatchObject({ ok: false, error: { _tag: "UnknownFormatGeneration", line: 2 } });
});
