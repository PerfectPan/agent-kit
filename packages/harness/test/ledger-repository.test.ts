import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { LedgerRepository } from "../src/application/ports.js";
import { loadLedger, saveLedger } from "../src/application/services/ledger-session.js";
import { locatorKey } from "../src/domain/install-plan/value-objects/artifact-locator.js";
import {
  Ledger,
  LEDGER_SCHEMA_VERSION,
  LEDGER_SCHEMA_VERSION_DRIVE_ROOT
} from "../src/domain/ledger/aggregates/ledger.js";
import { type ContentHash } from "../src/domain/ledger/value-objects/content-hash.js";
import { removeTestHomes, testHome } from "./support/home.js";

afterEach(removeTestHomes);

const scope = { key: "user", scope: "user" } as const;
const LEDGER = ".local/state/agent-kit/harness/user/ledger.json";

describe("FileLedgerRepositoryLive", () => {
  it.effect(
    "keeps ledgers under XDG_STATE_HOME, reads back what it wrote, and refuses a write over another revision",
    () => {
      const home = testHome({ XDG_STATE_HOME: "" });
      const state = home.path("state");
      const platform = { ...home.platform, env: { ...home.env, XDG_STATE_HOME: state } };
      return Effect.gen(function* () {
        const repository = yield* LedgerRepository;
        expect(yield* repository.load(scope)).toBeUndefined();
        const ledger = Ledger.create("lineage-1");
        if (!ledger.ok) {
          throw new Error("create failed");
        }
        yield* repository.save(scope, ledger.value.toSnapshot(), undefined);
        // A ledger without a path from a drive root is written in the base version, which a 0.28.0 binary reads.
        expect(JSON.parse(readFileSync(`${state}/agent-kit/harness/user/ledger.json`, "utf8"))).toMatchObject({
          schemaVersion: LEDGER_SCHEMA_VERSION,
          lineage: "lineage-1",
          revision: 0
        });
        expect(yield* repository.load(scope)).toEqual(ledger.value.toSnapshot());
        expect(yield* Effect.flip(repository.save(scope, ledger.value.toSnapshot(), 3))).toEqual({
          _tag: "RevisionConflict",
          scope: "user",
          expectedRevision: 3,
          storedRevision: 0
        });
        expect(yield* Effect.flip(repository.save(scope, ledger.value.toSnapshot(), undefined))).toMatchObject({
          _tag: "RevisionConflict",
          storedRevision: 0
        });
        const blob = yield* repository.putPreImage(scope, { "SKILL.md": "before" });
        expect(yield* repository.getPreImage(scope, blob)).toEqual({ "SKILL.md": "before" });
      }).pipe(Effect.provide(home.layer(platform)));
    }
  );

  it.effect.each(["null", '"3"'])("refuses to write over a stored revision that is not a number (%s)", (revision) => {
    const home = testHome();
    const stored = `${JSON.stringify({ schemaVersion: LEDGER_SCHEMA_VERSION, revision: JSON.parse(revision) })}\n`;
    home.write(LEDGER, stored);
    return Effect.gen(function* () {
      const ledger = Ledger.create("lineage-1");
      if (!ledger.ok) {
        throw new Error("create failed");
      }
      const failure = yield* Effect.flip((yield* LedgerRepository).save(scope, ledger.value.toSnapshot(), undefined));
      expect(failure).toMatchObject({
        _tag: "RevisionConflict",
        expectedRevision: undefined,
        storedRevision: undefined
      });
      expect(home.read(LEDGER)).toBe(stored);
    }).pipe(Effect.provide(home.layer()));
  });

  it.effect("refuses a ledger of an unknown schema version and never writes over it", () => {
    const home = testHome();
    const stored = `${JSON.stringify({ schemaVersion: LEDGER_SCHEMA_VERSION_DRIVE_ROOT + 1, lineage: "newer", entries: "?" })}\n`;
    home.write(LEDGER, stored);
    return Effect.gen(function* () {
      const repository = yield* LedgerRepository;
      expect(yield* Effect.flip(repository.load(scope))).toMatchObject({
        _tag: "LedgerVersionUnsupported",
        schemaVersion: LEDGER_SCHEMA_VERSION_DRIVE_ROOT + 1
      });
      const ledger = Ledger.create("mine");
      expect(
        yield* Effect.flip(
          repository.save(scope, ledger.ok ? ledger.value.toSnapshot() : (undefined as never), undefined)
        )
      ).toMatchObject({
        _tag: "LedgerVersionUnsupported"
      });
      expect(home.read(LEDGER)).toBe(stored);
    }).pipe(Effect.provide(home.layer()));
  });

  it.effect("refuses a ledger whose shape is wrong without clearing it", () => {
    const home = testHome();
    const stored = `${JSON.stringify({ schemaVersion: LEDGER_SCHEMA_VERSION, lineage: "x", revision: 1, entries: [], pending: [] })}\n`;
    home.write(LEDGER, stored);
    return Effect.gen(function* () {
      expect(yield* Effect.flip((yield* LedgerRepository).load(scope))).toMatchObject({ _tag: "InvalidLedger" });
      expect(home.read(LEDGER)).toBe(stored);
    }).pipe(Effect.provide(home.layer()));
  });

  it.effect("reads a ledger 0.28.0 wrote on Windows, and writes it back with forward separators in version 3", () => {
    const home = testHome();
    const hook = {
      kind: "json-entry",
      path: String.raw`C:\me\.claude/settings.json`,
      pointer: "/hooks/Stop",
      member: "/opt/demo/bin/demo-hook --agent claude-code",
      memberIn: "hook-group"
    } as const;
    const entry = {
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
    // As 0.28.0 wrote it on Windows: the directories realpath resolved with backslashes, the file appended with `/`.
    const stored = {
      schemaVersion: LEDGER_SCHEMA_VERSION,
      lineage: "lineage-1",
      revision: 1,
      entries: { [locatorKey(hook)]: entry },
      pending: []
    };
    home.write(LEDGER, `${JSON.stringify(stored)}\n`);
    const forward = { ...hook, path: "C:/me/.claude/settings.json" };
    const acknowledged: ContentHash = `sha256:${"b".repeat(64)}`;
    return Effect.gen(function* () {
      const repository = yield* LedgerRepository;
      // The repository reads the file as it is; the spelling is read in `loadLedger`, for every repository alike.
      expect(yield* repository.load(scope)).toStrictEqual(stored);
      const loaded = yield* loadLedger(scope);
      expect(loaded.stored).toBe(true);
      // A change finds the entry by the locator the kit resolves, and the save leaves one record, in that spelling
      // and in the version a 0.28.0 binary refuses rather than reads with its own spelling of the paths.
      const verified = loaded.ledger.acknowledge([{ locator: forward, contentHash: acknowledged }], {
        at: "2026-11-02T00:00:00.000Z"
      });
      if (!verified.ok) {
        throw new Error("pending operations");
      }
      yield* saveLedger(scope, loaded, verified.value);
      const written = JSON.parse(home.read(LEDGER) ?? "{}");
      expect(written).toMatchObject({
        schemaVersion: LEDGER_SCHEMA_VERSION_DRIVE_ROOT,
        revision: 2,
        entries: { [locatorKey(forward)]: { locator: forward, contentHash: acknowledged } }
      });
      expect(Object.keys(written.entries)).toEqual([locatorKey(forward)]);
      // The file reads back in the version it was written in, and the kit gets the same ledger.
      expect(yield* repository.load(scope)).toEqual({
        ...verified.value.state.toSnapshot(),
        schemaVersion: LEDGER_SCHEMA_VERSION_DRIVE_ROOT
      });
      expect((yield* loadLedger(scope)).ledger.toSnapshot()).toEqual(verified.value.state.toSnapshot());
    }).pipe(Effect.provide(home.layer()));
  });
});
