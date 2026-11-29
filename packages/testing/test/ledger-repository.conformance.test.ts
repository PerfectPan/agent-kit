import { LEDGER_SCHEMA_VERSION, locatorKey, type LedgerSnapshot } from "@rivus/agent-kit-harness/spi";
import { FileLedgerRepositoryLive, LedgerRepository, type LedgerScope } from "@rivus/agent-kit-harness/public";
import type { Platform } from "@rivus/agent-kit-platform/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "vite-plus/test";

import { aggregateRepositoryConformance, type AggregateRepositoryFixtures } from "../src/effect.js";
import { createMemoryPlatform } from "../src/memory-platform.js";

const SCOPE: LedgerScope = { key: "user", scope: "user" };
const LEDGER_PATH = "/state/agent-kit/harness/user/ledger.json";
/** One past the latest version the kit writes, as a newer kit's version would be. */
const UNKNOWN_SCHEMA_VERSION = 4;
/** The version `saveLedger` stores a ledger with a path from a drive root in; a binary of 0.28.0 reads up to 2. */
const DRIVE_ROOT_SCHEMA_VERSION = 3;

const empty = (revision: number): LedgerSnapshot => ({
  schemaVersion: LEDGER_SCHEMA_VERSION,
  lineage: "conformance",
  revision,
  entries: {},
  pending: []
});

/** A ledger with one file spelled from a drive root, as the kit hands it to a repository: in the drive-root version,
 * which the repository has to store as given and hand back. */
const driveRoot = (revision: number): LedgerSnapshot => {
  const locator = { kind: "file", path: "C:/me/.claude/hooks/demo" } as const;
  return {
    schemaVersion: DRIVE_ROOT_SCHEMA_VERSION,
    lineage: "conformance",
    revision,
    entries: {
      [locatorKey(locator)]: {
        locator,
        owners: ["demo-app"],
        activeOwner: "demo-app",
        agents: ["claude-code"],
        bundleVersion: "1",
        toolVersion: "0.29.0",
        contentHash: `sha256:${"a".repeat(64)}`,
        preImage: { existed: false },
        appliedAt: "2026-11-01T00:00:00.000Z",
        entryRevision: 0
      }
    },
    pending: []
  };
};

const fixtures = (
  sample: (revision: number) => LedgerSnapshot
): AggregateRepositoryFixtures<LedgerScope, LedgerSnapshot> => ({
  id: SCOPE,
  sample,
  persistent: true,
  refusesUnknownSchemaVersion: true,
  open: (steps) => {
    // A fresh in-memory file system per case; every step provides its own Layer over the same platform, so it opens
    // the same storage again, as the next process would.
    const platform = createMemoryPlatform({ env: { XDG_STATE_HOME: "/state" }, home: "/u/me" });
    // The repository reads only `env`, `home` and `fs`, which the memory platform implements; `spawn` and `sqlite`
    // stay unreachable for it, as in the other tests that hand a partial platform to code typed as `Platform`.
    const service = platform as unknown as Platform;
    return Effect.forEach(steps, (step, index) =>
      Effect.flatMap(LedgerRepository, (repository) =>
        step({
          repository,
          ...(index === 0
            ? {
                // Bypassing the repository, replaces the ledger file with one of a schema version a newer kit
                // would have written.
                writeUnknownSchemaVersion: () =>
                  Effect.tryPromise(() =>
                    platform.fs.writeAtomic(
                      LEDGER_PATH,
                      `${JSON.stringify({ schemaVersion: UNKNOWN_SCHEMA_VERSION, lineage: "newer", entries: {} })}\n`
                    )
                  )
              }
            : {})
        })
      ).pipe(Effect.provide(FileLedgerRepositoryLive.pipe(Layer.provide(Layer.succeed(PlatformService, service)))))
    );
  }
});

describe("file ledger repository conformance", () => {
  for (const [ledger, sample] of [
    ["an empty ledger", empty],
    ["a ledger with a path from a drive root", driveRoot]
  ] as const) {
    for (const conformance of aggregateRepositoryConformance(fixtures(sample))) {
      it(`${conformance.name} (${ledger})`, async () => {
        await expect(Effect.runPromise(conformance.run)).resolves.toBeUndefined();
      });
    }
  }
});
