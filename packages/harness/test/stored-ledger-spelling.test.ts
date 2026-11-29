import { PlatformService } from "@rivus/agent-kit-platform/effect";
import type { Platform } from "@rivus/agent-kit-platform/public";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { ArtifactFiles, type ArtifactFilesShape } from "../src/application/ports.js";
import { registrationLookup, registrationState } from "../src/application/services/observe.js";
import { buildInstallPlan } from "../src/domain/install-plan/factories/build-install-plan.js";
import { type ArtifactLocatorSnapshot, locatorKey } from "../src/domain/install-plan/value-objects/artifact-locator.js";
import { Ledger } from "../src/domain/ledger/aggregates/ledger.js";
import { readStoredLedger } from "../src/domain/ledger/services/stored-ledger.js";
import { type ContentHash } from "../src/domain/ledger/value-objects/content-hash.js";
import { builtinInstallAdapters } from "./support/providers.js";

/**
 * A ledger that 0.28.0 and earlier wrote on Windows spells the directories realpath resolved with backslashes and
 * appends the file with `/`. The kit now resolves the same file with forward separators and compares locators as
 * strings, so a stored snapshot is read through `readStoredLedger`, as `loadLedger` does, before the domain sees it.
 */
const OLD = String.raw`C:\me\.claude/settings.json`;
const NEW = "C:/me/.claude/settings.json";
const H = (c: string): ContentHash => `sha256:${c.repeat(64)}`;
const at = (path: string, member: string): ArtifactLocatorSnapshot => ({
  kind: "json-entry",
  path,
  pointer: "/hooks/Stop",
  member,
  memberIn: "hook-group"
});
const hookContent = (command: string) => ({ type: "command", command });
const target = { scope: "user", agents: ["claude-code"], roots: ["C:/me/.claude"] } as const;
const entryOf = (locator: ArtifactLocatorSnapshot, agent = "claude-code") => ({
  locator,
  owners: ["demo-app"],
  activeOwner: "demo-app",
  agents: [agent],
  bundleVersion: "1",
  toolVersion: "0.28.0",
  contentHash: H("c"),
  preImage: { existed: false },
  appliedAt: "2026-11-01T00:00:00.000Z",
  entryRevision: 1
});

/** The ledger as `loadLedger` hands it over: the stored snapshot read in the kit's spelling, then the domain's checks. */
function storedLedger(snapshot: object) {
  const decoded = readStoredLedger(snapshot as Parameters<typeof readStoredLedger>[0]);
  if (!decoded.ok) {
    throw new Error(JSON.stringify(decoded.error));
  }
  const restored = Ledger.restore(decoded.value);
  if (!restored.ok) {
    throw new Error(JSON.stringify(restored.error));
  }
  return restored.value;
}

const steps = (plan: ReturnType<typeof buildInstallPlan>) =>
  plan.ok ? plan.value.steps.map((step) => step.toSnapshot()) : plan.error;

