import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { isPlainObject } from "es-toolkit";

import { type InvalidLedger } from "../../domain/ledger/errors/invalid-ledger.js";
import {
  checkLedgerVersion,
  Ledger,
  type LedgerRecovery,
  type LedgerTransition,
  storedLedgerVersion
} from "../../domain/ledger/aggregates/ledger.js";
import { type LedgerBusy } from "../../domain/ledger/errors/ledger-busy.js";
import { type LedgerVersionUnsupported } from "../../domain/ledger/errors/ledger-version-unsupported.js";
import { type PendingProbe } from "../../domain/ledger/entities/pending-operation.js";
import { type MemberKeysLookup, readStoredLedger } from "../../domain/ledger/services/stored-ledger.js";
import { fromResult } from "./from-result.js";
import { observe, type RegistrationLookup } from "./observe.js";
import {
  ArtifactFiles,
  type ArtifactFailure,
  LedgerLock,
  type LedgerLockFailure,
  type LedgerLockUnavailable,
  LedgerRepository,
  type LedgerRepositoryFailure,
  type LedgerScope,
  type RevisionConflict
} from "../ports.js";

/** How long a use case that changes the ledger waits for another holder of its LedgerLock, by default. */
export const DEFAULT_LOCK_WAIT_MS = 10_000;

export type LedgerReadError = LedgerRepositoryFailure | LedgerVersionUnsupported | InvalidLedger;
export type LedgerLockError = LedgerBusy | LedgerLockUnavailable | LedgerLockFailure;

/** A ledger as loaded: `stored` is false for a scope without one, which a first save creates. */
export interface LoadedLedger {
  readonly ledger: Ledger;
  readonly stored: boolean;
}

/** The ISO time of the platform's clock, recorded in the ledger. */
export const nowIso: Effect.Effect<string, never, PlatformService> = Effect.gen(function* () {
  return new Date((yield* PlatformService).clock.now()).toISOString();
});

/**
 * The scope's ledger, or a new empty one when the scope has none stored: with `lineage` (the lineage a plan was built
 * on, which a first apply keeps) or a fresh one. With `memberKeys`, an element locator stored without its keys gets
 * them from the lookup (see `readStoredLedger`).
 */
export function loadLedger(
  scope: LedgerScope,
  lineage?: string,
  memberKeys?: MemberKeysLookup
): Effect.Effect<LoadedLedger, LedgerReadError, LedgerRepository> {
  return Effect.gen(function* () {
    const snapshot = yield* (yield* LedgerRepository).load(scope);
    if (snapshot === undefined) {
      return { ledger: yield* fromResult(Ledger.create(lineage ?? crypto.randomUUID())), stored: false };
    }
    // An external repository implementation can return invalid containers despite the port's declared type.
    const invalid: InvalidLedger = { _tag: "InvalidLedger", reason: "entries or pending are missing" };
    if (!isPlainObject(snapshot)) {
      return yield* Effect.fail(invalid);
    }
    // By its version before anything else reads it: a ledger a newer kit wrote may hold records of a shape this one
    // does not know, and reading them would end as a defect rather than as the refusal `doctor` reports.
    const version = checkLedgerVersion(snapshot);
    if (!version.ok) {
      return yield* Effect.fail(version.error);
    }
    if (!isPlainObject(snapshot.entries) || !Array.isArray(snapshot.pending)) {
      return yield* Effect.fail(invalid);
    }
    // Whatever repository held it, the ledger is read in the spelling the kit compares paths by, so that every
    // repository yields the one the file repository would; a record that cannot be settled is refused here.
    const read = readStoredLedger(snapshot, memberKeys);
    if (!read.ok) {
      return yield* Effect.fail(read.error);
    }
    return { ledger: yield* fromResult(Ledger.restore(read.value)), stored: true };
  });
}

/**
 * Writes one transition's state over the ledger it came from, uninterruptibly. The repository refuses when another
 * writer moved the ledger, which cannot happen while the caller holds the LedgerLock.
 */
export function saveLedger(
  scope: LedgerScope,
  from: LoadedLedger,
  transition: Pick<LedgerTransition, "state">
): Effect.Effect<
  LoadedLedger,
  LedgerRepositoryFailure | LedgerVersionUnsupported | RevisionConflict,
  LedgerRepository
> {
  return Effect.gen(function* () {
    if (transition.state === from.ledger && from.stored) {
      return from;
    }
    const repository = yield* LedgerRepository;
    // The version to store is decided here, as the migration is decided in `loadLedger`, for every repository alike:
    // a repository stores the snapshot as it is given, and none has to know the rule. In memory the ledger is always
    // `LEDGER_SCHEMA_VERSION`; one with a path from a drive root is stored in a version an earlier binary refuses.
    const snapshot = transition.state.toSnapshot();
    // Uninterruptible, so that an interrupted caller releases the LedgerLock only after the write has landed: a late
    // rename after another process took the lock would roll the ledger back.
    yield* Effect.uninterruptible(
      repository.save(
        scope,
        { ...snapshot, schemaVersion: storedLedgerVersion(snapshot) },
        from.stored ? from.ledger.revision : undefined
      )
    );
    return { ledger: transition.state, stored: true };
  });
}

/**
 * Resolves the operations an interrupted modification left pending from probes of their targets, never by
 * replaying them, and saves the result. Must run under the LedgerLock.
 */
function recoverPending(
  scope: LedgerScope,
  loaded: LoadedLedger,
  registrations?: RegistrationLookup
): Effect.Effect<
  { readonly loaded: LoadedLedger; readonly recovery?: LedgerRecovery },
  ArtifactFailure | LedgerRepositoryFailure | LedgerVersionUnsupported | RevisionConflict,
  ArtifactFiles | LedgerRepository | PlatformService
> {
  return Effect.gen(function* () {
    if (loaded.ledger.pending.length === 0) {
      return { loaded };
    }
    const probes: PendingProbe[] = [];
    for (const op of loaded.ledger.pending) {
      const hash = (yield* observe(op.locator, registrations))?.hash;
      probes.push(hash === undefined ? { locator: op.locator } : { locator: op.locator, hash });
    }
    const recovery = loaded.ledger.recover(probes, { at: yield* nowIso });
    return { loaded: yield* saveLedger(scope, loaded, recovery), recovery };
  });
}

export interface LockLedgerOptions {
  readonly waitMs: number;
  /** The lineage a new ledger gets when the scope has none stored: the one the plan to apply was built on. */
  readonly lineage?: string;
  /** How to read command-line registrations when probing pending operations. */
  readonly registrations?: RegistrationLookup;
  /** The `memberKeys` to restore on element locators stored without them. */
  readonly memberKeys?: MemberKeysLookup;
}

/**
 * Takes the scope's LedgerLock in the caller's Scope, then loads the ledger and recovers what an earlier holder left
 * pending. Everything that changes the ledger runs after this, until the Scope closes.
 */
export function lockLedger(
  scope: LedgerScope,
  options: LockLedgerOptions
): Effect.Effect<
  { readonly loaded: LoadedLedger; readonly recovery?: LedgerRecovery },
  LedgerLockError | LedgerReadError | ArtifactFailure | RevisionConflict,
  LedgerLock | LedgerRepository | ArtifactFiles | PlatformService | Scope.Scope
> {
  return Effect.gen(function* () {
    yield* (yield* LedgerLock).acquire(scope, { waitMs: options.waitMs });
    return yield* recoverPending(
      scope,
      yield* loadLedger(scope, options.lineage, options.memberKeys),
      options.registrations
    );
  });
}
