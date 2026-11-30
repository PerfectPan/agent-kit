import { describe, expect, it } from "vite-plus/test";

import { type ArtifactLocatorSnapshot, locatorKey } from "../../install-plan/value-objects/artifact-locator.js";
import { LEDGER_SCHEMA_VERSION, Ledger, type LedgerSnapshot } from "../aggregates/ledger.js";
import type { LedgerEntrySnapshot } from "../entities/ledger-entry.js";
import { type MemberKeysLookup, readStoredLedger } from "./stored-ledger.js";

/** A hook in a settings file, spelled as 0.28.0 spelled a path it resolved on Windows: the directories realpath
 * answered for, with backslashes, and the file appended with `/`. */
const hook: ArtifactLocatorSnapshot = {
  kind: "json-entry",
  path: String.raw`C:\me\.claude/settings.json`,
  pointer: "/hooks/Stop",
  member: "/opt/demo/bin/demo-hook --agent claude-code",
  memberIn: "hook-group"
};
const readHook: ArtifactLocatorSnapshot = { ...hook, path: "C:/me/.claude/settings.json" };
const SKILL = String.raw`C:\me\.claude\skills\demo-app`;
const KEPT_AT = "2026-11-02T00:00:00.000Z";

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
  schemaVersion: LEDGER_SCHEMA_VERSION,
  lineage: "lineage",
  revision: 2,
  entries: { [locatorKey(hook)]: entry },
  pending: [
    {
      planId: "plan-1",
      owner: "demo-app",
      bundleVersion: "1",
      toolVersion: "0.28.0",
      locator: { kind: "file", path: `${SKILL}/SKILL.md` },
      action: "create",
      agents: ["claude-code"],
      precondition: { absent: true },
      startedAt: "2026-11-01T00:00:00.000Z"
    }
  ],
  kept: { [locatorKey(hook)]: { locator: hook, owner: "other-app", keptAt: KEPT_AT } },
  directories: { [SKILL]: { path: SKILL, owners: ["demo-app"], entryRevision: 1 } }
};
const empty: LedgerSnapshot = {
  schemaVersion: LEDGER_SCHEMA_VERSION,
  lineage: "lineage",
  revision: 2,
  entries: {},
  pending: []
};

function read(snapshot: LedgerSnapshot, memberKeys?: MemberKeysLookup): LedgerSnapshot {
  const result = readStoredLedger(snapshot, memberKeys);
  if (!result.ok) {
    throw new Error(JSON.stringify(result.error));
  }
  return result.value;
}

