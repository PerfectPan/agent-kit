import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/public";

import { ArtifactLocator, type LocatorKey, locatorKey } from "../../install-plan/value-objects/artifact-locator.js";
import type { LedgerEvent, LedgerSnapshot } from "../aggregates/ledger.js";
import { KeptArtifact, type KeptArtifactSnapshot } from "../entities/kept-artifact.js";
import { LedgerEntry, type LedgerEntrySnapshot } from "../entities/ledger-entry.js";
import {
  PendingOperation,
  type PendingOperationSnapshot,
  type PendingResolution
} from "../entities/pending-operation.js";
import type { InvalidLedger } from "../errors/invalid-ledger.js";
import type { ArtifactRemoved } from "../events/artifact-removed.js";
import { dirClaimProblem } from "../value-objects/dir-claim.js";
import type { PreImage } from "../value-objects/pre-image.js";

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

export interface RestoredLedgerParts {
  readonly entries: Record<LocatorKey, LedgerEntry>;
  readonly pending: PendingOperation[];
  readonly kept: Record<LocatorKey, KeptArtifact>;
}

export function validateLedgerSnapshot(snapshot: LedgerSnapshot): Result<RestoredLedgerParts, InvalidLedger> {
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
  return ok({ entries, pending, kept });
}

function recordRemovalOperation(
  entry: LedgerEntrySnapshot | undefined,
  op: PendingOperationSnapshot,
  revision: number,
  at: string
): { readonly entry: LedgerEntrySnapshot | undefined; readonly event: ArtifactRemoved } {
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

/**
 * The entry after a completed operation. The first pre-image stays for the entry's whole life, so uninstall restores
 * what was there before any owner. Owners share only the recorded content: an operation that keeps it adds its owner
 * to the others, one that records different content (such as a forced takeover) leaves its owner as the only one,
 * because the others' content is gone. An operation that changes nothing returns the entry as it was.
 */
function recordLedgerOperation(
  entry: LedgerEntrySnapshot | undefined,
  op: PendingOperationSnapshot,
  revision: number,
  at: string
): { readonly entry: LedgerEntrySnapshot | undefined; readonly event?: LedgerEvent } {
  if (op.action === "remove") {
    return recordRemovalOperation(entry, op, revision, at);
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

export interface SettledLedgerState {
  readonly entries: Record<LocatorKey, LedgerEntrySnapshot>;
  readonly pending: PendingOperationSnapshot[];
  readonly kept: Record<LocatorKey, KeptArtifactSnapshot>;
  readonly events: LedgerEvent[];
}

export function settlePendingOperations(
  snapshot: LedgerSnapshot,
  resolved: readonly { readonly op: PendingOperationSnapshot; readonly resolution: PendingResolution | undefined }[],
  at: string,
  recovering: boolean
): SettledLedgerState {
  const revision = snapshot.revision + 1;
  const entries: Record<LocatorKey, LedgerEntrySnapshot> = { ...snapshot.entries };
  const kept: Record<LocatorKey, KeptArtifactSnapshot> = { ...snapshot.kept };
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
    const recorded = recordLedgerOperation(previous, op, revision, at);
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
  return { entries, pending, kept, events };
}
