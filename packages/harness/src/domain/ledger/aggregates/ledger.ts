import { deepFreeze } from "../../../lib/deep-freeze.js";
import { fromDriveRoot } from "../../../lib/windows-path.js";
import {
  AgentKitError,
  definedFields,
  type CodingAgentId,
  err,
  ok,
  type Result
} from "@rivus/agent-kit-catalog/public";

import type { OwnerSnapshot } from "../../bundle/value-objects/owner.js";
import type { InstallPlan } from "../../install-plan/aggregates/install-plan.js";
import { ledgerMovedError, planClosedError, type PlanStale } from "../../install-plan/errors/plan-stale.js";
import { PlanBasis } from "../../install-plan/value-objects/plan-basis.js";
import {
  type ArtifactLocatorSnapshot,
  type LocatorKey,
  locatorKey,
  ArtifactLocator
} from "../../install-plan/value-objects/artifact-locator.js";
import type { InvalidLedger } from "../errors/invalid-ledger.js";
import type { LedgerVersionUnsupported } from "../errors/ledger-version-unsupported.js";
import type { PendingOperations } from "../errors/pending-operations.js";
import type { ArtifactInstalled } from "../events/artifact-installed.js";
import type { ArtifactRemoved } from "../events/artifact-removed.js";
import { type ContentHash } from "../value-objects/content-hash.js";
import { LedgerEntry, type LedgerEntrySnapshot } from "../entities/ledger-entry.js";
import {
  PendingOperation,
  type PendingOperationSnapshot,
  type PendingProbe,
  type PendingResolution,
  type StepOutcome
} from "../entities/pending-operation.js";
import { KeptArtifact, type KeptArtifactSnapshot } from "../entities/kept-artifact.js";
import type { PreImage } from "../value-objects/pre-image.js";
import { type DirClaimSnapshot, dirClaimProblem } from "../value-objects/dir-claim.js";

export const LEDGER_SCHEMA_VERSION = 2;

/**
 * The version of a ledger that holds a path from a drive root. A binary that reads versions up to 2 compares such a
 * path as it is written, so a ledger in the spelling the kit resolves today, forward separators, would have it act
 * on paths it never resolves; it refuses a version it does not know (`LedgerVersionUnsupported`). A ledger with such
 * a path is therefore stored in this version and every other in `LEDGER_SCHEMA_VERSION`, so a POSIX ledger stays what
 * it was. In memory every ledger is `LEDGER_SCHEMA_VERSION`.
 */
const LEDGER_SCHEMA_VERSION_DRIVE_ROOT = 3;

/**
 * The versions this binary reads: a schema-1 ledger migrates on load, the others are read as they are, and an older
 * binary refuses a version after its own as it is.
 */
const LEDGER_SCHEMA_VERSIONS_READ: readonly [1, 2, 3] = [1, LEDGER_SCHEMA_VERSION, LEDGER_SCHEMA_VERSION_DRIVE_ROOT];

export interface LedgerSnapshot {
  readonly schemaVersion: number;
  /** Generated when the ledger is created and never changed, so a ledger recreated elsewhere is told apart. */
  readonly lineage: string;
  /** Increases by one with every change, so a repository can refuse a write based on an older revision. */
  readonly revision: number;
  readonly entries: Readonly<Record<LocatorKey, LedgerEntrySnapshot>>;
  /** Written before any target is touched and cleared once each step's outcome is known. */
  readonly pending: readonly PendingOperationSnapshot[];
  /** Artifacts kept on removal as the user's, by locator key; absent in a ledger that has none. */
  readonly kept?: Readonly<Record<LocatorKey, KeptArtifactSnapshot>>;
  /**
   * The directories installs of this ledger positively created, by path; absent in a ledger that claims none. A
   * schema-1 ledger migrates without claims: its directories' provenance is unknown and stays so.
   */
  readonly directories?: Readonly<Record<string, DirClaimSnapshot>>;
}

export type LedgerEvent = ArtifactInstalled | ArtifactRemoved;

export type LedgerTransition = { readonly state: Ledger; readonly events: readonly LedgerEvent[] };

