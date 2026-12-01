import { expect, it } from "vite-plus/test";
import { clineInstallAdapter as adapter } from "./install.js";

const bundle = { owner: "@example/tools", version: "1.0.0", digest: "fixture" };
const context = { home: "/u/me", env: { CLINE_DIR: "/config", CLINE_DATA_DIR: "/data" } };

it("uses exact native event filenames under CLINE_DIR, with no data-root or owner suffix", () => {
  const artifacts = adapter.renderHooks(
    "scan-directory",
    [
      { event: "agent_start", command: "observer", agents: ["cline"] },
      { event: "tool_call", command: "observer", agents: ["cline"], timeout: 2.01 }
    ],
    bundle,
    context
  );
  expect(artifacts.map(({ locator }) => locator)).toEqual([
    { kind: "file", path: "/config/hooks/TaskStart.cjs" },
    { kind: "file", path: "/config/hooks/PreToolUse.cjs" }
  ]);
  expect(artifacts[1]?.content).toContain("2010");
  expect(adapter.roots(context)).toEqual(["/config", "/u/me/.agents"]);
  expect(adapter.renderHooks("scan-directory", [], bundle, context)).toEqual([]);
});

it("keeps shared skills independent of Cline configuration and data overrides", () => {
  const files = { "SKILL.md": "Review", "references/checklist.md": "Check" };
  expect(adapter.renderSkill("scan-directory", { type: "skill", name: "review", files }, context)).toEqual([
    { locator: { kind: "dir", path: "/u/me/.agents/skills/review" }, content: files, strategy: "scan-directory" }
  ]);
});