describe("readStoredLedger", () => {
  it("reads every path from a drive root with forward separators and keys each record by the locator it holds", () => {
    expect(read(stored)).toEqual({
      ...stored,
      entries: { [locatorKey(readHook)]: { ...entry, locator: readHook } },
      pending: [{ ...stored.pending[0], locator: { kind: "file", path: "C:/me/.claude/skills/demo-app/SKILL.md" } }],
      kept: { [locatorKey(readHook)]: { locator: readHook, owner: "other-app", keptAt: KEPT_AT } },
      directories: {
        "C:/me/.claude/skills/demo-app": {
          path: "C:/me/.claude/skills/demo-app",
          owners: ["demo-app"],
          entryRevision: 1
        }
      }
    });
    // A pointer and a hook's member are not paths, and the ledger read is left as it was.
    expect(read(stored).entries[locatorKey(readHook)]).toMatchObject({
      locator: { pointer: "/hooks/Stop", member: hook.member }
    });
    expect(stored.entries[locatorKey(hook)]?.locator).toBe(hook);
    expect(Object.keys(stored.entries)).toEqual([locatorKey(hook)]);
  });

  it("reads a ledger already in forward separators as it is, and reading twice changes nothing more", () => {
    const once = read(stored);
    expect(read(once)).toEqual(once);
    expect(read({ ...once, schemaVersion: 3 })).toStrictEqual({ ...once, schemaVersion: 3 });
  });

  it("leaves a POSIX ledger as it is, a backslash in a file name included", () => {
    const posixHook: ArtifactLocatorSnapshot = { kind: "file", path: "/u/me/agents\\archive/settings.json" };
    const posix: LedgerSnapshot = {
      ...empty,
      entries: { [locatorKey(posixHook)]: { ...entry, locator: posixHook } },
      kept: { [locatorKey(posixHook)]: { locator: posixHook, owner: "other-app", keptAt: KEPT_AT } },
      directories: {
        "/u/me/agents\\archive/skills": { path: "/u/me/agents\\archive/skills", owners: ["demo-app"], entryRevision: 1 }
      }
    };
    expect(read(posix)).toStrictEqual(posix);
  });

  it("leaves a map the ledger does not have absent, not empty", () => {
    const { kept: _kept, directories: _directories, ...rest } = stored;
    expect(read(rest)).toStrictEqual({
      ...rest,
      entries: { [locatorKey(readHook)]: { ...entry, locator: readHook } },
      pending: [{ ...stored.pending[0], locator: { kind: "file", path: "C:/me/.claude/skills/demo-app/SKILL.md" } }]
    });
  });

  it("restores: what it reads is a ledger the domain accepts", () => {
    const restored = Ledger.restore(read(stored));
    expect(restored.ok).toBe(true);
    expect(restored.ok && restored.value.entries().map((entry) => entry.locator)).toEqual([readHook]);
  });

  it("merges directory claims that fall together under one path, as 0.28.0 recorded a directory in two spellings", () => {
    // 0.28.0 recorded a claim in the spelling `resolvePath` gave at apply time: the directories that existed, realpath
    // answered for with backslashes; the ones missing, as spelled from the home directory. So one directory installed
    // through twice, by two applications with the user deleting it in between, is claimed under two spellings.
    const directories = {
      [String.raw`C:\me/.agents/skills`]: {
        path: String.raw`C:\me/.agents/skills`,
        owners: ["app-x"],
        entryRevision: 1
      },
      [String.raw`C:\me\.agents\skills`]: {
        path: String.raw`C:\me\.agents\skills`,
        owners: ["app-y"],
        entryRevision: 3
      }
    };
    expect(read({ ...empty, directories })).toStrictEqual({
      ...empty,
      directories: {
        "C:/me/.agents/skills": { path: "C:/me/.agents/skills", owners: ["app-x", "app-y"], entryRevision: 3 }
      }
    });
  });

  it("keeps the kept record with the latest keptAt when two fall together, whichever comes first", () => {
    const later = { locator: readHook, owner: "app-y", keptAt: "2026-11-05T00:00:00.000Z" };
    const earlier = { locator: hook, owner: "other-app", keptAt: KEPT_AT };
    for (const kept of [
      [earlier, later],
      [later, earlier]
    ]) {
      expect(
        read({ ...empty, kept: Object.fromEntries(kept.map((record) => [locatorKey(record.locator), record])) })
      ).toStrictEqual({ ...empty, kept: { [locatorKey(readHook)]: later } });
    }
  });

  it("refuses two entries under one locator, naming the keys both were stored under and what to do", () => {
    const result = readStoredLedger({
      ...empty,
      entries: { [locatorKey(hook)]: entry, [locatorKey(readHook)]: { ...entry, locator: readHook } }
    });
    // One key per spelling, as the ledger holds them, and a remedy that names no file: the repository may have none.
    expect(result).toStrictEqual({
      ok: false,
      error: {
        _tag: "InvalidLedger",
        reason:
          "two entries name one locator once read with forward separators, as an earlier version stored it under both " +
          `spellings, under the keys ${locatorKey(hook)} and ${locatorKey(readHook)}: keep the entry that describes ` +
          "what is installed and delete the other from the ledger"
      }
    });
  });

  it("refuses two directory claims that fall together under one key while naming different paths", () => {
    // The second claim is keyed by something other than its path, which the domain refuses; merged here, that would
    // be hidden behind the first claim.
    const directories = {
      [String.raw`C:\me\.agents\skills`]: {
        path: String.raw`C:\me\.agents\skills`,
        owners: ["app-x"],
        entryRevision: 1
      },
      "C:/me/.agents/skills": { path: "C:/me/.agents/skills/x-skill", owners: ["app-y"], entryRevision: 1 }
    };
    expect(readStoredLedger({ ...empty, directories })).toEqual({
      ok: false,
      error: {
        _tag: "InvalidLedger",
        reason: "two directory claims under one key name different paths",
        key: "C:/me/.agents/skills"
      }
    });
  });

  it("keeps the key of a record the ledger keyed by something else, for the domain to refuse", () => {
    const readOnce = read({ ...empty, entries: { "another-key": entry } });
    expect(Object.keys(readOnce.entries)).toEqual(["another-key"]);
    expect(Ledger.restore(readOnce)).toMatchObject({
      ok: false,
      error: { _tag: "InvalidLedger", reason: "entry is not keyed by its locator", key: "another-key" }
    });
  });

  it.each([
    ["an entry", "entries", { entries: { ["__proto__"]: entry } }, "__proto__"],
    [
      "a kept record",
      "kept",
      { kept: { constructor: { locator: hook, owner: "other-app", keptAt: KEPT_AT } } },
      "constructor"
    ],
    [
      "a directory claim",
      "directories",
      { directories: { toString: { path: SKILL, owners: ["demo-app"], entryRevision: 1 } } },
      "toString"
    ]
  ] as const)(
    "keeps %s stored under the name of an Object.prototype member as its own record, for the domain to refuse",
    (_, map, records, key) => {
      // A plain lookup would read `constructor` off the prototype and take the record for one read earlier; an
      // assignment under `__proto__` would set a map's prototype instead of adding the record.
      const readOnce = read({ ...empty, ...records });
      expect(Object.keys(readOnce[map] ?? {})).toEqual([key]);
      expect(Ledger.restore(readOnce)).toMatchObject({ ok: false, error: { _tag: "InvalidLedger" } });
    }
  );
});

