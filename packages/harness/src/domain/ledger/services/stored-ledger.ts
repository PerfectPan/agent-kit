import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/public";

import { type ArtifactLocatorSnapshot, locatorKey } from "../../install-plan/value-objects/artifact-locator.js";
import { forwardSeparators } from "../../../lib/windows-path.js";
import { type LedgerSnapshot } from "../aggregates/ledger.js";
import { type KeptArtifactSnapshot } from "../entities/kept-artifact.js";
import { type LedgerEntrySnapshot } from "../entities/ledger-entry.js";
import { type InvalidLedger } from "../errors/invalid-ledger.js";
import { type DirClaimSnapshot } from "../value-objects/dir-claim.js";

/** The locator with its path in the spelling the kit compares paths by. */
const readLocator = (locator: ArtifactLocatorSnapshot): ArtifactLocatorSnapshot => {
  const path = forwardSeparators(locator.path);
  return path === locator.path ? locator : { ...locator, path };
};

/**
 * The key a record is stored under once its locator is read: its own when the ledger keyed it by its locator, and as
 * it was otherwise, for the domain to refuse.
 */
const readKey = (storedKey: string, before: ArtifactLocatorSnapshot, after: ArtifactLocatorSnapshot): string =>
  storedKey === locatorKey(before) ? locatorKey(after) : storedKey;

/**
 * A stored ledger as the kit reads it, whatever repository held it, so that every repository yields the same ledger:
 * each path from a drive root in the spelling the kit compares paths by, with forward separators. A ledger written on
 * Windows by an earlier version of the kit spells the directories realpath resolved with backslashes, while locators,
 * kept records and directory claims are compared as strings. A pointer and a hook's member are not paths and stay as
 * stored. Reading is idempotent: a ledger already in this spelling is returned as it is.
 *
 * Records that fall together under one key once read are settled as one spelling would have settled them. Directory
 * claims merge, their owners united and the higher revision kept, which is what `updateDirectories` records for a
 * claim that gains an owner. A kept record keeps the latest `keptAt`, as a later keep replaces an earlier one. Two
 * entries are refused, since nothing says which of the two records is true; the refusal names the keys both were
 * stored under, whichever repository holds the ledger. So are two claims of one key that name different paths. A
 * record the ledger keyed by something other than its locator keeps that key for the domain to refuse.
 */
export function readStoredLedger(stored: LedgerSnapshot): Result<LedgerSnapshot, InvalidLedger> {
  // Maps while reading, and `Object.fromEntries` at the end: a record stored under a key such as `constructor` or
  // `__proto__` is kept under it as an own property, neither read off the prototype nor made the map's prototype, so
  // that it reaches the domain, which refuses a key that is not its record's locator. An entry keeps the key it was
  // stored under beside it, since a collision has to name both keys.
  const entries = new Map<string, { readonly storedKey: string; readonly entry: LedgerEntrySnapshot }>();
  for (const [key, entry] of Object.entries(stored.entries)) {
    const read = { ...entry, locator: readLocator(entry.locator) };
    const at = readKey(key, entry.locator, read.locator);
    const earlier = entries.get(at);
    if (earlier !== undefined) {
      return err({
        _tag: "InvalidLedger",
        reason:
          "two entries name one locator once read with forward separators, as an earlier version stored it under both " +
          `spellings, under the keys ${earlier.storedKey} and ${key}: keep the entry that describes what is installed ` +
          "and delete the other from the ledger"
      });
    }
    entries.set(at, { storedKey: key, entry: read });
  }
  const kept = new Map<string, KeptArtifactSnapshot>();
  for (const [key, record] of Object.entries(stored.kept ?? {})) {
    const read = { ...record, locator: readLocator(record.locator) };
    const at = readKey(key, record.locator, read.locator);
    const earlier = kept.get(at);
    if (earlier === undefined || Date.parse(earlier.keptAt) < Date.parse(read.keptAt)) {
      kept.set(at, read);
    }
  }
  const directories = new Map<string, DirClaimSnapshot>();
  for (const [key, claim] of Object.entries(stored.directories ?? {})) {
    const path = forwardSeparators(claim.path);
    const at = key === claim.path ? path : key;
    const existing = directories.get(at);
    if (existing === undefined) {
      directories.set(at, path === claim.path ? claim : { ...claim, path });
      continue;
    }
    if (existing.path !== path) {
      return err({ _tag: "InvalidLedger", reason: "two directory claims under one key name different paths", key: at });
    }
    directories.set(at, {
      path,
      owners: [...new Set([...existing.owners, ...claim.owners])].toSorted(),
      entryRevision: Math.max(existing.entryRevision, claim.entryRevision)
    });
  }
  return ok(
    definedFields({
      ...stored,
      entries: Object.fromEntries([...entries].map(([at, { entry }]) => [at, entry])),
      pending: stored.pending.map((op) => ({ ...op, locator: readLocator(op.locator) })),
      kept: stored.kept === undefined ? undefined : Object.fromEntries(kept),
      directories: stored.directories === undefined ? undefined : Object.fromEntries(directories)
    })
  );
}
