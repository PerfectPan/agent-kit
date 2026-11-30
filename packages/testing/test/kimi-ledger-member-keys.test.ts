import { builtinHookDialects as testHooks, builtinInstallAdapters as testInstall } from "./providers.js";
import {
  applyInstall,
  type Bundle,
  ChezmoiExternalOwnerLive,
  FileLedgerRepositoryLive,
  findLegacy,
  inventory,
  LedgerLock,
  locatorKey,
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
import { describe, expect, it, vi } from "vite-plus/test";

import { createMemoryPlatform } from "../src/memory-platform.js";

// Kimi's hooks are `[[hooks]]` entries whose identity is the event and the command together (`memberKeys`), which the
// ledger has to hand back for verify and uninstall to find the entry. Every use case here loads the ledger from the
// file the one before wrote, as separate runs of the kit do.

const HOME = "/u/me";
const KIMI_CONFIG = `${HOME}/.kimi-code/config.toml`;
const LEDGER = `${HOME}/.local/state/agent-kit/harness/user/ledger.json`;
const PROVIDERS = { install: testInstall, hooks: testHooks };
/** The user's configuration, with a hook of their own: the bundle's entries join its `[[hooks]]` list. */
const OWN_CONFIG =
  '# Kimi Code settings\nmodel = "kimi-k2"\n\n[[hooks]]\nevent = "Stop"\ncommand = "/u/me/bin/notify"\n';

const BUNDLE: Bundle = {
  owner: "demo-app",
  version: "1.0.0",
  digest: "kimi-ledger",
  artifacts: [
    {
      type: "hooks",
      command: "/opt/demo/bin/demo-hook --agent {agent}",
      timeoutSeconds: 5,
      events: { kimi: ["SessionStart", "Stop"] }
    }
  ]
};
/** The same bundle with the marker of what an older version installed without a ledger. */
const MARKED: Bundle = { ...BUNDLE, legacyMarkers: ["demo-hook"] };
/** What an older version installed without a ledger: the bundle's command, which carries the marker. */
const LEGACY_COMMAND = "/opt/demo/bin/demo-hook --agent kimi";

function machine(): Platform {
  const memory = createMemoryPlatform({ home: HOME, env: { HOME, PATH: "" }, now: () => 1_700_000_000_000 });
  return {
    ...memory,
    process: {
      run: vi.fn<Platform["process"]["run"]>(() => Promise.reject(new Error("no process should run"))),
      spawn: vi.fn<Platform["process"]["spawn"]>(() => {
        throw new Error("no process should spawn");
      }),
      self: { host: "test-host", bootId: "test-boot", pid: 1, startTime: 0 },
      identify: vi.fn<Platform["process"]["identify"]>(() => undefined)
    }
  } satisfies Platform;
}

function harnessLayer(platform: Platform) {
  return Layer.mergeAll(
    PlatformArtifactFilesLive,
    FileLedgerRepositoryLive,
    ProcessAgentCliLive,
    ChezmoiExternalOwnerLive,
    Layer.succeed(LedgerLock, { acquire: () => Effect.void, holder: () => Effect.succeed(undefined) })
  ).pipe(Layer.provideMerge(Layer.succeed(PlatformService, platform)));
}

/** A file's text, or `undefined` when there is no such file. */
async function text(platform: Platform, path: string): Promise<string | undefined> {
  const decoder = new TextDecoder();
  let out = "";
  try {
    for await (const chunk of platform.fs.read(path)) {
      out += decoder.decode(chunk, { stream: true });
    }
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  return out;
}

type StoredLedger = { entries: Record<string, { locator: Record<string, unknown> }> };

/** The ledger file, as stored. */
async function storedLedger(platform: Platform): Promise<StoredLedger> {
  return JSON.parse((await text(platform, LEDGER)) ?? "null") as StoredLedger;
}

/** Rewrites the ledger file as an earlier version of the kit left it: no locator carries `memberKeys`. */
async function withoutMemberKeys(platform: Platform): Promise<void> {
  const stored = await storedLedger(platform);
  for (const entry of Object.values(stored.entries)) {
    delete entry.locator.memberKeys;
  }
  await platform.fs.writeAtomic(LEDGER, `${JSON.stringify(stored, null, 2)}\n`);
}

/** Installs `bundle` for Kimi on a machine with the user's configuration. */
async function installed(bundle: Bundle = BUNDLE): Promise<Platform> {
  const platform = machine();
  await platform.fs.mkdir(HOME);
  await platform.fs.writeAtomic(KIMI_CONFIG, OWN_CONFIG);
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* applyInstall(yield* planInstall(bundle, { agents: ["kimi"], providers: PROVIDERS }));
    }).pipe(Effect.provide(harnessLayer(platform)))
  );
  return platform;
}

