import { homeFromRule } from "@rivus/agent-kit-catalog/spi";
import { expect, it } from "vite-plus/test";
import { qwenCode } from "./identity.js";
import { qwenCodeInstallAdapter } from "./install.js";
import { qwenCodeAcpProfile } from "./acp.js";

it("resolves the config home override, tilde and native ACP launch", () => {
  expect(homeFromRule("qwen-code", qwenCode.home, { home: "/u/me", env: { QWEN_HOME: "~/qwen" } }).path).toBe(
    "/u/me/qwen"
  );
  expect(qwenCodeAcpProfile.command).toBe("qwen");
  expect(qwenCodeAcpProfile.args).toEqual(["--acp"]);
  expect(qwenCodeAcpProfile.systemPrompt).toEqual({ in: "first-block" });
});

it("renders individual hook groups and skills under config home, independently of runtime overrides", () => {
  const context = { home: "/u/me", env: { QWEN_HOME: "/config/qwen", QWEN_RUNTIME_DIR: "/runtime/qwen" } };
  const rendered = qwenCodeInstallAdapter.renderHooks(
    "shared-config",
    [
      { event: "PreToolUse", command: "observer", timeout: 1200, agents: ["qwen-code"] },
      { event: "Stop", command: "observer", timeout: 30, agents: ["qwen-code"] }
    ],
    { owner: "test", version: "1", digest: "sha256:test" },
    context
  );
  expect(rendered).toHaveLength(2);
  expect(rendered[0]?.locator).toMatchObject({
    kind: "json-entry",
    path: "/config/qwen/settings.json",
    pointer: "/hooks/PreToolUse"
  });
  expect(rendered[0]?.content).toMatchObject({ type: "command", command: "observer", timeout: 1_200_000 });
  expect(rendered[1]?.content).toMatchObject({ timeout: 30 });
  expect(
    qwenCodeInstallAdapter.renderSkill(
      "scan-directory",
      {
        type: "skill",
        name: "review",
        files: { "SKILL.md": "---\nname: review\ndescription: Review code\n---\nReview the diff." }
      },
      context
    )[0]?.locator
  ).toEqual({ kind: "dir", path: "/config/qwen/skills/review" });
});
