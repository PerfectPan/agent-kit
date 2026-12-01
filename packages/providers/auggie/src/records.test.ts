import { expect, it } from "vite-plus/test";
import { contentText, entryOf, usageOf } from "./records.js";

it("includes both cache categories in input and rejects negative counters at the input boundary", () => {
  const entry = entryOf({
    type: "message",
    id: "a",
    message: { role: "assistant", usage: { input: 100, output: 20, cacheRead: 50, cacheWrite: 10, totalTokens: 180 } }
  })!;
  expect(usageOf(entry)).toEqual({
    inputTokens: 160,
    outputTokens: 20,
    cacheReadTokens: 50,
    cacheWriteTokens: 10,
    totalTokens: 180
  });
  expect(
    usageOf(entryOf({ type: "message", id: "a", message: { role: "assistant", usage: { input: -1, output: "bad" } } })!)
  ).toBeUndefined();
});

it("keeps subagent aggregate cache reads and total unknown", () => {
  expect(
    usageOf(
      entryOf({ type: "custom", id: "s", customType: "subagent-usage", data: { input: 8, output: 4, total: 14 } })!
    )
  ).toEqual({ inputTokens: 10, outputTokens: 4, cacheWriteTokens: 2 });
  expect(
    usageOf(
      entryOf({ type: "custom", id: "s", customType: "subagent-usage", data: { input: 8, output: 4, total: 2 } })!
    )
  ).toBeUndefined();
});

it("does not include images or reasoning in user text", () => {
  expect(
    contentText([{ type: "image" }, { type: "thinking", thinking: "private" }, { type: "text", text: "Prompt" }])
  ).toBe("Prompt");
});

it("retains valid content beside an unrecognized block", () => {
  const entry = entryOf({
    type: "message",
    id: "u",
    message: { role: "user", content: [null, { type: "text", text: "Keep this prompt" }] }
  });
  expect(contentText(entry?.message?.content)).toBe("Keep this prompt");
});