const statuses = (platform: Platform, bundle: Bundle = BUNDLE) =>
  Effect.runPromise(
    verify("demo-app", { bundle, agents: ["kimi"], providers: PROVIDERS }).pipe(
      Effect.map((report) => report.artifacts.map(({ status }) => status)),
      Effect.provide(harnessLayer(platform))
    )
  );

const uninstallAll = (platform: Platform, legacyMarkers?: readonly string[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const report = yield* uninstall("demo-app", { providers: PROVIDERS, legacyMarkers });
      const { entries } = yield* inventory();
      return { kept: report.kept, entries };
    }).pipe(Effect.provide(harnessLayer(platform)))
  );

/** The plan of an uninstall with `legacyMarkers`, each step as its action, whether it is legacy, and its member. */
const legacyUninstallPlan = (platform: Platform, legacyMarkers: readonly string[]) =>
  Effect.runPromise(
    uninstall("demo-app", { providers: PROVIDERS, legacyMarkers }).pipe(
      Effect.map((report) => report.plan.steps.map((step) => [step.action, step.legacy ?? false, step.locator.member])),
      Effect.provide(harnessLayer(platform))
    )
  );

describe("Kimi hook entries read back from the ledger", () => {
  it.each([
    ["missing", undefined],
    ["hook-free", '# Kimi Code settings\nmodel = "kimi-k2" # keep me\n']
  ])("install, verify and uninstall from a %s config", async (_name, initialConfig) => {
    const platform = machine();
    await platform.fs.mkdir(HOME);
    if (initialConfig !== undefined) {
      await platform.fs.writeAtomic(KIMI_CONFIG, initialConfig);
    }
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* applyInstall(yield* planInstall(BUNDLE, { agents: ["kimi"], providers: PROVIDERS }));
      }).pipe(Effect.provide(harnessLayer(platform)))
    );

    const installedConfig = await text(platform, KIMI_CONFIG);
    expect(installedConfig).toContain("[[hooks]]");
    expect(installedConfig).toContain('event = "SessionStart"');
    expect(installedConfig).toContain('event = "Stop"');
    expect(await statuses(platform)).toEqual(["in-sync", "in-sync"]);
    expect(await uninstallAll(platform)).toEqual({ kept: [], entries: [] });
    expect(await text(platform, KIMI_CONFIG)).toBe(initialConfig);
  });

  it("are found by verify and uninstall once the ledger is loaded again, and gone afterwards", async () => {
    const platform = await installed();
    expect(await text(platform, KIMI_CONFIG)).toContain('event = "SessionStart"');
    // Stored as the adapter rendered them.
    expect(Object.values((await storedLedger(platform)).entries).map((entry) => entry.locator.memberKeys)).toEqual([
      ["event", "command"],
      ["event", "command"]
    ]);

    expect(await statuses(platform)).toEqual(["in-sync", "in-sync"]);
    expect(await uninstallAll(platform)).toEqual({ kept: [], entries: [] });
    // Only the bundle's entries go; the user's own hook stays as it was.
    expect(await text(platform, KIMI_CONFIG)).toBe(OWN_CONFIG);
  });

  it("are found as well from a ledger an earlier version wrote without `memberKeys`", async () => {
    const platform = await installed();
    await withoutMemberKeys(platform);
    expect(Object.values((await storedLedger(platform)).entries).map((entry) => entry.locator.memberKeys)).toEqual([
      undefined,
      undefined
    ]);

    expect(await statuses(platform)).toEqual(["in-sync", "in-sync"]);
    expect(await uninstallAll(platform)).toEqual({ kept: [], entries: [] });
    expect(await text(platform, KIMI_CONFIG)).toBe(OWN_CONFIG);
  });

  it("are not taken for a legacy install of their own by a reinstall with legacy markers, which leaves them as they are", async () => {
    const platform = await installed(MARKED);
    const installedText = await text(platform, KIMI_CONFIG);
    // The legacy scan finds each entry by its event and command, as the ledger holds it, so there is nothing to replace.
    const plan = await Effect.runPromise(
      planInstall(MARKED, { agents: ["kimi"], providers: PROVIDERS }).pipe(Effect.provide(harnessLayer(platform)))
    );
    expect(plan.steps.map((step) => [step.action, step.legacy])).toEqual([
      ["noop", undefined],
      ["noop", undefined]
    ]);
    await Effect.runPromise(applyInstall(plan).pipe(Effect.provide(harnessLayer(platform))));
    expect(await text(platform, KIMI_CONFIG)).toBe(installedText);
    expect(await statuses(platform, MARKED)).toEqual(["in-sync", "in-sync"]);
    expect(await uninstallAll(platform)).toEqual({ kept: [], entries: [] });
    expect(await text(platform, KIMI_CONFIG)).toBe(OWN_CONFIG);
  });

  it("let an uninstall with legacy markers remove an older version's untracked hook by its event and command", async () => {
    const platform = machine();
    await platform.fs.mkdir(HOME);
    // Installed by an older version, without a ledger; it carries the marker.
    await platform.fs.writeAtomic(
      KIMI_CONFIG,
      `${OWN_CONFIG}\n[[hooks]]\nevent = "SessionStart"\ncommand = "${LEGACY_COMMAND}"\n`
    );
    expect(await legacyUninstallPlan(platform, ["demo-hook"])).toEqual([
      ["remove", true, `SessionStart\u001f${LEGACY_COMMAND}`]
    ]);
    expect(await uninstallAll(platform, ["demo-hook"])).toEqual({ kept: [], entries: [] });
    // Only the old hook goes; the user's own stays as it was.
    expect(await text(platform, KIMI_CONFIG)).toBe(OWN_CONFIG);
  });
});