export type LedgerRecovery = LedgerTransition & {
  readonly resolutions: readonly {
    readonly locator: ArtifactLocatorSnapshot;
    readonly resolution: PendingResolution;
  }[];
};

export interface BeginContext {
  /** ISO time, recorded as each operation's start. */
  readonly at: string;
  /** The kit version doing the writes. */
  readonly toolVersion: string;
  /** For each step with `capturePreImage`, the copy the repository kept of what is at its target. */
  readonly preImages?: Readonly<Record<LocatorKey, PreImage>>;
  /** Configuration files known to have been created by harness, including ones this plan is about to create. */
  readonly createdConfigFiles?: readonly string[];
  /** Paths whose existing entries lose proof; new pending entries can independently prove a freshly created file. */
  readonly revokedConfigFiles?: readonly string[];
}

/** A `schemaVersion` of the ledger this binary knows. */
export type LedgerSchemaVersion = (typeof LEDGER_SCHEMA_VERSIONS_READ)[number];

/**
 * Judges the `schemaVersion` of a stored ledger, so that a ledger is judged by its version before anything reads the
 * rest of it: a ledger of an unknown version is refused as it is, never read as the current version and never
 * replaced. The stored record arrives with its envelope read (the reading layer reads that one field); this judges
 * the version against the versions this binary reads.
 */
export function checkLedgerVersion(stored: {
  readonly schemaVersion: unknown;
}): Result<LedgerSchemaVersion, LedgerVersionUnsupported> {
  const { schemaVersion } = stored;
  const version = schemaVersion as LedgerSchemaVersion;
  return LEDGER_SCHEMA_VERSIONS_READ.includes(version)
    ? ok(version)
    : err({ _tag: "LedgerVersionUnsupported", schemaVersion, supported: [...LEDGER_SCHEMA_VERSIONS_READ] });
}

/**
 * The version a ledger is stored in: `LEDGER_SCHEMA_VERSION_DRIVE_ROOT` when it holds a path from a drive root, be it
 * an entry's, a pending operation's, a kept record's or a directory claim's, and `LEDGER_SCHEMA_VERSION` for every
 * other. In memory a ledger is always `LEDGER_SCHEMA_VERSION`; `saveLedger` stamps this on the snapshot it hands the
 * repository, so that every repository stores the version, none having to know the rule.
 */
export function storedLedgerVersion(snapshot: LedgerSnapshot): LedgerSchemaVersion {
  const paths = [
    ...Object.values(snapshot.entries).map((entry) => entry.locator.path),
    ...snapshot.pending.map((op) => op.locator.path),
    ...Object.values(snapshot.kept ?? {}).map((record) => record.locator.path),
    ...Object.values(snapshot.directories ?? {}).map((claim) => claim.path)
  ];
  return paths.some(fromDriveRoot) ? LEDGER_SCHEMA_VERSION_DRIVE_ROOT : LEDGER_SCHEMA_VERSION;
}

const samePreImage = (a: PreImage, b: PreImage): boolean =>
  a.existed ? b.existed && a.hash === b.hash && a.blobRef === b.blobRef : !b.existed;

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** Equal except for when and at which revision it was recorded. */
function sameRecord(a: LedgerEntrySnapshot, b: LedgerEntrySnapshot): boolean {
  return (
    a.locator.kind === b.locator.kind &&
    locatorKey(a.locator) === locatorKey(b.locator) &&
    sameList(a.owners, b.owners) &&
    a.activeOwner === b.activeOwner &&
    sameList(a.agents, b.agents) &&
    a.bundleVersion === b.bundleVersion &&
    a.contentHash === b.contentHash &&
    a.createdConfigFile === b.createdConfigFile &&
    samePreImage(a.preImage, b.preImage)
  );
}

const isRevision = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

/**
 * The local record of what harness installed in one scope. Every change returns a new Ledger one revision ahead; a
 * store writes it under the LedgerLock, compares revisions, and never writes over a ledger whose version it does not
 * know. A Ledger deep-freezes the data it is given, and `toSnapshot` returns that frozen data.
 */
