import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { type ArtifactLocatorSnapshot } from "../../domain/install-plan/value-objects/artifact-locator.js";
import { LedgerRepository, type LedgerRepositoryShape } from "../ports.js";
import { type LedgerSchemaVersion, type LedgerSnapshot } from "../../domain/ledger/aggregates/ledger.js";
import { locatorKey } from "../../domain/install-plan/value-objects/artifact-locator.js";
import type { LedgerEntrySnapshot } from "../../domain/ledger/entities/ledger-entry.js";
import { loadLedger, saveLedger } from "./ledger-session.js";

const scope = { key: "user", scope: "user" } as const;
const snapshot = { schemaVersion: 1, lineage: "fixture", revision: 0, entries: {}, pending: [] };

/** A repository that holds one snapshot and refuses to be written to. */
const holding = (value: unknown): LedgerRepositoryShape => ({
  load: () => Effect.succeed(value as LedgerSnapshot),
  save: () => Effect.die("unexpected save"),
  putPreImage: () => Effect.die("unexpected putPreImage"),
  getPreImage: () => Effect.die("unexpected getPreImage")
});

/** A repository that stores each snapshot as it is given and hands it back as stored, with nothing but JSON between:
 * what an implementation written against the port's convention does. */
function memory(initial: LedgerSnapshot | undefined): {
  readonly repository: LedgerRepositoryShape;
  readonly saves: LedgerSnapshot[];
} {
  const copy = (value: LedgerSnapshot): LedgerSnapshot => JSON.parse(JSON.stringify(value)) as LedgerSnapshot;
  let stored = initial;
  const saves: LedgerSnapshot[] = [];
  return {
    saves,
    repository: {
      load: () => Effect.succeed(stored === undefined ? undefined : copy(stored)),
      save: (_scope, saved, expectedRevision) =>
        Effect.sync(() => {
          if (stored?.revision !== expectedRevision) {
            throw new Error("RevisionConflict");
          }
          stored = copy(saved);
          saves.push(stored);
        }),
      putPreImage: () => Effect.die("unexpected putPreImage"),
      getPreImage: () => Effect.die("unexpected getPreImage")
    }
  };
}

const hookEntry = (path: string): LedgerEntrySnapshot => ({
  locator: { kind: "file", path },
  owners: ["demo-app"],
  activeOwner: "demo-app",
  agents: ["claude-code"],
  bundleVersion: "1",
  toolVersion: "0.28.0",
  contentHash: `sha256:${"a".repeat(64)}`,
  preImage: { existed: false },
  appliedAt: "2026-11-01T00:00:00.000Z",
  entryRevision: 1
});

