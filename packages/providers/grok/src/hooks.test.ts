import { describe, expect, it } from "vite-plus/test";

import { grokHookDialect } from "./hooks.js";

describe("grokHookDialect running Cursor hooks", () => {
  it("reads Cursor's hooks.json files and records that Grok 1.0.92 runs only their matcher groups", () => {
    const cursor = grokHookDialect.runsHooksOf?.find((hooks) => hooks.agent === "cursor");
    expect(cursor?.files).toEqual(["~/.cursor/hooks.json", ".cursor/hooks.json"]);
    expect(cursor?.unverified).toContain("runs only the matcher groups");
    expect(cursor?.unverified).toContain("will not run");
  });
});
