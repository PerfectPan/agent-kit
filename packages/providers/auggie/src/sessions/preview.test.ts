import { describe, expect, it } from "vite-plus/test";

import { previewAuggie } from "./preview.js";

describe("previewAuggie", () => {
  it("uses entry.message.timestamp when entry.timestamp is absent", () => {
    const preview = previewAuggie([
      { type: "session", version: 3, id: "s1", cwd: "/work", timestamp: "2026-01-01T00:00:00Z" },
      {
        type: "message",
        id: "m1",
        parentId: null,
        message: { role: "user", content: "hello", timestamp: "2026-01-01T00:05:00Z" }
      }
    ]);
    expect(preview.startedAt).toBe(Date.parse("2026-01-01T00:00:00Z"));
    expect(preview.lastAt).toBe(Date.parse("2026-01-01T00:05:00Z"));
  });

  it("prefers entry.timestamp over entry.message.timestamp and falls back to header timestamp", () => {
    const withEntryTs = previewAuggie([
      { type: "session", version: 3, id: "s2", cwd: "/work", timestamp: "2026-01-01T00:00:00Z" },
      {
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: "2026-01-01T00:03:00Z",
        message: { role: "assistant", content: "hi", timestamp: "2026-01-01T00:10:00Z" }
      }
    ]);
    expect(withEntryTs.lastAt).toBe(Date.parse("2026-01-01T00:03:00Z"));

    const headerOnly = previewAuggie([
      { type: "session", version: 3, id: "s3", cwd: "/work", timestamp: "2026-01-01T00:00:00Z" },
      { type: "message", id: "m1", parentId: null, message: { role: "user", content: "no time" } }
    ]);
    expect(headerOnly.lastAt).toBe(Date.parse("2026-01-01T00:00:00Z"));
  });
});