export class Ledger {
  /** A new, empty ledger; only for a scope that has none stored. */
  static create(lineage: string): Result<Ledger, InvalidLedger> {
    return lineage === ""
      ? err({ _tag: "InvalidLedger", reason: "lineage is empty" })
      : ok(
          new Ledger(
            { schemaVersion: LEDGER_SCHEMA_VERSION, lineage, revision: 0, entries: {}, pending: [] },
            {},
            [],
            {}
          )
        );
  }

  static restore(stored: LedgerSnapshot): Result<Ledger, LedgerVersionUnsupported | InvalidLedger> {
    const version = checkLedgerVersion(stored);
    if (!version.ok) {
      return version;
    }
    // A schema-1 ledger migrates as it is, with no directory claims: what it predates has unknown provenance, which
    // stays unknown, never inferred from today's emptiness. Lineage, revision, entries and pre-images carry over.
    // Every ledger is the current version in memory; the version it is stored in is decided when it is saved, by
    // `saveLedger`, from the paths it holds.
    const { directories: _unknown, ...rest } = stored;
    const snapshot: LedgerSnapshot = {
      ...(version.value === 1 ? rest : stored),
      schemaVersion: LEDGER_SCHEMA_VERSION
    };
    const invalid = (reason: string, key?: LocatorKey): Result<never, InvalidLedger> =>
      err(key === undefined ? { _tag: "InvalidLedger", reason } : { _tag: "InvalidLedger", reason, key });
    if (snapshot.lineage === "") {
      return invalid("lineage is empty");
    }
    if (!isRevision(snapshot.revision)) {
      return invalid("revision is not a non-negative integer");
    }
    const entries: Record<LocatorKey, LedgerEntry> = {};
    for (const [key, value] of Object.entries(snapshot.entries)) {
      const locatorIssue = ArtifactLocator.problem(value.locator);
      if (locatorIssue !== undefined) {
        return invalid(locatorIssue, key);
      }
      if (key !== locatorKey(value.locator)) {
        return invalid("entry is not keyed by its locator", key);
      }
      const entry = LedgerEntry.restore(value);
      if (!entry.ok) {
        return invalid(entry.error.reason, key);
      }
      if (entry.value.entryRevision > snapshot.revision) {
        return invalid("entry revision is not between 0 and the ledger revision", key);
      }
      entries[key] = entry.value;
    }
    const pending: PendingOperation[] = [];
    for (const value of snapshot.pending) {
      const op = PendingOperation.restore(value);
      if (!op.ok) {
        return invalid(op.error.reason, locatorKey(value.locator));
      }
      pending.push(op.value);
    }
    const kept: Record<LocatorKey, KeptArtifact> = {};
    for (const [key, value] of Object.entries(snapshot.kept ?? {})) {
      const artifact = KeptArtifact.restore(value);
      if (!artifact.ok) {
        return invalid(artifact.error.reason, key);
      }
      if (key !== locatorKey(value.locator)) {
        return invalid("a kept Artifact has an invalid locator or no owner", key);
      }
      kept[key] = artifact.value;
    }
    if (new Set(pending.map((op) => locatorKey(op.locator))).size !== pending.length) {
      return invalid("two pending operations on one locator");
    }
    for (const [path, claim] of Object.entries(snapshot.directories ?? {})) {
      const problem = dirClaimProblem(claim);
      if (problem !== undefined) {
        return invalid(problem.reason);
      }
      if (claim.path !== path) {
        return invalid("a directory claim is not keyed by its path");
      }
      if (claim.entryRevision > snapshot.revision) {
        return invalid("directory claim revision is not between 0 and the ledger revision");
      }
    }
    return ok(new Ledger(snapshot, entries, pending, kept));
  }

  /** The union of two agent lists, sorted so that equal sets compare equal. */
  static unionAgents(a: readonly CodingAgentId[], b: readonly CodingAgentId[]): readonly CodingAgentId[] {
    return [...new Set([...a, ...b])].toSorted();
  }

  /** Every agent these entries name, without repeats and sorted. */
  private static agentsOfEntries(entries: readonly LedgerEntry[]): readonly CodingAgentId[] {
    return [...new Set(entries.flatMap((entry) => entry.agents))].toSorted();
  }

