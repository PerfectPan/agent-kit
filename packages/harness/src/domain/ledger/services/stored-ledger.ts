import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/public";

import { type ArtifactLocatorSnapshot, locatorKey } from "../../install-plan/value-objects/artifact-locator.js";
import { forwardSeparators } from "../../../lib/windows-path.js";
import { type LedgerSnapshot } from "../aggregates/ledger.js";
import { type KeptArtifactSnapshot } from "../entities/kept-artifact.js";
import { type LedgerEntrySnapshot } from "../entities/ledger-entry.js";
import { type InvalidLedger } from "../errors/invalid-ledger.js";
import { type DirClaimSnapshot } from "../value-objects/dir-claim.js";

/**
 * The `memberKeys` a stored element locator was built from, where the kit stored it without them; `undefined` when
 * nothing declares the keys of the file the locator is in.
 */
export type MemberKeysLookup = (locator: ArtifactLocatorSnapshot) => readonly string[] | undefined;

/**
 * The locator with its path in the spelling the kit compares paths by and, for an element stored without
 * `memberKeys`, with the keys the lookup gives its file; the lookup sees the path as read. A locator that is no
 * element, a hook group (which takes no keys) and one the lookup does not know stay as they are, and keys a locator
 * already has are kept as stored.
 */
const readLocator = (
  locator: ArtifactLocatorSnapshot,
  memberKeys: MemberKeysLookup | undefined
): ArtifactLocatorSnapshot => {
  const path = forwardSeparators(locator.path);
  const element =
    (locator.kind === "json-entry" || locator.kind === "toml-entry") &&
    locator.member !== undefined &&
    locator.memberIn !== "hook-group";
  const keys = locator.memberKeys ?? (element ? memberKeys?.({ ...locator, path }) : undefined);
  if (path === locator.path) {
    return keys === undefined ? locator : { ...locator, memberKeys: keys };
  }
  return keys === undefined ? { ...locator, path } : { ...locator, path, memberKeys: keys };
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
 * With `memberKeys`, an element locator stored without its keys gets them from the lookup. An earlier version of the
 * kit read a ledger through a shape without `memberKeys` and saved it back the same way, so a Kimi `[[hooks]]` entry,
 * whose identity is its event and command together, came back identified by its command alone and was found by
 * neither verify nor uninstall; the keys come from the hook file the adapters declare, since the locator itself no
 * longer says. Keys are not part of a locator's key, so restoring them changes no key. A legacy operation's locator
 * is read for its path alone: it addresses its element as the scan that planned it did, by the source's own identity,
 * and keys the lookup gives would be another identity, which its crash probe could not find.
 *
 * Records that fall together under one key once read are settled as one spelling would have settled them. Directory
 * claims merge, their owners united and the higher revision kept, which is what `updateDirectories` records for a
 * claim that gains an owner. A kept record keeps the latest `keptAt`, as a later keep replaces an earlier one. Two
 * entries are refused, since nothing says which of the two records is true; the refusal names the keys both were
 * stored under, whichever repository holds the ledger. So are two claims of one key that name different paths. A
 * record the ledger keyed by something other than its locator keeps that key for the domain to refuse.
 */
export function readStoredLedger(
  stored: LedgerSnapshot,
  memberKeys?: MemberKeysLookup
): Result<LedgerSnapshot, InvalidLedger> {
  // Maps while reading, and `Object.fromEntries` at the end: a record stored under a key such as `constructor` or
  // `__proto__` is kept under it as an own property, neither read off the prototype nor made the map's prototype, so
  // that it reaches the domain, which refuses a key that is not its record's locator. An entry keeps the key it was
  // stored under beside it, since a collision has to name both keys.
  const entries = new Map<string, { readonly storedKey: string; readonly entry: LedgerEntrySnapshot }>();
  for (const [key, entry] of Object.entries(stored.entries)) {
    const read = { ...entry, locator: readLocator(entry.locator, memberKeys) };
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
    const read = { ...record, locator: readLocator(record.locator, memberKeys) };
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
      pending: stored.pending.map((op) => ({
        ...op,
        locator: readLocator(op.locator, op.legacy === true ? undefined : memberKeys)
      })),
      kept: stored.kept === undefined ? undefined : Object.fromEntries(kept),
      directories: stored.directories === undefined ? undefined : Object.fromEntries(directories)
    })
  );
}