describe("a ledger stored with backslash separators", () => {
  const userHook = "/opt/demo/bin/demo-hook --verbose --agent claude-code";

  it("still protects a hook its user changed: another owner's legacy removal is a conflict, not a step", () => {
    const kept = at(OLD, userHook);
    const ledger = storedLedger({
      schemaVersion: 2,
      lineage: "lineage",
      revision: 3,
      entries: {},
      pending: [],
      kept: { [locatorKey(kept)]: { locator: kept, owner: "demo-app", keptAt: "2026-11-01T00:00:00.000Z" } }
    });
    const seen = { locator: at(NEW, userHook), hash: H("a"), content: hookContent(userHook) };
    const plan = buildInstallPlan(
      {
        legacyTexts: new Map([[seen, { text: userHook }]]),
        planId: "plan-1",
        bundle: {
          owner: "other-app",
          version: "2",
          digest: "d",
          legacyMarkers: ["demo-hook"],
          artifacts: [{ type: "hooks", command: "/opt/other-hook", events: { "claude-code": ["Stop"] } }]
        },
        target,
        desired: [
          {
            agent: "claude-code",
            locator: at(NEW, "/opt/other-hook"),
            content: hookContent("/opt/other-hook"),
            hash: H("b"),
            strategy: "shared-config"
          }
        ]
      },
      ledger,
      [seen]
    );

    // The plan refuses to remove the hook the user kept, as a conflict at the locator the kit resolves, and plans
    // nothing else: the conflict is the whole plan.
    expect(plan).toEqual({
      ok: false,
      error: {
        _tag: "PlanConflict",
        planId: "plan-1",
        conflicts: [{ step: expect.objectContaining({ action: "conflict", locator: at(NEW, userHook) }), choices: [] }]
      }
    });
  });

  it("plans a reinstall of the owner's own hook as a no-op, not as overlapping locators", () => {
    const command = "/opt/demo/bin/demo-hook --agent claude-code";
    const ledger = storedLedger({
      schemaVersion: 2,
      lineage: "lineage",
      revision: 1,
      entries: { [locatorKey(at(OLD, command))]: entryOf(at(OLD, command)) },
      pending: []
    });
    const want = at(NEW, command);
    const content = hookContent(command);
    // The use case observes the ledger's held locators and the desired ones, each once.
    const observed = [
      ...new Map(
        [...ledger.entries().map((entry) => entry.locator), want].map((locator) => [
          locatorKey(locator),
          { locator, hash: H("c"), content }
        ])
      ).values()
    ];
    const plan = buildInstallPlan(
      {
        legacyTexts: new Map(),
        planId: "plan-2",
        bundle: { owner: "demo-app", version: "1", digest: "d", artifacts: [] },
        target,
        desired: [{ agent: "claude-code", locator: want, content, hash: H("c"), strategy: "shared-config" }]
      },
      ledger,
      observed
    );

    expect(steps(plan)).toEqual([expect.objectContaining({ action: "noop", locator: want })]);
  });

  it("matches a Codex plugin registration with what the command line records under a home spelled with backslashes", async () => {
    const recorded: ArtifactLocatorSnapshot = {
      kind: "cli-registration",
      path: String.raw`C:\me\.codex/config.toml`,
      pointer: "/plugins/demo-app@demo-app"
    };
    const forward: ArtifactLocatorSnapshot = { ...recorded, path: "C:/me/.codex/config.toml" };
    const ledger = storedLedger({
      schemaVersion: 2,
      lineage: "lineage",
      revision: 1,
      entries: { [locatorKey(recorded)]: entryOf(recorded, "codex") },
      pending: []
    });
    expect(ledger.entry(recorded)).toBeUndefined();
    expect(ledger.entry(forward)).toMatchObject({ locator: forward });

    // `os.homedir()` as Windows spells it: the adapter joins the rest with `/`, realpath answers with backslashes.
    const lookup = registrationLookup({ codex: builtinInstallAdapters.codex }, { home: "C:\\me", env: {} });
    const linkTarget = (locator: ArtifactLocatorSnapshot) =>
      Effect.runPromise(
        registrationState(locator, lookup).pipe(
          Effect.provideService(PlatformService, {
            os: "win32",
            fs: { realpath: async (path: string) => path.replaceAll("/", "\\") }
          } as unknown as Platform),
          Effect.provideService(ArtifactFiles, {
            read: () => Effect.undefined
          } as unknown as ArtifactFilesShape)
        )
      );
    // The stored spelling disagrees with the command line's own record, which reads as a symlinked target the plan
    // must not remove through; the entry as read agrees.
    expect(await linkTarget(recorded)).toMatchObject({ symlinkTarget: forward.path });
    expect(await linkTarget(ledger.entry(forward)?.locator ?? forward)).not.toHaveProperty("symlinkTarget");
  });
});