  private readonly snapshot: LedgerSnapshot;
  private readonly entriesByKey: Readonly<Record<LocatorKey, LedgerEntry>>;
  private readonly pendingOperations: readonly PendingOperation[];
  private readonly keptByKey: Readonly<Record<LocatorKey, KeptArtifact>>;

  private constructor(
    snapshot: LedgerSnapshot,
    entries: Readonly<Record<LocatorKey, LedgerEntry>>,
    pending: readonly PendingOperation[],
    kept: Readonly<Record<LocatorKey, KeptArtifact>>
  ) {
    this.snapshot = deepFreeze(snapshot);
    this.entriesByKey = deepFreeze(entries);
    this.pendingOperations = deepFreeze(pending);
    this.keptByKey = deepFreeze(kept);
    Object.freeze(this);
  }

  get lineage(): string {
    return this.snapshot.lineage;
  }

  get revision(): number {
    return this.snapshot.revision;
  }

  get pending(): readonly PendingOperation[] {
    return this.pendingOperations;
  }

  entry(locator: ArtifactLocatorSnapshot): LedgerEntry | undefined {
    const key = locatorKey(locator);
    return Object.hasOwn(this.entriesByKey, key) ? this.entriesByKey[key] : undefined;
  }

  entries(): readonly LedgerEntry[] {
    return Object.values(this.entriesByKey);
  }

  /** The entries whose owners include `owner`, in ledger order. */
  entriesOf(owner: OwnerSnapshot): readonly LedgerEntry[] {
    return this.entries().filter((entry) => entry.heldBy(owner));
  }

  /** Every agent the owner's entries name, without repeats and sorted; the default agents a change covers. */
  agentsOf(owner: OwnerSnapshot): readonly CodingAgentId[] {
    return Ledger.agentsOfEntries(this.entriesOf(owner));
  }

  /** Artifacts kept on removal, keyed by locator. Empty when the snapshot omits `kept`. */
  keptRecords(): Readonly<Record<LocatorKey, KeptArtifact>> {
    return this.keptByKey;
  }

  /** The record of an Artifact an owner let go of because the user changed it, if this locator has one. */
  kept(locator: ArtifactLocatorSnapshot, owner?: OwnerSnapshot): KeptArtifact | undefined {
    const key = locatorKey(locator);
    const kept = this.keptByKey;
    if (Object.hasOwn(kept, key) && (owner === undefined || kept[key]?.owner === owner)) {
      return kept[key];
    }
    // A command is its hook's locator member, so editing it changes the key. Preserve the whole event's protection.
    return locator.memberIn === "hook-group"
      ? Object.values(kept).find(
          (record) =>
            (owner === undefined || record.owner === owner) &&
            record.locator.memberIn === "hook-group" &&
            record.locator.path === locator.path &&
            record.locator.pointer === locator.pointer
        )
      : undefined;
  }

  /**
   * Records every step of a plan as pending, before any target is touched. A plan that is no longer ready, or that
   * was built on another lineage or revision, is stale; a ledger with unfinished operations must `recover` first.
   */
  begin(plan: InstallPlan, context: BeginContext): Result<LedgerTransition, PlanStale | PendingOperations> {
    const { basedOn, planId, status } = plan;
    const closed = planClosedError({ planId, status, basedOn });
    if (closed !== undefined) {
      return err(closed);
    }
    if (PlanBasis.restore(basedOn).moved(this)) {
      return err(ledgerMovedError(planId, basedOn, this));
    }
    if (this.pending.length > 0) {
      return err({ _tag: "PendingOperations", operations: this.snapshot.pending });
    }
    const pending = plan.steps.map((value): PendingOperationSnapshot => {
      const step = value.toSnapshot();
      const key = value.key();
      if (step.action === "conflict") {
        throw new AgentKitError("unresolved-conflict", `Plan step ${key} is an unresolved conflict`);
      }
      const preImage = step.capturePreImage
        ? context.preImages?.[key]
        : step.removal === "restore-pre-image"
          ? this.entry(step.locator)?.preImage
          : undefined;
      if (
        step.capturePreImage &&
        !(preImage?.existed === true && "hash" in step.precondition && preImage.hash === step.precondition.hash)
      ) {
        throw new AgentKitError("pre-image-missing", `No pre-image matching the precondition was captured for ${key}`);
      }
      return definedFields({
        planId,
        owner: plan.bundle.owner,
        bundleVersion: plan.bundle.version,
        toolVersion: context.toolVersion,
        locator: step.locator,
        action: step.action,
        agents: step.agents,
        precondition: step.precondition,
        resultHash: step.desired?.hash,
        removal: step.removal,
        preImage,
        createdConfigFile:
          (step.locator.kind === "json-entry" || step.locator.kind === "toml-entry") &&
          context.createdConfigFiles?.includes(step.locator.path) === true
            ? true
            : undefined,
        legacy: step.legacy,
        startedAt: context.at
      } satisfies PendingOperationSnapshot);
    });
    const entries = Object.fromEntries(
      Object.entries(this.snapshot.entries).map(([key, entry]) => {
        if (entry.createdConfigFile !== true || context.revokedConfigFiles?.includes(entry.locator.path) !== true) {
          return [key, entry];
        }
        // Clear proof before pending is saved, including entries outside this plan, so completion and recovery
        // cannot inherit it from an old owner. The pending plan still checks its original ownership revision.
        const { createdConfigFile: _revoked, ...unproven } = entry;
        return [key, { ...unproven, entryRevision: this.revision + 1 }];
      })
    );
    return ok({ state: this.next(entries, pending), events: [] });
  }

