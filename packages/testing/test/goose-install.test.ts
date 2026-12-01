import { expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Platform } from "@rivus/agent-kit-platform/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import { applyInstall, HarnessLive, LedgerLock, planInstall, uninstall, verify } from "@rivus/agent-kit-harness/public";
import { createMemoryPlatform } from "../src/memory-platform.js";
import { builtinHookDialects, builtinInstallAdapters } from "./providers.js";

it("installs, verifies and removes Goose's owned plugin and skill while preserving user files", async () => {
  const home = "/u/me";
  const config = "/portable/config/config.yaml";
  const plugin = "/portable/.agents/plugins/goose-example-tools/hooks/hooks.json";
  const other = "/portable/.agents/plugins/user/hooks/hooks.json";
  const skill = `${home}/.agents/skills/review/SKILL.md`;
  const memory = createMemoryPlatform({
    home,
    env: { GOOSE_PATH_ROOT: "/portable" },
    files: {
      [config]: "{ // Keep the user's comments\n}",
      [other]: "export default async () => ({})",
      [`${home}/.profile`]: ""
    }
  });
  const platform: Platform = {
    ...memory,
    process: {
      ...memory.process,
      spawn: () => {
        throw new Error("No agent process should start during installation");
      },
      self: { host: "test-host", bootId: "test-boot", pid: 1, startTime: 0 },
      identify: () => undefined
    }
  };
  const layer = Layer.merge(
    HarnessLive,
    Layer.succeed(LedgerLock, { acquire: () => Effect.void, holder: () => Effect.succeed(undefined) })
  ).pipe(Layer.provideMerge(Layer.succeed(PlatformService, platform)));
  const providers = { hooks: builtinHookDialects, install: builtinInstallAdapters };
  const bundle = {
    owner: "example-tools",
    version: "1",
    digest: "fixture",
    artifacts: [
      { type: "hooks" as const, command: "observe --agent {agent}", events: { goose: ["PreToolUse", "Stop"] } },
      { type: "skill" as const, name: "review", files: { "SKILL.md": "# Review" } }
    ]
  };
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(effect.pipe(Effect.provide(layer)));
  await run(Effect.flatMap(planInstall(bundle, { agents: ["goose"], providers }), applyInstall));
  expect(await platform.fs.stat(plugin)).toMatchObject({ kind: "file" });
  expect(await platform.fs.stat(skill)).toMatchObject({ kind: "file" });
  const report = await run(verify(bundle.owner, { bundle, agents: ["goose"], providers }));
  expect(report.artifacts.map(({ status }) => status)).toEqual(["in-sync", "in-sync"]);
  const next = await run(planInstall(bundle, { agents: ["goose"], providers }));
  expect(next.steps.every(({ action }) => action === "noop")).toBe(true);
  const installed: Uint8Array[] = [];
  for await (const chunk of platform.fs.read(plugin)) {
    installed.push(chunk);
  }
  const configValue = JSON.parse(Buffer.concat(installed).toString());
  expect(configValue.hooks.PreToolUse[0]).toEqual({ hooks: [{ type: "command", command: "observe --agent goose" }] });
  expect(configValue.hooks.Stop).toHaveLength(1);
  await run(uninstall(bundle.owner, { providers }));
  expect(await platform.fs.stat(plugin)).toBeUndefined();
  expect(await platform.fs.stat(skill)).toBeUndefined();
  const decode = async (path: string) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of platform.fs.read(path)) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString();
  };
  expect(await decode(config)).toBe("{ // Keep the user's comments\n}");
  expect(await decode(other)).toBe("export default async () => ({})");
  expect(await platform.fs.stat("/portable/data")).toBeUndefined();
});
