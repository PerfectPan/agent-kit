import {
  applyInstall,
  type Bundle,
  ChezmoiExternalOwnerLive,
  FileLedgerRepositoryLive,
  LedgerLock,
  planInstall,
  PlatformArtifactFilesLive,
  ProcessAgentCliLive,
  uninstall,
  verify
} from "@rivus/agent-kit-harness/public";
import type { Platform } from "@rivus/agent-kit-platform/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it } from "vite-plus/test";
import { createMemoryPlatform } from "../src/memory-platform.js";
import { builtinInstallAdapters, builtinHookDialects } from "./providers.js";

const providers = { install: builtinInstallAdapters, hooks: builtinHookDialects };
const bundle: Bundle = {
  owner: "droid-example",
  version: "1.0.0",
  digest: "fixture",
  artifacts: [
    {
      type: "hooks",
      command: "/opt/example/hook --agent {agent}",
      events: { droid: ["Stop", "UserPromptSubmit"] },
      timeoutSeconds: 5
    },
    {
      type: "skill",
      name: "example",
      files: { "SKILL.md": "---\nname: example\ndescription: Example\n---\nExample skill" }
    }
  ]
};

it("round-trips owned hooks and skills without replacing hooks.json or user settings", async () => {
  const root = "/custom/.factory";
  const originals = {
    [`${root}/settings.json`]:
      '{"model":"example","hooks":{"Stop":[{"hooks":[{"type":"command","command":"settings-hook"}]}]}}\n',
    [`${root}/hooks.json`]: '{"Stop":[{"hooks":[{"type":"command","command":"standalone-hook"}]}]}\n',
    [`${root}/settings.local.json`]:
      '// Preserve this comment\n{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"local-hook"}]}]},"theme":"dark"}\n'
  };
  const memory = createMemoryPlatform({ home: "/u/me", env: { FACTORY_HOME_OVERRIDE: "/custom" }, files: originals });
  const platform: Platform = {
    ...memory,
    process: {
      ...memory.process,
      spawn() {
        throw new Error("No subprocess needed for file installation");
      },
      identify: () => undefined,
      self: { host: "test-host", bootId: "test-boot", pid: 1, startTime: 0 }
    }
  };
  const layer = Layer.mergeAll(
    PlatformArtifactFilesLive,
    FileLedgerRepositoryLive,
    ProcessAgentCliLive,
    ChezmoiExternalOwnerLive,
    Layer.succeed(LedgerLock, { acquire: () => Effect.void, holder: () => Effect.succeed(undefined) })
  ).pipe(Layer.provideMerge(Layer.succeed(PlatformService, platform)));
  const read = async (path: string) => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const chunk of platform.fs.read(path)) {
      text += decoder.decode(chunk, { stream: true });
    }
    return text;
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* applyInstall(yield* planInstall(bundle, { agents: ["droid"], providers }));
      const report = yield* verify(bundle.owner, { bundle, agents: ["droid"], providers });
      expect(report.artifacts.map(({ status }) => status)).toEqual(["in-sync", "in-sync", "in-sync"]);
      const next = yield* planInstall(bundle, { agents: ["droid"], providers });
      expect(next.steps.every(({ action }) => action === "noop")).toBe(true);
    }).pipe(Effect.provide(layer))
  );
  const installed = await read(`${root}/settings.local.json`);
  expect(installed).toContain("// Preserve this comment");
  expect(installed).toContain("local-hook");
  expect(installed.match(/example\/hook/g)).toHaveLength(2);
  expect(await read(`${root}/settings.json`)).toBe(originals[`${root}/settings.json`]);
  expect(await read(`${root}/hooks.json`)).toBe(originals[`${root}/hooks.json`]);
  expect(await read(`${root}/skills/example/SKILL.md`)).toContain("Example skill");
  const removed = await Effect.runPromise(uninstall(bundle.owner, { providers }).pipe(Effect.provide(layer)));
  expect(removed.kept).toEqual([]);
  for (const [path, original] of Object.entries(originals)) {
    expect(await read(path)).toBe(original);
  }
  expect(await platform.fs.stat(`${root}/skills/example/SKILL.md`)).toBeUndefined();
});