  /**
   * Records how each pending step finished: a `done` step's record is written and its operation cleared; a `skipped`
   * step keeps its old record; a `failed` step, or one without an outcome, stays pending for `recover` to probe.
   */
  complete(outcomes: readonly StepOutcome[], context: { readonly at: string }): LedgerTransition {
    const byKey = new Map(outcomes.map((outcome) => [locatorKey(outcome.locator), outcome.status]));
    const resolved = this.pending.map((op) => {
      const status = byKey.get(locatorKey(op.locator));
      byKey.delete(locatorKey(op.locator));
      const resolution: PendingResolution | undefined =
        status === "done" ? "completed" : status === "skipped" ? "not-started" : undefined;
      return { op: op.toSnapshot(), resolution };
    });
    const [stray] = byKey.keys();
    if (stray !== undefined) {
      throw new AgentKitError("unknown-pending-operation", `No pending operation for outcome ${stray}`);
    }
    return this.settle(resolved, context.at);
  }

  /**
   * After an interrupted modification, resolves each pending operation from a probe of its target instead of
   * replaying it. An operation without a probe stays pending.
   */
  recover(probes: readonly PendingProbe[], context: { readonly at: string }): LedgerRecovery {
    const byKey = new Map(probes.map((probe) => [locatorKey(probe.locator), probe]));
    const resolved = this.pending.map((op) => {
      const probe = byKey.get(locatorKey(op.locator));
      // A matching entry cannot prove who created its file between pending and recovery. Only already committed
      // provenance may survive; recordOperation retains it from the existing entry.
      const { createdConfigFile: _unconfirmed, ...recovered } = op.toSnapshot();
      return { op: recovered, resolution: probe === undefined ? undefined : op.resolve(probe.hash) };
    });
    return {
      ...this.settle(resolved, context.at, true),
      resolutions: resolved.flatMap(({ op, resolution }) =>
        resolution === undefined ? [] : [{ locator: op.locator, resolution }]
      )
    };
  }

  /**
   * The silent update of three-way verify: the disk already holds the desired content, so the ledger records its
   * hash. Unknown locators are a caller error.
   */
  acknowledge(
    updates: readonly { readonly locator: ArtifactLocatorSnapshot; readonly contentHash: ContentHash }[],
    context: { readonly at: string }
  ): Result<LedgerTransition, PendingOperations> {
    if (this.pending.length > 0) {
      return err({ _tag: "PendingOperations", operations: this.snapshot.pending });
    }
    const revision = this.revision + 1;
    const entries = { ...this.snapshot.entries };
    let changed = false;
    for (const { locator, contentHash } of updates) {
      const entry = this.entry(locator);
      if (entry === undefined) {
        throw new AgentKitError("unknown-ledger-entry", `No ledger entry for ${locatorKey(locator)}`);
      }
      if (entry.contentHash !== contentHash) {
        // Observing new content proves no file creation; only unchanged entries can keep that proof.
        const { createdConfigFile: _unconfirmed, ...unproven } = entry.toSnapshot();
        entries[locatorKey(locator)] = { ...unproven, contentHash, appliedAt: context.at, entryRevision: revision };
        changed = true;
      }
    }
    return ok({ state: changed ? this.next(entries, []) : this, events: [] });
  }

