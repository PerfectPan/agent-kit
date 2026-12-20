import { describe, expect, it } from "vite-plus/test";

import { appBundleMatches } from "./app-bundle.js";

describe("appBundleMatches", () => {
  it("rejects a bundle whose XML plist names another id, and accepts one whose id cannot be read", () => {
    expect(appBundleMatches("com.other.app", ["com.mine.app"])).toBe(false);
    expect(appBundleMatches("com.mine.app", ["com.mine.app", "com.other.app"])).toBe(true);
    expect(appBundleMatches(undefined, ["com.mine.app"])).toBe(true);
  });
});
