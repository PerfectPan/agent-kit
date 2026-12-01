import { describe, expect, it } from "vite-plus/test";

import { grokAcpProfile } from "./acp.js";

describe("grokAcpProfile", () => {
  it("runs `grok agent stdio`, the form 1.0.92 lists, and names 2.0's `grok acp` as unverified", () => {
    expect([grokAcpProfile.command, ...grokAcpProfile.args]).toEqual(["grok", "agent", "stdio"]);
    expect(grokAcpProfile.warnings).toContainEqual(expect.stringContaining("unverified: Grok Build 2.0 documents"));
  });
});