  /**
   * Records the directories an install positively created and releases the claims of the directories a removal
   * emptied, in one transition, so the claim of a directory whose removal is under way never outlives the save that
   * records it. A claim gains the owner when the directory is new to it and keeps the others; a release hands the
   * directory to the owners that remain and drops the claim of one whose last owner leaves. Releasing an unclaimed
   * path, and claiming an already claimed one, change only what they must. An install that died before this save
   * records nothing, so its uncertain creation stays unclaimed.
   */
  updateDirectories(owner: OwnerSnapshot, claim: readonly string[], release: readonly string[]): LedgerTransition {
    const dirs: Record<string, DirClaimSnapshot> = { ...this.snapshot.directories };
    const revision = this.revision + 1;
    for (const path of claim) {
      const existing = dirs[path];
      dirs[path] =
        existing === undefined
          ? { path, owners: [owner], entryRevision: revision }
          : existing.owners.includes(owner)
            ? existing
            : { ...existing, owners: [...existing.owners, owner].toSorted(), entryRevision: revision };
    }
    for (const path of release) {
      const existing = dirs[path];
      if (existing === undefined) {
        continue;
      }
      const owners = existing.owners.filter((other) => other !== owner);
      // The owner released its use: other owners keep the claim, and a directory the owner removed under a claim
      // that never named it — an empty one, so nobody's use ends with it — loses the stale claim.
      if (owners.length === 0 || !existing.owners.includes(owner)) {
        delete dirs[path];
      } else {
        dirs[path] = { ...existing, owners, entryRevision: revision };
      }
    }
    const unchanged =
      claim.every((path) => dirs[path] === (this.snapshot.directories ?? {})[path]) &&
      release.every((path) => dirs[path] === (this.snapshot.directories ?? {})[path]);
    if (unchanged) {
      return { state: this, events: [] };
    }
    return {
      state: this.next(this.snapshot.entries, this.snapshot.pending, this.snapshot.kept ?? {}, dirs),
      events: []
    };
  }

  toSnapshot(): LedgerSnapshot {
    return this.snapshot;
  }

  /** Clears resolved operations and writes the records of completed ones; without any resolution nothing changes. */
  private settle(
    resolved: readonly { readonly op: PendingOperationSnapshot; readonly resolution: PendingResolution | undefined }[],
    at: string,
    recovering = false
  ): LedgerTransition {
    if (resolved.every(({ resolution }) => resolution === undefined)) {
      return { state: this, events: [] };
    }
    const revision = this.revision + 1;
    const entries: Record<LocatorKey, LedgerEntrySnapshot> = { ...this.snapshot.entries };
    const kept: Record<LocatorKey, KeptArtifactSnapshot> = { ...this.snapshot.kept };
    const events: LedgerEvent[] = [];
    for (const { op, resolution } of resolved) {
      if (resolution !== "completed") {
        continue;
      }
      const key = locatorKey(op.locator);
      let previous = entries[key];
      if (
        recovering &&
        previous?.createdConfigFile === true &&
        op.resultHash !== undefined &&
        previous.contentHash !== op.resultHash
      ) {
        // A probe cannot transfer an old file's creation proof to different content left by an unknown writer.
        const { createdConfigFile: _unconfirmed, ...unproven } = previous;
        previous = unproven;
      }
      const recorded = this.recordOperation(previous, op, revision, at);
      if (recorded.entry === undefined) {
        delete entries[key];
      } else {
        entries[key] = recorded.entry;
        delete kept[key];
      }
      if (
        op.action === "remove" &&
        (op.removal === "keep" || (op.locator.memberIn === "hook-group" && "absent" in op.precondition))
      ) {
        kept[key] = { locator: op.locator, owner: op.owner, keptAt: at };
      }
      if (recorded.event !== undefined) {
        events.push(recorded.event);
      }
    }
    const pending = resolved.flatMap(({ op, resolution }) => (resolution === undefined ? [op] : []));
    return { state: this.next(entries, pending, kept), events };
  }