describe("findLegacy: an older version's untracked Kimi hooks", () => {
  /** A machine whose Kimi config holds the user's own hook and two untracked hooks of one command under two events. */
  async function withLegacyHooks(): Promise<Platform> {
    const platform = machine();
    await platform.fs.mkdir(HOME);
    const hook = (event: string): string => `[[hooks]]\nevent = "${event}"\ncommand = "${LEGACY_COMMAND}"\n`;
    await platform.fs.writeAtomic(KIMI_CONFIG, `${OWN_CONFIG}\n${hook("SessionStart")}\n${hook("Stop")}`);
    return platform;
  }

  /** The legacy listing for Kimi under `markers`, as the use case returns it. */
  const listing = (platform: Platform, legacyMarkers: readonly string[]) =>
    Effect.runPromise(
      findLegacy("demo-app", { agents: ["kimi"], legacyMarkers, providers: PROVIDERS }).pipe(
        Effect.provide(harnessLayer(platform))
      )
    );

  /** The keys of the legacy steps an uninstall with `markers` plans, as the listing's entries are keyed. */
  const removalKeys = (platform: Platform, legacyMarkers: readonly string[]) =>
    Effect.runPromise(
      uninstall("demo-app", { providers: PROVIDERS, legacyMarkers }).pipe(
        Effect.map((report) =>
          report.plan.steps
            .filter((step) => step.legacy === true)
            .map((step) => locatorKey(step.locator))
            .toSorted()
        ),
        Effect.provide(harnessLayer(platform))
      )
    );

  it("lists each as a hook by its own event and command, under the locator the ledger would hold", async () => {
    const platform = await withLegacyHooks();
    // A `[[hooks]]` entry's identity is its event and command together, so `member` joins them; the entry's own
    // event and command are what the listing reports.
    const locator = (event: string) => ({
      kind: "toml-entry",
      path: KIMI_CONFIG,
      pointer: "/hooks",
      member: `${event}\u001f${LEGACY_COMMAND}`,
      memberKeys: ["event", "command"]
    });
    expect(await listing(platform, ["demo-hook"])).toEqual([
      {
        agent: "kimi",
        locator: locator("SessionStart"),
        kind: "toml-entry",
        event: "SessionStart",
        command: LEGACY_COMMAND,
        treatment: "replace"
      },
      {
        agent: "kimi",
        locator: locator("Stop"),
        kind: "toml-entry",
        event: "Stop",
        command: LEGACY_COMMAND,
        treatment: "replace"
      }
    ]);
    // The user's own hook carries no marker and stays off the listing; what is listed is exactly what an uninstall
    // with the same markers removes.
    const listed = (await listing(platform, ["demo-hook"])).map((entry) => locatorKey(entry.locator)).toSorted();
    expect(await removalKeys(platform, ["demo-hook"])).toEqual(listed);
  });
});
