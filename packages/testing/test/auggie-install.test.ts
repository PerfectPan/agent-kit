import { expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import { applyInstall, HarnessLive, LedgerLock, planInstall, uninstall, verify } from "@rivus/agent-kit-harness/public";
import { readText } from "@rivus/agent-kit-sessions/public";
import { detectAgents } from "@rivus/agent-kit-discovery/public";
import { createMemoryPlatform } from "../src/memory-platform.js";
import { builtinCodingAgents, builtinHookDialects, builtinInstallAdapters, builtinProbeRecipes } from "./providers.js";

it("round-trips Auggie hooks in milliseconds and skills at the agent override without creating discovery evidence", async () => {
  const settings = "/agent/settings.json";
  const original =
    '// Keep user preferences\n{"theme":"dark","hooks":{"PreToolUse":[{"matcher":"read","hooks":[{"command":"user-hook","type":"command"}]}]}}\n';
  const memory = createMemoryPlatform({
    home: "/u/me",
    env: { AUGGIE_CODING_AGENT_DIR: "/agent", AUGMENT_CACHE_DIR: "/cache" },
    files: { [settings]: original }
  });
  const platform = {
    ...memory,
    process: {
      ...memory.process,
      spawn: () => {
        throw new Error("Installation must not launch Auggie");
      },
      self: { host: "test", bootId: "boot", pid: 1, startTime: 0 },
      identify: () => undefined
    }
  };
  const layer = Layer.merge(
    HarnessLive,
    Layer.succeed(LedgerLock, { acquire: () => Effect.void, holder: () => Effect.succeed(undefined) })
  ).pipe(Layer.provideMerge(Layer.succeed(PlatformService, platform)));
  const providers = { hooks: builtinHookDialects, install: builtinInstallAdapters };
  const bundle = {
    owner: "auggie-example",
    version: "1",
    digest: "fixture",
    artifacts: [
      {
        type: "hooks" as const,
        command: "observe --agent {agent}",
        events: { auggie: ["PreToolUse", "PromptSubmit"] },
        timeoutSeconds: 2.009
      },
      {
        type: "skill" as const,
        name: "review",
        files: { "SKILL.md": "---\nname: review\ndescription: Review\n---\nReview" }
      }
    ]
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* applyInstall(yield* planInstall(bundle, { agents: ["auggie"], providers }));
      expect(
        (yield* verify(bundle.owner, { bundle, agents: ["auggie"], providers })).artifacts.every(
          (item) => item.status === "in-sync"
        )
      ).toBe(true);
      expect(
        (yield* planInstall(bundle, { agents: ["auggie"], providers })).steps.every((step) => step.action === "noop")
      ).toBe(true);
    }).pipe(Effect.provide(layer))
  );
  const installed = await readText(platform, settings);
  expect(installed).toContain("Keep user preferences");
  expect(installed).toContain("user-hook");
  expect(installed).toMatch(/"timeout":\s*2009(?:,|})/);
  expect(await readText(platform, "/agent/skills/review/SKILL.md")).toContain("description: Review");
  expect(
    (
      await detectAgents(platform, {
        agents: ["auggie"],
        providers: { identity: builtinCodingAgents, discovery: builtinProbeRecipes }
      })
    )[0]?.status
  ).toBe("missing");
  await Effect.runPromise(uninstall(bundle.owner, { providers }).pipe(Effect.provide(layer)));
  expect(await readText(platform, settings)).toBe(original);
  expect(await platform.fs.stat("/agent/skills/review")).toBeUndefined();
  expect(await platform.fs.stat("/cache")).toBeUndefined();
});
