import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/public";
import { isPlainObject } from "es-toolkit";
import * as z from "zod/mini";

import { type ArtifactLocatorSnapshot, locatorKey } from "../../domain/install-plan/value-objects/artifact-locator.js";
import { checkLedgerVersion, type LedgerSnapshot } from "../../domain/ledger/aggregates/ledger.js";
import { type KeptArtifactSnapshot } from "../../domain/ledger/entities/kept-artifact.js";
import { type LedgerEntrySnapshot } from "../../domain/ledger/entities/ledger-entry.js";
import { type InvalidLedger } from "../../domain/ledger/errors/invalid-ledger.js";
import { type LedgerVersionUnsupported } from "../../domain/ledger/errors/ledger-version-unsupported.js";
import { type DirClaimSnapshot } from "../../domain/ledger/value-objects/dir-claim.js";
import { type ArtifactContent } from "../../domain/ledger/value-objects/content-hash.js";
import { forwardSeparators } from "../../lib/windows-path.js";

const Locator = z.object({
  kind: z.enum(["file", "dir", "symlink", "json-entry", "toml-entry", "managed-block", "cli-registration"]),
  path: z.string(),
  pointer: z.optional(z.string()),
  member: z.optional(z.string()),
  memberIn: z.optional(z.enum(["element", "hook-group"]))
});

const Hash = z.templateLiteral(["sha256:", z.string()]);

const PreImage = z.union([
  z.object({ existed: z.literal(false) }),
  z.object({ existed: z.literal(true), hash: Hash, blobRef: z.string() })
]);

const PreconditionSnapshot = z.union([
  z.object({ absent: z.literal(true) }),
  z.object({ hash: Hash }),
  z.object({ ownedAt: z.number() })
]);

const Entry = z.object({
  locator: Locator,
  owners: z.array(z.string()),
  activeOwner: z.string(),
  agents: z.array(z.string()),
  bundleVersion: z.string(),
  toolVersion: z.string(),
  contentHash: Hash,
  preImage: PreImage,
  createdConfigFile: z.optional(z.literal(true)),
  appliedAt: z.string(),
  entryRevision: z.number()
});

const Pending = z.object({
  planId: z.string(),
  owner: z.string(),
  bundleVersion: z.string(),
  toolVersion: z.string(),
  locator: Locator,
  action: z.enum(["create", "update", "adopt", "remove", "noop"]),
  agents: z.array(z.string()),
  precondition: PreconditionSnapshot,
  resultHash: z.optional(Hash),
  removal: z.optional(z.enum(["delete", "restore-pre-image", "release", "keep"])),
  preImage: z.optional(PreImage),
  createdConfigFile: z.optional(z.literal(true)),
  legacy: z.optional(z.literal(true)),
  startedAt: z.string()
});

const Kept = z.object({ locator: Locator, owner: z.string(), keptAt: z.string() });

const DirClaim = z.object({
  path: z.string(),
  owners: z.array(z.string()),
  entryRevision: z.number()
});

const Snapshot = z.object({
  schemaVersion: z.number(),
  lineage: z.string(),
  revision: z.number(),
  entries: z.record(z.string(), Entry),
  pending: z.array(Pending),
  kept: z.optional(z.record(z.string(), Kept)),
  directories: z.optional(z.record(z.string(), DirClaim))
});

/**
 * The envelope of a stored ledger: the fields a store reads before the shape is known. Both are whatever the file
 * holds, so that an unknown version is reported with the value it carried and a revision of another type is still a
 * revision the save must refuse to write over.
 */
const StoredLedger = z.object({ schemaVersion: z.unknown(), revision: z.optional(z.unknown()) });

/** Reads the envelope of a stored ledger; a value that is no record reads as one without the fields. */
export function storedLedgerEnvelope(json: unknown): {
  readonly schemaVersion: unknown;
  readonly revision: unknown;
} {
  const parsed = StoredLedger.safeParse(json);
  return parsed.success
    ? { schemaVersion: parsed.data.schemaVersion, revision: parsed.data.revision }
    : { schemaVersion: undefined, revision: undefined };
}

/**
 * A stored ledger's paths as the kit compares them, with forward separators. A ledger written on Windows by an
 * earlier version of the kit spells the directories realpath resolved with backslashes, while locators, kept records
 * and directory claims are all compared as strings; such a path is read in the spelling the kit resolves today, and
 * its record is keyed by the locator it holds. A pointer and a hook's member are not paths and stay as stored, and a
 * record the file keyed by something other than its locator keeps that key for the domain to refuse. A record that
 * then shares its key with another is refused here: the ledger described one locator twice.
 */