describe("readStoredLedger with memberKeys", () => {
  /** A Kimi `[[hooks]]` entry as 0.28.0 stored it: no `memberKeys`, and a path it resolved on Windows. */
  const kimiHook: ArtifactLocatorSnapshot = {
    kind: "toml-entry",
    path: String.raw`C:\me\.kimi-code/config.toml`,
    pointer: "/hooks",
    member: "SessionStart\u001f/opt/demo/bin/demo-hook --agent kimi",
    memberIn: "element"
  };
  const KIMI_KEYS = ["event", "command"];
  const readKimi: ArtifactLocatorSnapshot = {
    ...kimiHook,
    path: "C:/me/.kimi-code/config.toml",
    memberKeys: KIMI_KEYS
  };
  const lookup: MemberKeysLookup = (locator) =>
    locator.path === "C:/me/.kimi-code/config.toml" && locator.pointer === "/hooks" ? KIMI_KEYS : undefined;
  const kimiEntry: LedgerEntrySnapshot = { ...entry, locator: kimiHook };
  const ledger: LedgerSnapshot = {
    ...empty,
    entries: { [locatorKey(kimiHook)]: kimiEntry },
    pending: [{ ...stored.pending[0]!, locator: kimiHook }],
    kept: { [locatorKey(kimiHook)]: { locator: kimiHook, owner: "other-app", keptAt: KEPT_AT } }
  };
  it("gives every element locator of the file the lookup names its keys, the path as read, under the key it was stored", () => {
    const readOnce = readStoredLedger(ledger, lookup);
    expect(readOnce.ok && readOnce.value).toStrictEqual({
      ...empty,
      entries: { [locatorKey(readKimi)]: { ...kimiEntry, locator: readKimi } },
      pending: [{ ...ledger.pending[0], locator: readKimi }],
      kept: { [locatorKey(readKimi)]: { locator: readKimi, owner: "other-app", keptAt: KEPT_AT } }
    });
    // Keys are not part of a locator's key, and a locator with its keys is left as it is.
    expect(readOnce.ok && readStoredLedger(readOnce.value, lookup)).toEqual(readOnce);
  });

  it("leaves a locator the lookup does not name, one with keys, a hook group and a non-entry as stored", () => {
    const elsewhere: ArtifactLocatorSnapshot = {
      kind: "toml-entry",
      path: "/u/me/.other/config.toml",
      pointer: "/hooks",
      member: "elsewhere",
      memberIn: "element"
    };
    // The last three are in the file the lookup names: a locator with keys of its own keeps them, a hook group takes
    // none, and a file is no element. Each is read with its path as the kit spells it, and nothing else changes.
    const forward = "C:/me/.kimi-code/config.toml";
    const ownKeys: ArtifactLocatorSnapshot = { ...kimiHook, member: "own", memberKeys: ["name"] };
    const group: ArtifactLocatorSnapshot = { ...kimiHook, member: "grouped", memberIn: "hook-group" };
    const file: ArtifactLocatorSnapshot = { kind: "file", path: String.raw`C:\me\.kimi-code/config.toml` };
    const records = [elsewhere, ownKeys, group, file];
    const snapshot: LedgerSnapshot = {
      ...empty,
      entries: Object.fromEntries(records.map((locator) => [locatorKey(locator), { ...kimiEntry, locator }]))
    };
    const asRead = [elsewhere, ...[ownKeys, group, file].map((locator) => ({ ...locator, path: forward }))];
    const readOnce = readStoredLedger(snapshot, lookup);
    expect(readOnce.ok && Object.values(readOnce.value.entries).map(({ locator }) => locator)).toStrictEqual(asRead);
    expect(readOnce.ok && Object.keys(readOnce.value.entries)).toStrictEqual(asRead.map(locatorKey));
  });

  it("reads a legacy operation's locator for its path alone: it addresses its element as the scan that planned it did", () => {
    const legacyRemoval: ArtifactLocatorSnapshot = {
      kind: "toml-entry",
      path: String.raw`C:\me\.kimi-code/config.toml`,
      pointer: "/hooks",
      member: "/opt/demo/bin/demo-hook --agent kimi"
    };
    const snapshot: LedgerSnapshot = {
      ...ledger,
      pending: [
        {
          ...ledger.pending[0]!,
          action: "remove",
          precondition: { hash: `sha256:${"b".repeat(64)}` },
          legacy: true,
          locator: legacyRemoval
        }
      ]
    };
    const readOnce = readStoredLedger(snapshot, lookup);
    expect(readOnce.ok && readOnce.value.pending[0]?.locator).toStrictEqual({
      ...legacyRemoval,
      path: "C:/me/.kimi-code/config.toml"
    });
    // The entry beside it has its keys.
    expect(readOnce.ok && Object.values(readOnce.value.entries).map(({ locator }) => locator.memberKeys)).toEqual([
      KIMI_KEYS
    ]);
  });

  it("restores: what it reads is a ledger the domain accepts", () => {
    const restored = Ledger.restore(read(ledger, lookup));
    expect(restored.ok && restored.value.entries().map(({ locator }) => locator.memberKeys)).toEqual([KIMI_KEYS]);
  });
});
