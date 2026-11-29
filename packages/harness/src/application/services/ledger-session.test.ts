import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { LedgerRepository } from "../ports.js";
import { loadLedger } from "./ledger-session.js";
import { type LedgerSchemaVersion, type LedgerSnapshot } from "../../domain/ledger/aggregates/ledger.js";
import { locatorKey } from "../../domain/install-plan/value-objects/artifact-locator.js";
import type { LedgerEntrySnapshot } from "../../domain/ledger/entities/ledger-entry.js";

const scope = { key: "user", scope: "user" } as const;
const snapshot = { schemaVersion: 1, lineage: "fixture", revision: 0, entries: {}, pending: [] };

/** A repository that holds one snapshot and refuses to be written to. */
const holding = (value: unknown) => ({
  load: () => Effect.succeed(value as LedgerSnapshot),
  save: () => Effect.die("unexpected save"),
  putPreImage: () => Effect.die("unexpected putPreImage"),
  getPreImage: () => Effect.die("unexpected getPreImage")
});

describe("loadLedger", () => {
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
  ])("rejects an external repository's %s as InvalidLedger", (_, value) =>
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
      const entry: LedgerEntrySnapshot = {
        locator: hook,
        owners: ["demo-app"],
        activeOwner: "demo-app",
        agents: ["claude-code"],
        bundleVersion: "1",
        toolVersion: "0.28.0",
        contentHash: `sha256:${"a".repeat(64)}`,
        preImage: { existed: false },
        appliedAt: "2026-11-01T00:00:00.000Z",
        entryRevision: 1
      };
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

  it.effect("refuses an external repository's ledger whose records fall together under one locator", () => {
    const hook = { kind: "file", path: String.raw`C:\me\.claude\hooks\demo` } as const;
    const entry: LedgerEntrySnapshot = {
      locator: hook,
      owners: ["demo-app"],
      activeOwner: "demo-app",
      agents: ["claude-code"],
      bundleVersion: "1",
      toolVersion: "0.28.0",
      contentHash: `sha256:${"a".repeat(64)}`,
      preImage: { existed: false },
      appliedAt: "2026-11-01T00:00:00.000Z",
      entryRevision: 1
    };
    const forward = { ...hook, path: "C:/me/.claude/hooks/demo" };
    const stored: LedgerSnapshot = {
      schemaVersion: 2,
      lineage: "fixture",
      revision: 1,
      entries: { [locatorKey(hook)]: entry, [locatorKey(forward)]: { ...entry, locator: forward } },
      pending: []
    };
    return Effect.gen(function* () {
      expect(yield* Effect.exit(loadLedger(scope))).toEqual(
        Exit.fail({
          _tag: "InvalidLedger",
          reason: expect.stringContaining("delete the other from the ledger file"),
          key: locatorKey(forward)
        })
      );
    }).pipe(Effect.provideService(LedgerRepository, holding(stored)));
  });
});
