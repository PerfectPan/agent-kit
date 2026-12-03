import { existsSync } from "node:fs";

import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { applyInstall } from "../src/application/use-cases/apply-install.js";
import { inventory } from "../src/application/use-cases/inventory.js";
import { planInstall } from "../src/application/use-cases/plan-install.js";
import { uninstall } from "../src/application/use-cases/uninstall.js";
import { verify } from "../src/application/use-cases/verify.js";
import { demoBundle } from "./support/bundles.js";
import { removeTestHomes, testHome } from "./support/home.js";
import {
  isolatedLayer,
  registerUninstallCreatedConfigCases,
  testHooks,
  testInstall
} from "./support/uninstall-created-config.js";

afterEach(removeTestHomes);

registerUninstallCreatedConfigCases("codex");

describe("uninstall of configuration files created by install", () => {
  it.effect(
    "round-trips a seven-agent bundle, removes owned directories and their recorded ancestors, and retains user files",
    () => {
      const home = testHome();
      const agents = ["claude-code", "codex", "gemini-cli", "grok", "cursor", "opencode", "pi"] as const;
      return Effect.gen(function* () {
        const plan = yield* planInstall(demoBundle(), {
          agents,
          providers: { install: testInstall, hooks: testHooks }
        });
        expect(plan.commands).toEqual([]);
        yield* applyInstall(plan);
        expect(new Set((yield* inventory()).entries.flatMap((entry) => entry.agents))).toEqual(new Set(agents));
        expect(
          new Set(
            (yield* verify("demo-app", {
              bundle: demoBundle(),
              agents,
              providers: { install: testInstall, hooks: testHooks }
            })).artifacts.map((entry) => entry.status)
          )
        ).toEqual(new Set(["in-sync"]));
        const userDirectory = ".gemini/extensions/demo-app";
        home.write(`${userDirectory}/notes.txt`, "User notes.\n");

        const removed = yield* uninstall("demo-app", {
          providers: { install: testInstall, hooks: testHooks }
        });
        expect(removed.kept).toEqual([{ kind: "dir", path: home.path(userDirectory) }]);
        expect(home.read(`${userDirectory}/notes.txt`)).toBe("User notes.\n");
        expect(home.read(".codex/config.toml")).toBeUndefined();
        for (const path of [
          ".claude/skills/demo-app",
          ".claude/skills/demo-skill",
          ".cursor/plugins/local/demo-app",
          ".agents/skills/demo-skill",
          ".grok/hooks/demo-app.json",
          ".config/opencode/plugins/demo-app.js",
          ".pi/agent/extensions/demo-app.ts"
        ]) {
          expect(existsSync(home.path(path))).toBe(false);
        }
        // The ancestors the install positively recorded leave with the artifacts, empty; the user's kept directory
        // keeps its ancestors, and what the ledger predates stays as it is.
        for (const path of [
          ".claude",
          ".claude/skills",
          ".codex",
          ".grok",
          ".grok/hooks",
          ".cursor",
          ".cursor/plugins",
          ".cursor/plugins/local",
          ".agents",
          ".agents/skills",
          ".config/opencode",
          ".config/opencode/plugins",
          ".pi/agent",
          ".pi/agent/extensions"
        ]) {
          expect(existsSync(home.path(path))).toBe(false);
        }
        // The roots themselves and the user's kept directory stay: a claim covers ancestors within the roots only.
        for (const path of [".config", ".pi", ".gemini", ".gemini/extensions", ".gemini/extensions/demo-app"]) {
          expect(existsSync(home.path(path))).toBe(true);
        }
        expect((yield* inventory()).entries).toEqual([]);
      }).pipe(Effect.provide(isolatedLayer(home)));
    }
  );
});
