import { describe, expect, it } from "vite-plus/test";

import { type ArtifactLocatorSnapshot, locatorKey } from "../../domain/install-plan/value-objects/artifact-locator.js";
import {
  checkLedgerVersion,
  LEDGER_SCHEMA_VERSION,
  type LedgerSnapshot
} from "../../domain/ledger/aggregates/ledger.js";
import { decodeLedger, decodePreImage, encodeLedger, storedLedgerEnvelope } from "./ledger-file.js";

describe("storedLedgerEnvelope", () => {
  it("reads a value that is no record as an envelope without fields", () => {
    for (const raw of [undefined, null, "1", 1, [], { entries: {} }]) {
      expect(storedLedgerEnvelope(raw)).toEqual({ schemaVersion: undefined, revision: undefined });
    }
  });

  it("reads the version and the revision as whatever the file holds", () => {
    expect(storedLedgerEnvelope({ schemaVersion: "1", revision: "3" })).toEqual({
      schemaVersion: "1",
      revision: "3"
    });
    expect(storedLedgerEnvelope({ schemaVersion: 1, revision: null })).toEqual({ schemaVersion: 1, revision: null });
    expect(storedLedgerEnvelope({ schemaVersion: 1, revision: 3 })).toEqual({ schemaVersion: 1, revision: 3 });
    for (const envelope of [storedLedgerEnvelope({ schemaVersion: "1" }), storedLedgerEnvelope(null)]) {
      expect(checkLedgerVersion(envelope)).toMatchObject({ ok: false, error: { _tag: "LedgerVersionUnsupported" } });
    }
  });
});

describe("decodePreImage", () => {
  it("reads the content as it was, and nothing for a blob it cannot read", () => {
    expect(decodePreImage('{"content":{"a/b.c":"text"}}')).toEqual({ "a/b.c": "text" });
    expect(decodePreImage('{"content":["line", null, 1, true]}')).toEqual(["line", null, 1, true]);
    expect(decodePreImage('{"content":{"wide":1e400}}')).toEqual({ wide: Infinity });
    expect(decodePreImage('{"content":{"__proto__":"x"}}')).toEqual(JSON.parse('{"__proto__":"x"}'));
    expect(decodePreImage('{"content":null}')).toBeNull();
    expect(decodePreImage("{}")).toBeUndefined();
    expect(decodePreImage("not JSON")).toBeUndefined();
  });
});

/** A hook in a Windows settings file, as an earlier version of the kit spelled the path: the directories realpath
 * resolved with backslashes, the file appended with `/`. */
const hook = {
  kind: "json-entry",
  path: String.raw`C:\me\.claude/settings.json`,
  pointer: "/hooks/Stop",
  member: "/opt/demo/bin/demo-hook --agent claude-code",
  memberIn: "hook-group"
} as const satisfies ArtifactLocatorSnapshot;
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
const skill = String.raw`C:\me\.claude\skills\demo-app`;
const keptAt = "2026-11-02T00:00:00.000Z";
const windows = {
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
      locator: { kind: "file", path: `${skill}/SKILL.md` },
      action: "create",
      agents: ["claude-code"],
      precondition: { absent: true },
      startedAt: "2026-11-01T00:00:00.000Z"
    }
  ],
  kept: { [locatorKey(hook)]: { locator: hook, owner: "other-app", keptAt } },
  directories: { [skill]: { path: skill, owners: ["demo-app"], entryRevision: 1 } }
};
/** The same ledger on POSIX, where a backslash is an ordinary character of a file name. */
const posixHook: ArtifactLocatorSnapshot = { ...hook, path: "/u/me/agents\\archive/settings.json" };
const posix = {
  ...windows,
  entries: { [locatorKey(posixHook)]: { ...entry, locator: posixHook } },
  pending: [
    { ...windows.pending[0], locator: { kind: "file", path: "/u/me/agents\\archive/skills/demo-app/SKILL.md" } }
  ],
  kept: { [locatorKey(posixHook)]: { locator: posixHook, owner: "other-app", keptAt } },
  directories: {
    "/u/me/agents\\archive/skills/demo-app": {
      path: "/u/me/agents\\archive/skills/demo-app",
      owners: ["demo-app"],
      entryRevision: 1
    }
  }
};

/** A Kimi `[[hooks]]` entry: an element identified by its event and command, the keys it is built from stored with
 * it, since the editor finds the element by them. */