function readLedger(stored: LedgerSnapshot): Result<LedgerSnapshot, InvalidLedger> {
  const readLocator = (locator: ArtifactLocatorSnapshot): ArtifactLocatorSnapshot => {
    const path = forwardSeparators(locator.path);
    return path === locator.path ? locator : { ...locator, path };
  };
  const readKey = (storedKey: string, before: ArtifactLocatorSnapshot, after: ArtifactLocatorSnapshot): string =>
    storedKey === locatorKey(before) ? locatorKey(after) : storedKey;
  const twice = (key: string): Result<LedgerSnapshot, InvalidLedger> =>
    err({ _tag: "InvalidLedger", reason: "two records name one locator", key });
  const entries: Record<string, LedgerEntrySnapshot> = {};
  for (const [key, entry] of Object.entries(stored.entries)) {
    const read = { ...entry, locator: readLocator(entry.locator) };
    const at = readKey(key, entry.locator, read.locator);
    if (Object.hasOwn(entries, at)) {
      return twice(at);
    }
    entries[at] = read;
  }
  const kept: Record<string, KeptArtifactSnapshot> = {};
  for (const [key, record] of Object.entries(stored.kept ?? {})) {
    const read = { ...record, locator: readLocator(record.locator) };
    const at = readKey(key, record.locator, read.locator);
    if (Object.hasOwn(kept, at)) {
      return twice(at);
    }
    kept[at] = read;
  }
  const directories: Record<string, DirClaimSnapshot> = {};
  for (const [key, claim] of Object.entries(stored.directories ?? {})) {
    const path = forwardSeparators(claim.path);
    const at = key === claim.path ? path : key;
    if (Object.hasOwn(directories, at)) {
      return twice(at);
    }
    directories[at] = path === claim.path ? claim : { ...claim, path };
  }
  return ok(
    definedFields({
      ...stored,
      entries,
      pending: stored.pending.map((op) => ({ ...op, locator: readLocator(op.locator) })),
      kept: stored.kept === undefined ? undefined : kept,
      directories: stored.directories === undefined ? undefined : directories
    })
  );
}

/**
 * Reads a stored ledger: the version first, so that a file a newer kit wrote is refused as it is, then its shape and
 * its paths. The domain checks the invariants when it restores the snapshot.
 */
export function decodeLedger(text: string): Result<LedgerSnapshot, LedgerVersionUnsupported | InvalidLedger> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return err({ _tag: "InvalidLedger", reason: "the ledger file is not JSON" });
  }
  const version = checkLedgerVersion(storedLedgerEnvelope(json));
  if (!version.ok) {
    return version;
  }
  const parsed = Snapshot.safeParse(json);
  if (!parsed.success) {
    return err({
      _tag: "InvalidLedger",
      reason: `the ledger file has an unexpected shape: ${parsed.error.issues[0]?.message}`
    });
  }
  return readLedger(parsed.data as LedgerSnapshot);
}

export function encodeLedger(snapshot: LedgerSnapshot): string {
  return `${JSON.stringify(snapshot, null, 2)}\n`;
}

/**
 * What JSON holds, plus the infinities a large TOML number can carry into a pre-image: a stored Artifact's content
 * is exactly this, so the reading layer hands it over typed. Records keep the parser's object, so an own
 * `"__proto__"` key survives the round trip.
 */
// The cast bridges zod's variance over the array members, which the schema builds mutable and the type reads readonly.
const Json = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.custom<number, unknown>((value) => typeof value === "number" && !Number.isFinite(value)),
    z.string(),
    z.array(Json),
    // The record branch: a plain object whose values are content values, kept as the parser returned it.
    z.custom<{ readonly [key: string]: ArtifactContent }, unknown>((value) => {
      if (!isPlainObject(value)) {
        return false;
      }
      return Object.keys(value).every((key) => Json.safeParse((value as Record<string, unknown>)[key]).success);
    })
  ])
) as z.ZodMiniType<ArtifactContent>;

const PreImageFile = z.object({ content: z.optional(Json) });

/** A pre-image blob holds `{ "content": … }`, the Artifact's content as it was. */
export function decodePreImage(text: string): ArtifactContent | undefined {
  try {
    const parsed = PreImageFile.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.content : undefined;
  } catch {
    return undefined;
  }
}

export function encodePreImage(content: ArtifactContent): string {
  return `${JSON.stringify({ content })}\n`;
}
