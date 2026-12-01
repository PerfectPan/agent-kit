import { expect, it } from "vite-plus/test";
import { kiloInstallAdapter as adapter } from "./install.js";

const bundle = { owner: "@example/tools", version: "1.0.0", digest: "fixture" };

it.each([
  [{}, "/u/me/.config/kilo"],
  [{ XDG_CONFIG_HOME: "/config", XDG_DATA_HOME: "/data", KILO_CONFIG_DIR: "/extra" }, "/config/kilo"],
  [{ XDG_CONFIG_HOME: "relative" }, "/u/me/.config/kilo"]
] as const)("installs the bridge into the global config search root for %j", (env, root) => {
  const context = { home: "/u/me", env };
  const rendered = adapter.renderHooks(
    "native-plugin",
    [{ event: "session.status", command: "observe", agents: ["kilo"] }],
    bundle,
    context
  );
  expect(rendered).toHaveLength(1);
  expect(rendered[0]?.locator).toEqual({ kind: "file", path: `${root}/plugins/example-tools.js` });
  expect(adapter.roots(context)).toEqual([root, "/u/me/.agents"]);
  expect(adapter.renderHooks("native-plugin", [], bundle, context)).toEqual([]);
  expect(
    adapter.renderSkill(
      "scan-directory",
      { type: "skill", name: "review", files: { "SKILL.md": "# Review" } },
      context
    )[0]?.locator
  ).toEqual({ kind: "dir", path: "/u/me/.agents/skills/review" });
});