const kimiHook: ArtifactLocatorSnapshot = {
  kind: "toml-entry",
  path: "/u/me/.kimi-code/config.toml",
  pointer: "/hooks",
  member: "SessionStart\u001f/opt/demo/bin/demo-hook --agent kimi",
  memberIn: "element",
  memberKeys: ["event", "command"]
};
const kimi = {
  ...windows,
  entries: { [locatorKey(kimiHook)]: { ...entry, locator: kimiHook } },
  pending: [{ ...windows.pending[0], locator: kimiHook }],
  kept: { [locatorKey(kimiHook)]: { locator: kimiHook, owner: "other-app", keptAt } }
};

const decode = (snapshot: object) => {
  const decoded = decodeLedger(`${JSON.stringify(snapshot)}\n`);
  if (!decoded.ok) {
    throw new Error(JSON.stringify(decoded.error));
  }
  return decoded.value;
};

describe("decodeLedger", () => {
  it("reads the version and the shape, and leaves the ledger as stored, paths and keys alike", () => {
    // The spelling is read in `loadLedger`, from whatever repository the ledger came; see stored-ledger.test.ts.
    expect(decode(windows)).toStrictEqual(windows);
    expect(decode(windows).entries[locatorKey(hook)]).toEqual(entry);
  });

  it("reads the versions up to the drive-root one and refuses a later one, naming the versions it reads", () => {
    for (const schemaVersion of [1, 2, 3]) {
      expect(decode({ ...windows, schemaVersion })).toStrictEqual({ ...windows, schemaVersion });
    }
    expect(decodeLedger(`${JSON.stringify({ ...windows, schemaVersion: 4 })}\n`)).toEqual({
      ok: false,
      error: { _tag: "LedgerVersionUnsupported", schemaVersion: 4, supported: [1, 2, 3] }
    });
  });

  it("leaves a POSIX ledger as stored, a backslash in a file name included", () => {
    expect(decode(posix)).toStrictEqual(posix);
  });

  it("keeps a locator's memberKeys, in an entry, a pending operation and a kept record", () => {
    const decoded = decode(kimi);
    expect(decoded).toStrictEqual(kimi);
    const locators = [
      decoded.entries[locatorKey(kimiHook)]?.locator,
      decoded.pending[0]?.locator,
      decoded.kept?.[locatorKey(kimiHook)]?.locator
    ];
    expect(locators.map((locator) => locator?.memberKeys)).toEqual([
      ["event", "command"],
      ["event", "command"],
      ["event", "command"]
    ]);
  });

  it("leaves a map the file does not have absent, not empty", () => {
    const { kept: _kept, directories: _directories, ...without } = windows;
    expect(decode(without)).toStrictEqual(without);
  });

  it("refuses a file of an unexpected shape once its version was read", () => {
    expect(decodeLedger(`${JSON.stringify({ ...windows, entries: [] })}\n`)).toEqual({
      ok: false,
      error: { _tag: "InvalidLedger", reason: expect.stringContaining("unexpected shape") }
    });
    expect(decodeLedger("not JSON")).toEqual({
      ok: false,
      error: { _tag: "InvalidLedger", reason: "the ledger file is not JSON" }
    });
  });
});

describe("encodeLedger", () => {
  const written = (snapshot: object): LedgerSnapshot => JSON.parse(encodeLedger(snapshot as LedgerSnapshot));

  it("writes the ledger as given, the version included, for a ledger with a drive-root path as for any other", () => {
    // Which version a ledger is stored in is `saveLedger`'s to set, for every repository alike; the repository
    // stores what it is given and `load` hands it back, as the repository conformance suite requires.
    for (const schemaVersion of [LEDGER_SCHEMA_VERSION, 3]) {
      for (const snapshot of [windows, posix, kimi]) {
        expect(written({ ...decode(snapshot), schemaVersion })).toStrictEqual({ ...snapshot, schemaVersion });
      }
    }
    const empty = { schemaVersion: LEDGER_SCHEMA_VERSION, lineage: "lineage", revision: 0, entries: {}, pending: [] };
    expect(written(empty)).toStrictEqual(empty);
  });

  it("writes a ledger that reads back as the same one, in the version written", () => {
    for (const snapshot of [windows, posix, kimi]) {
      const text = encodeLedger(decode(snapshot));
      expect(decodeLedger(text)).toEqual({ ok: true, value: JSON.parse(text) });
    }
  });
});