  /**
   * The next revision. It is checked like a restored snapshot, so that no transition records something a later
   * `restore` would refuse, which would leave the scope unusable; bad input from the caller is a defect.
   */
  private next(
    entries: Readonly<Record<LocatorKey, LedgerEntrySnapshot>>,
    pending: readonly PendingOperationSnapshot[],
    kept: Readonly<Record<LocatorKey, KeptArtifactSnapshot>> = this.snapshot.kept ?? {},
    directories: Readonly<Record<string, DirClaimSnapshot>> = this.snapshot.directories ?? {}
  ): Ledger {
    const { kept: _previous, directories: _previousDirs, ...rest } = this.snapshot;
    const snapshot: LedgerSnapshot = {
      ...rest,
      revision: this.revision + 1,
      entries,
      pending,
      ...(Object.keys(kept).length === 0 ? {} : { kept }),
      ...(Object.keys(directories).length === 0 ? {} : { directories })
    };
    const restored = Ledger.restore(snapshot);
    if (!restored.ok) {
      throw new AgentKitError(
        "invalid-ledger-state",
        `A ledger transition would record: ${restored.error._tag === "InvalidLedger" ? restored.error.reason : "unsupported version"}`,
        {
          cause: restored.error
        }
      );
    }
    return restored.value;
  }
  /**
   * The entry after a completed operation. The first pre-image stays for the entry's whole life, so uninstall restores
   * what was there before any owner. Owners share only the recorded content: an operation that keeps it adds its owner
   * to the others, one that records different content (such as a forced takeover) leaves its owner as the only one,
   * because the others' content is gone. An operation that changes nothing returns the entry as it was.
   */
  private recordOperation(
    entry: LedgerEntrySnapshot | undefined,
    op: PendingOperationSnapshot,
    revision: number,
    at: string
  ): { readonly entry: LedgerEntrySnapshot | undefined; readonly event?: LedgerEvent } {
    if (op.action === "remove") {
      const event: ArtifactRemoved = {
        _tag: "ArtifactRemoved",
        owner: op.owner,
        locator: op.locator,
        removal: op.removal ?? "delete",
        revision
      };
      if (op.removal !== "release" || entry === undefined) {
        return { entry: undefined, event };
      }
      const owners = entry.owners.length > 1 ? entry.owners.filter((owner) => owner !== op.owner) : entry.owners;
      const activeOwner = owners.includes(entry.activeOwner) ? entry.activeOwner : (owners[0] ?? entry.activeOwner);
      return {
        entry: { ...entry, owners, activeOwner, agents: op.agents, appliedAt: at, entryRevision: revision },
        event
      };
    }
    if (op.resultHash === undefined) {
      return { entry };
    }
    const unchanged = entry !== undefined && entry.contentHash === op.resultHash;
    const activeOwner = unchanged ? entry.activeOwner : op.owner;
    const next: LedgerEntrySnapshot = definedFields({
      locator: op.locator,
      owners: unchanged ? [...new Set([...entry.owners, op.owner])].toSorted() : [op.owner],
      activeOwner,
      agents: op.agents,
      bundleVersion: activeOwner === op.owner ? op.bundleVersion : (entry?.bundleVersion ?? op.bundleVersion),
      toolVersion: unchanged ? entry.toolVersion : op.toolVersion,
      contentHash: op.resultHash,
      preImage: entry?.preImage ?? op.preImage ?? { existed: false },
      createdConfigFile: entry?.createdConfigFile === true || op.createdConfigFile === true ? true : undefined,
      appliedAt: at,
      entryRevision: revision
    } satisfies LedgerEntrySnapshot);
    if (entry !== undefined && sameRecord(entry, next)) {
      return { entry };
    }
    return op.action === "noop"
      ? { entry: next }
      : {
          entry: next,
          event: {
            _tag: "ArtifactInstalled",
            owner: op.owner,
            locator: op.locator,
            action: op.action,
            contentHash: op.resultHash,
            revision
          }
        };
  }
}
