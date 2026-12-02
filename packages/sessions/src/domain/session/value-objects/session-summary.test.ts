import { describe, expect, it } from "vite-plus/test";

import { SESSION_SUMMARY_VERSION } from "./session-summary.js";

describe("SESSION_SUMMARY_VERSION", () => {
  it("is 5: summaries carry tokensPerSecond and each request's durationMs", () => {
    expect(SESSION_SUMMARY_VERSION).toBe(5);
  });
});
