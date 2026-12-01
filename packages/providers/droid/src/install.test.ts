import { expect, it } from "vite-plus/test";
import { droidInstallAdapter } from "./install.js";

const context = { home: "/u/me", env: {} };
const bundle = { owner: "tools/acme", version: "1.0.0", digest: "test" };

it("adds owned grouped entries to local settings, preserving the user's standalone hook source", () => {
  expect(
    droidInstallAdapter.renderHooks(
      "shared-config",
      [{ event: "Stop", command: "acme-hook", timeout: 5, agents: ["droid"] }],
      bundle,
      context
    )
  ).toEqual([
    {
      locator: {
        kind: "json-entry",
        path: "/u/me/.factory/settings.local.json",
        pointer: "/hooks/Stop",
        member: "acme-hook",
        memberIn: "hook-group"
      },
      content: { type: "command", command: "acme-hook", timeout: 5 },
      strategy: "shared-config",
      agents: ["droid"]
    }
  ]);
  expect(droidInstallAdapter.renderHooks("shared-config", [], bundle, context)).toEqual([]);
  expect(droidInstallAdapter.hookFile("shared-config", bundle)).toBe("~/.factory/settings.local.json");
});

it("places a skill in Droid's documented user skills directory", () => {
  expect(
    droidInstallAdapter.renderSkill(
      "scan-directory",
      { type: "skill", name: "review", files: { "SKILL.md": "# Review" } },
      context
    )
  ).toEqual([
    {
      locator: { kind: "dir", path: "/u/me/.factory/skills/review" },
      content: { "SKILL.md": "# Review" },
      strategy: "scan-directory"
    }
  ]);
});
