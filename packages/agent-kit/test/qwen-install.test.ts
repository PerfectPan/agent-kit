import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it } from "vite-plus/test";
import { HarnessLive, applyInstall, planInstall, uninstall, verify } from "../src/harness.js";
import { createNodePlatform } from "../src/node.js";
import { PlatformService } from "../src/platform/effect.js";
import { createMemoryPlatform } from "../src/testing.js";
import { detectAgents } from "../src/discovery.js";

it("does not detect Qwen from installer-written settings or a shared model key", async () => {
  const platform = createMemoryPlatform({
    home: "/u/me",
    env: { OPENAI_API_KEY: "synthetic" },
    files: {
      "/u/me/.qwen/settings.json": "{}",
      "/u/me/.qwen/skills/review/SKILL.md": "Review"
    }
  });
  const result = await detectAgents(platform, { agents: ["qwen-code"] });
  expect(result[0]?.status).toBe("missing");
  expect(JSON.stringify(result)).not.toContain("synthetic");
});

it("installs and removes owned Qwen hooks and skills while preserving unrelated configuration", async () => {
  const scratch = fileURLToPath(new URL("../../../tmp", import.meta.url));
  mkdirSync(scratch, { recursive: true });
  const home = realpathSync(mkdtempSync(join(scratch, "qwen-install-")));
  const settings = join(home, ".qwen/settings.json");
  mkdirSync(join(home, ".qwen"));
  const original = {
    $version: 4,
    model: { name: "custom-model" },
    hooks: {
      enabled: false,
      Stop: [{ matcher: "*", hooks: [{ type: "command", command: "foreign-observer" }] }]
    }
  };
  writeFileSync(settings, JSON.stringify(original));
  const bundle = {
    owner: "qwen-test",
    version: "1",
    digest: "fixture",
    artifacts: [
      { type: "hooks" as const, command: "qwen-observer", timeoutSeconds: 1200, events: { "qwen-code": ["Stop"] } },
      {
        type: "skill" as const,
        name: "review",
        files: { "SKILL.md": "---\nname: review\ndescription: Review code\n---\nReview the diff." }
      }
    ]
  };
  const layer = HarnessLive.pipe(
    Layer.provideMerge(Layer.succeed(PlatformService, createNodePlatform({ home, env: {} })))
  );
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const plan = yield* planInstall(bundle, { agents: ["qwen-code"] });
        expect(plan.status).toBe("ready");
        yield* applyInstall(plan);
        expect(JSON.parse(readFileSync(settings, "utf8"))).toMatchObject({
          ...original,
          hooks: { ...original.hooks, Stop: expect.arrayContaining(original.hooks.Stop) }
        });
        expect(readFileSync(settings, "utf8")).toContain("1200000");
        expect(existsSync(join(home, ".qwen/skills/review/SKILL.md"))).toBe(true);
        const verified = yield* verify("qwen-test");
        expect(verified.artifacts.every((artifact) => artifact.status === "in-sync")).toBe(true);
        const removed = yield* uninstall("qwen-test");
        expect(removed.kept).toEqual([]);
        expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual(original);
        expect(existsSync(join(home, ".qwen/skills/review"))).toBe(false);
      }).pipe(Effect.provide(layer))
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
