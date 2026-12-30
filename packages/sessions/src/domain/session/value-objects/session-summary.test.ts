import { describe, expect, it } from "vite-plus/test";

import { SESSION_SUMMARY_VERSION } from "./session-summary.js";

describe("SESSION_SUMMARY_VERSION", () => {
  it("is 6: reflects compaction summary/token and shadowing fidelity fixes", () => {
    expect(SESSION_SUMMARY_VERSION).toBe(6);
  });
});
