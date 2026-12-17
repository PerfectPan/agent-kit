import { expect, it } from "vite-plus/test";

import { opencodeMessageOf } from "./records.js";

it("retains completion times alongside OpenCode's cache and reasoning token convention", () => {
  expect(
    opencodeMessageOf({
      role: "assistant",
      time: { created: 0, completed: 0 },
      tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 4 } }
    })
  ).toMatchObject({
    created: 0,
    completed: 0,
    usage: { inputTokens: 17, outputTokens: 7 }
  });
});

it.each([undefined, "200", null, NaN, Infinity, -Infinity])("ignores malformed completion time %s", (completed) => {
  expect(opencodeMessageOf({ role: "assistant", time: { created: 100, completed } })).toMatchObject({
    created: 100,
    completed: undefined
  });
});

it("reads OpenCode v2 user, assistant, compaction and control rows from row type and nested fields", () => {
  expect(opencodeMessageOf({ text: "hello v2", time: { created: 100 } }, "user")).toEqual({
    role: "user",
    model: undefined,
    finish: undefined,
    created: 100,
    completed: undefined,
    usage: undefined,
    text: "hello v2"
  });

  expect(
    opencodeMessageOf(
      {
        model: { id: "gemini-4-neon", providerID: "google-ai-plan" },
        finish: "stop",
        time: { created: 200, completed: 500 },
        tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 30, write: 0 } },
        content: [{ type: "text", text: "migrated" }]
      },
      "assistant"
    )
  ).toEqual({
    role: "assistant",
    model: "gemini-4-neon",
    finish: "stop",
    created: 200,
    completed: 500,
    usage: {
      inputTokens: 40,
      outputTokens: 7,
      totalTokens: 47,
      reasoningTokens: 2,
      cacheReadTokens: 30,
      cacheWriteTokens: 0
    },
    content: [{ type: "text", text: "migrated" }]
  });

  expect(
    opencodeMessageOf(
      {
        status: "completed",
        reason: "auto",
        model: { id: "gemini-4-neon" },
        time: { created: 600 },
        tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 0 } }
      },
      "compaction"
    )
  ).toEqual({
    role: "compaction",
    model: "gemini-4-neon",
    finish: undefined,
    created: 600,
    completed: undefined,
    usage: {
      inputTokens: 5,
      outputTokens: 5,
      totalTokens: 10,
      reasoningTokens: 3,
      cacheReadTokens: 4,
      cacheWriteTokens: 0
    },
    compaction: { status: "completed", trigger: "auto", preTokens: undefined }
  });

  expect(
    opencodeMessageOf({ status: "completed", reason: "manual", preCompactTokenCount: 250 }, "compaction")?.compaction
  ).toEqual({
    status: "completed",
    trigger: "manual",
    preTokens: 250
  });
  expect(opencodeMessageOf({ outcome: "succeeded", role: "assistant", time: { created: 700 } }, "idle")?.role).toBe(
    "idle"
  );
  // v1 rows (no rowType) ignore v2-only fields so extraneous JSON properties cannot duplicate parts.
  expect(
    opencodeMessageOf({
      role: "user",
      text: "ignored-in-v1",
      content: [{ type: "text", text: "ignored" }],
      model: { id: "ignored" }
    })
  ).toEqual({
    role: "user",
    model: undefined,
    finish: undefined,
    created: undefined,
    completed: undefined,
    usage: undefined
  });
  expect(opencodeMessageOf({ role: "compaction", status: "completed" })).not.toHaveProperty("compaction");
});