describe("loadLedger", () => {
  // `it.effect.each` hands a case's row to the callback as one argument.
  it.effect.each([
    ["null snapshot", null],
    ["array snapshot", []],
    ["non-object snapshot", "invalid"],
    ["null entries", { ...snapshot, entries: null }],
    ["array entries", { ...snapshot, entries: [] }],
    ["non-object entries", { ...snapshot, entries: 1 }],
    ["null pending", { ...snapshot, pending: null }],
    ["object pending", { ...snapshot, pending: {} }],
    ["non-object pending", { ...snapshot, pending: "invalid" }]
  ])("rejects an external repository's %s as InvalidLedger", ([, value]) =>
    Effect.gen(function* () {
      expect(yield* Effect.exit(loadLedger(scope))).toEqual(
        Exit.fail({ _tag: "InvalidLedger", reason: "entries or pending are missing" })
      );
    }).pipe(
      // Simulate a JavaScript repository that does not honor the port's declared return type.
      Effect.provideService(LedgerRepository, holding(value))
    )
  );

  it.effect.each([2, 3] as const satisfies readonly LedgerSchemaVersion[])(
    "reads an external repository's schema-%i ledger in the kit's spelling, as it does the file repository's",
    (schemaVersion) => {
      // As 0.28.0 spelled a path on Windows: the directories realpath resolved with backslashes, the file appended
      // with `/`. Whichever repository holds the ledger, the kit finds the record under the locator it resolves.
      const hook = {
        kind: "json-entry",
        path: String.raw`C:\me\.claude/settings.json`,
        pointer: "/hooks/Stop",
        member: "/opt/demo/bin/demo-hook --agent claude-code",
        memberIn: "hook-group"
      } as const;
      const entry: LedgerEntrySnapshot = { ...hookEntry(hook.path), locator: hook };
      const stored: LedgerSnapshot = {
        schemaVersion,
        lineage: "fixture",
        revision: 1,
        entries: { [locatorKey(hook)]: entry },
        pending: []
      };
      const forward = { ...hook, path: "C:/me/.claude/settings.json" };
      return Effect.gen(function* () {
        const loaded = yield* loadLedger(scope);
        expect(loaded.stored).toBe(true);
        expect(loaded.ledger.entries().map((item) => item.locator)).toEqual([forward]);
        expect(loaded.ledger.toSnapshot()).toEqual({
          ...stored,
          schemaVersion: 2,
          entries: { [locatorKey(forward)]: { ...entry, locator: forward } }
        });
      }).pipe(Effect.provideService(LedgerRepository, holding(stored)));
    }
  );

  it.effect("restores the memberKeys a lookup gives an element locator stored without them", () => {
    // As 0.28.0 saved a Kimi hook once it had read the ledger through a shape without `memberKeys`.
    const hook = {
      kind: "toml-entry",
      path: "/u/me/.kimi-code/config.toml",
      pointer: "/hooks",
      member: "SessionStart\u001f/opt/demo/bin/demo-hook --agent kimi",
      memberIn: "element"
    } as const satisfies ArtifactLocatorSnapshot;
    const entry: LedgerEntrySnapshot = { ...hookEntry(hook.path), locator: hook };
    const stored: LedgerSnapshot = {
      schemaVersion: 2,
      lineage: "fixture",
      revision: 1,
      entries: { [locatorKey(hook)]: entry },
      pending: []
    };
    const keys = (locator: ArtifactLocatorSnapshot): readonly string[] | undefined =>
      locator.path === hook.path && locator.pointer === hook.pointer ? ["event", "command"] : undefined;
    return Effect.gen(function* () {
      expect((yield* loadLedger(scope)).ledger.entries().map((item) => item.locator)).toEqual([hook]);
      const loaded = yield* loadLedger(scope, undefined, keys);
      const keyed = { ...hook, memberKeys: ["event", "command"] };
      expect(loaded.ledger.entries().map((item) => item.locator)).toEqual([keyed]);
      // Under the key it was stored under, so that what the next change saves carries the keys.
      expect(loaded.ledger.toSnapshot().entries).toEqual({ [locatorKey(hook)]: { ...entry, locator: keyed } });
    }).pipe(Effect.provideService(LedgerRepository, holding(stored)));
  });

  it.effect("refuses an external repository's ledger of an unknown version before reading its records", () => {
    // A repository that leaves the version to the kit hands over what a newer kit wrote: a version this one does not
    // know, with entries of another shape. Read before its version is judged, such an entry fails as a defect, which
    // `doctor` cannot report.
    const newer = {
      schemaVersion: 4,
      lineage: "lineage",
      revision: 1,
      entries: { k: { target: "C:/x" } },
      pending: []
    };
    return Effect.gen(function* () {
      expect(yield* Effect.exit(loadLedger(scope))).toEqual(
        Exit.fail({ _tag: "LedgerVersionUnsupported", schemaVersion: 4, supported: [1, 2, 3] })
      );
    }).pipe(Effect.provideService(LedgerRepository, holding(newer)));
  });

  it.effect("refuses an external repository's ledger whose records fall together under one locator", () => {
    const hook = { kind: "file", path: String.raw`C:\me\.claude\hooks\demo` } as const;
    const entry = hookEntry(hook.path);
    const forward = { ...hook, path: "C:/me/.claude/hooks/demo" };
    const stored: LedgerSnapshot = {
      schemaVersion: 2,
      lineage: "fixture",
      revision: 1,
      entries: { [locatorKey(hook)]: entry, [locatorKey(forward)]: { ...entry, locator: forward } },
      pending: []
    };
    return Effect.gen(function* () {
      // Both keys as the ledger holds them, and a remedy that names no file: the repository may have none.
      expect(yield* Effect.exit(loadLedger(scope))).toStrictEqual(
        Exit.fail({
          _tag: "InvalidLedger",
          reason:
            "two entries name one locator once read with forward separators, as an earlier version stored it under both " +
            `spellings, under the keys ${locatorKey(hook)} and ${locatorKey(forward)}: keep the entry that describes ` +
            "what is installed and delete the other from the ledger"
        })
      );
    }).pipe(Effect.provideService(LedgerRepository, holding(stored)));
  });
});

describe("saveLedger", () => {
  it.effect.each([
    { path: String.raw`C:\me\.claude\hooks\demo`, forward: "C:/me/.claude/hooks/demo", version: 3 },
    { path: "/u/me/.claude/hooks/demo", forward: "/u/me/.claude/hooks/demo", version: 2 }
  ] as const)(
    "hands a repository that stores the snapshot as given a ledger with $path in schema version $version",
    ({ path, forward, version: schemaVersion }) => {
      // The version is the application's to set, as the migration is: a repository that knew nothing of it would
      // store a migrated Windows ledger as 2, which a binary of 0.28.0 reads under its own path spelling.
      const entry = hookEntry(path);
      const forwardLocator = { kind: "file", path: forward } as const;
      const stored: LedgerSnapshot = {
        schemaVersion: 2,
        lineage: "fixture",
        revision: 1,
        entries: { [locatorKey(entry.locator)]: entry },
        pending: []
      };
      const { repository, saves } = memory(stored);
      return Effect.gen(function* () {
        const loaded = yield* loadLedger(scope);
        yield* saveLedger(scope, loaded, loaded.ledger.updateDirectories("demo-app", [forward], []));
        expect(saves).toHaveLength(1);
        expect(saves[0]).toEqual({
          ...stored,
          schemaVersion,
          revision: 2,
          entries: { [locatorKey(forwardLocator)]: { ...entry, locator: forwardLocator } },
          directories: { [forward]: { path: forward, owners: ["demo-app"], entryRevision: 2 } }
        });
        // The repository reads back what it was given, as the repository conformance suite requires.
        expect(yield* repository.load(scope)).toStrictEqual(saves[0]);
      }).pipe(Effect.provideService(LedgerRepository, repository));
    }
  );
});
