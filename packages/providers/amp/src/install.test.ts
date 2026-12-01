import { expect, it } from "vite-plus/test";
import { ampInstallAdapter as adapter } from "./install.js";

const bundle = { owner: "@example/tools", version: "1.0.0", digest: "fixture" };
const context = { home: "/u/me", env: { XDG_CONFIG_HOME: "/config" } };

it("places only the owned bridge under the XDG plugin root and leaves settings alone", () => {
  const artifacts = adapter.renderHooks(
    "native-plugin",
    [{ event: "agent.end", command: "observe", agents: ["amp"] }],
    bundle,
    context
  );
  expect(artifacts).toHaveLength(1);
  expect(artifacts[0]?.locator).toEqual({ kind: "file", path: "/config/amp/plugins/example-tools.js" });
  expect(adapter.roots(context)).toEqual(["/config/amp", "/u/me/.agents"]);
  expect(adapter.hookFile("native-plugin", bundle)).toBe("~/.config/amp/plugins/example-tools.js");
  expect(adapter.renderHooks("native-plugin", [], bundle, context)).toEqual([]);
});

it("renders a shared skill with its resources without moving it with the Amp config root", () => {
  const files = { "SKILL.md": "# Review", "references/checklist.md": "Check the diff." };
  expect(adapter.renderSkill("scan-directory", { type: "skill", name: "review", files }, context)).toEqual([
    { locator: { kind: "dir", path: "/u/me/.agents/skills/review" }, content: files, strategy: "scan-directory" }
  ]);
});
