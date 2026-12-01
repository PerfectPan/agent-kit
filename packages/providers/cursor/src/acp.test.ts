import { describe, expect, it } from "vite-plus/test";

import { cursorAcpProfile } from "./acp.js";

describe("cursorAcpProfile", () => {
  it("invokes the legacy Cursor CLI as `cursor-agent acp` and names Grok Build 2.0's `grok acp` as unchecked", () => {
    expect([cursorAcpProfile.command, ...cursorAcpProfile.args]).toEqual(["cursor-agent", "acp"]);
    expect(cursorAcpProfile.warnings).toContainEqual(expect.stringContaining("legacy Cursor CLI's entry point"));
    expect(cursorAcpProfile.warnings).toContainEqual(expect.stringContaining("unverified: Grok Build 2.0 documents"));
  });
});
