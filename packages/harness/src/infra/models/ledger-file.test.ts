import { describe, expect, it } from "vite-plus/test";

import { type ArtifactLocatorSnapshot, locatorKey } from "../../domain/install-plan/value-objects/artifact-locator.js";
import { checkLedgerVersion, LEDGER_SCHEMA_VERSION, Ledger } from "../../domain/ledger/aggregates/ledger.js";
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
const spelled = (path: string): ArtifactLocatorSnapshot => ({ ...hook, path });
const NEW = "C:/me/.claude/settings.json";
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
const stored = {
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
  kept: { [locatorKey(hook)]: { locator: hook, owner: "other-app", keptAt: "2026-11-02T00:00:00.000Z" } },
  directories: { [skill]: { path: skill, owners: ["demo-app"], entryRevision: 1 } }
};

const decode = (snapshot: object) => {
  const decoded = decodeLedger(`${JSON.stringify(snapshot)}\n`);
  if (!decoded.ok) {
    throw new Error(JSON.stringify(decoded.error));
  }
  return decoded.value;
};

describe("decodeLedger", () => {
  it("reads a Windows ledger's paths with forward separators and keys every record by the locator it holds", () => {
    const decoded = decode(stored);
    const forward = spelled(NEW);

    expect(decoded.entries).toEqual({ [locatorKey(forward)]: { ...entry, locator: forward } });
    expect(decoded.pending).toEqual([
      { ...stored.pending[0], locator: { kind: "file", path: "C:/me/.claude/skills/demo-app/SKILL.md" } }
    ]);
    expect(decoded.kept).toEqual({
      [locatorKey(forward)]: { locator: forward, owner: "other-app", keptAt: "2026-11-02T00:00:00.000Z" }
    });
    expect(decoded.directories).toEqual({
      "C:/me/.claude/skills/demo-app": { path: "C:/me/.claude/skills/demo-app", owners: ["demo-app"], entryRevision: 1 }
    });
    // The rest of the ledger is as stored.
    expect(decoded).toMatchObject({ lineage: "lineage", revision: 2, schemaVersion: LEDGER_SCHEMA_VERSION });
  });

  it("reads a ledger already in forward separators, and one written back after reading, unchanged", () => {
    const decoded = decode(stored);
    expect(decodeLedger(encodeLedger(decoded))).toEqual({ ok: true, value: decoded });
    expect(decode(decoded)).toEqual(decoded);
  });

  it("leaves a POSIX ledger as stored, a backslash in a file name included", () => {
    const posixHook = spelled("/u/me/agents\\archive/settings.json");
    const posix = {
      ...stored,
      entries: { [locatorKey(posixHook)]: { ...entry, locator: posixHook } },
      pending: [
        { ...stored.pending[0], locator: { kind: "file", path: "/u/me/agents\\archive/skills/demo-app/SKILL.md" } }
      ],
      kept: { [locatorKey(posixHook)]: { locator: posixHook, owner: "other-app", keptAt: "2026-11-02T00:00:00.000Z" } },
      directories: {
        "/u/me/agents\\archive/skills/demo-app": {
          path: "/u/me/agents\\archive/skills/demo-app",
          owners: ["demo-app"],
          entryRevision: 1
        }
      }
    };
    expect(decode(posix)).toEqual(posix);
  });

  it("leaves a map the file does not have absent, not empty", () => {
    const { kept: _kept, directories: _directories, ...without } = stored;
    const forward = spelled(NEW);
    expect(decode(without)).toStrictEqual({
      schemaVersion: LEDGER_SCHEMA_VERSION,
      lineage: "lineage",
      revision: 2,
      entries: { [locatorKey(forward)]: { ...entry, locator: forward } },
      pending: [{ ...stored.pending[0], locator: { kind: "file", path: "C:/me/.claude/skills/demo-app/SKILL.md" } }]
    });
  });

  it("refuses a ledger whose records fall together under one locator once read", () => {
    const decoded = decodeLedger(
      `${JSON.stringify({
        ...stored,
        entries: { ...stored.entries, [locatorKey(spelled(NEW))]: { ...entry, locator: spelled(NEW) } }
      })}\n`
    );
    expect(decoded).toEqual({
      ok: false,
      error: { _tag: "InvalidLedger", reason: "two records name one locator", key: locatorKey(spelled(NEW)) }
    });
  });

  it("keeps the key of a record the file keyed by something else, which the domain then refuses", () => {
    const decoded = decode({ ...stored, entries: { "another-key": entry } });
    const restored = Ledger.restore(decoded);
    expect(restored.ok).toBe(false);
    expect(restored).toMatchObject({
      ok: false,
      error: { _tag: "InvalidLedger", reason: "entry is not keyed by its locator", key: "another-key" }
    });
  });
});
