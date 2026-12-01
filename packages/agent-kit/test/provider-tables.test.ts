import { readFileSync } from "node:fs";

import { expect, expectTypeOf, it } from "vite-plus/test";

import { readHookEvent } from "../src/harness/events.js";
import { isBuiltinCodingAgentId, type BuiltinCodingAgentId, type CodingAgentId } from "../src/catalog.js";
import { builtinProviders } from "../src/providers.js";
import { acpTable } from "../src/providers/acp.js";
import { discoveryTable } from "../src/providers/discovery.js";
import { hooksTable } from "../src/providers/hooks.js";
import { identityTable } from "../src/providers/identity.js";
import { installTable } from "../src/providers/install.js";
import { sessionsTable } from "../src/providers/sessions.js";
import { usageTable } from "../src/providers/usage.js";
import type { Provider } from "../src/providers/types.js";

/** Missing built-in capabilities; every other service has an implementation. */
const unsupported: Readonly<Record<BuiltinCodingAgentId, Partial<Record<Exclude<keyof Provider, "id">, string>>>> = {
  auggie: {},
  "claude-code": {},
  cline: {
    sessions: "Local files, SQLite and remote session stores need compatibility validation before a reader is exposed.",
    usage: "Per-turn and run-total metrics need validated deduplication before a local usage decoder is exposed."
  },
  codex: {},
  droid: {
    sessions: "No verified persisted transcript schema; exec stream-json is not evidence of the on-disk format.",
    usage: "No verified persisted per-request usage, cache accounting or replay/deduplication semantics."
  },
  dsh: {
    hooks: "No supported hook dialect."
  },
  goose: {},
  grok: {},
  cursor: {
    sessions: "Session storage has no supported reader.",
    usage: "Usage storage has no supported decoder."
  },
  "gemini-cli": {},
  opencode: {},
  pi: {},
  dim: {},
  kilo: {
    sessions: "Local legacy and event-sourced session storage needs a verified complete reader.",
    usage: "Token semantics and deduplication across storage generations are not verified."
  },
  kimi: {},
  qoder: {},
  amp: {
    sessions: "No verified discoverable local thread storage schema; remote exports are not a local session store.",
    usage: "No verified local usage journal with token semantics and incremental deduplication.",
    acp: "The official CLI and SDK expose execution streams, not a verified native ACP server."
  },
  agy: {},
  copilot: {},
  // Stable ChatRecords and token-ledger v1 only; private Managed storage and 1.0 Preview are unsupported.
  // System-prompt/tool-schema snapshots are not verified; missing token/cache-write details stay absent.
  "qwen-code": {},
  zcode: {}
};

const tables = {
  identity: identityTable(),
  discovery: discoveryTable(),
  hooks: hooksTable(),
  install: installTable(),
  sessions: sessionsTable(),
  usage: usageTable(),
  acp: acpTable()
};
const services = ["identity", "discovery", "hooks", "install", "sessions", "usage", "acp"] as const;
const ids = Object.keys(tables.identity).toSorted();

it("lets a later descriptor replace an earlier implementation of the same service", () => {
  const earlier = { ...tables.hooks.codex! };
  const later = { ...earlier };
  expect(
    hooksTable([
      { id: "codex", hooks: earlier },
      { id: "codex", hooks: later }
    ]).codex
  ).toBe(later);
});

it("puts grok before cursor in the shell hooks table and resolves competing payload markers in that order", () => {
  const ordered = Object.keys(tables.hooks);
  expect(ordered.indexOf("grok")).toBeLessThan(ordered.indexOf("cursor"));
  expect(readHookEvent("claude-code", { hookEventName: "SessionStart", cursor_version: "test" }, {}).agent).toBe(
    "grok"
  );
});

it("puts zcode before grok in the shell hooks table, since ZCode's payloads also carry Grok's marker", () => {
  const ordered = Object.keys(tables.hooks);
  expect(ordered.indexOf("zcode")).toBeLessThan(ordered.indexOf("grok"));
  const zcode = { hook_event_name: "Stop", hookEventName: "Stop", session_id: "s1", sessionId: "s1", traceId: "t1" };
  expect(readHookEvent("zcode", zcode, {}).agent).toBe("zcode");
  expect(readHookEvent("grok", { hookEventName: "stop", sessionId: "s1" }, {}).agent).toBe("grok");
});

it("accounts for every built-in service with an implementation or an unsupported reason", () => {
  expect(Object.keys(unsupported).toSorted()).toEqual(ids);
  for (const id of ids) {
    for (const service of services) {
      const reason = unsupported[id as BuiltinCodingAgentId][service];
      if (tables[service][id] === undefined) {
        expect(reason, `${id}/${service}`).toEqual(expect.stringMatching(/\S/));
      } else {
        expect(reason, `${id}/${service}`).toBeUndefined();
      }
    }
  }
});

it("exports builtinProviders with the same ids and services as the individual tables", () => {
  expect(builtinProviders.map((provider) => provider.id).toSorted()).toEqual(ids);
  for (const service of services) {
    expect(Object.keys(tables[service]).every((id) => ids.includes(id))).toBe(true);
    for (const provider of builtinProviders) {
      expect(provider[service], `${provider.id}/${service}`).toBe(tables[service][provider.id]);
    }
  }
});

it("keeps exactly the twenty built-in ids and accepts third-party ids in the public type", () => {
  expectTypeOf<BuiltinCodingAgentId>().toEqualTypeOf<
    | "auggie"
    | "claude-code"
    | "cline"
    | "codex"
    | "copilot"
    | "qwen-code"
    | "cursor"
    | "droid"
    | "dsh"
    | "dim"
    | "gemini-cli"
    | "goose"
    | "grok"
    | "kilo"
    | "kimi"
    | "opencode"
    | "pi"
    | "qoder"
    | "zcode"
    | "amp"
    | "agy"
  >();
  expectTypeOf<"third-party">().toExtend<CodingAgentId>();
  for (const id of ids) {
    expect(isBuiltinCodingAgentId(id), `membership of ${id}`).toBe(true);
  }
  for (const id of ["third-party", "claude", "constructor", "__proto__", "CODEX", " codex "]) {
    expect(isBuiltinCodingAgentId(id), `membership of ${id}`).toBe(false);
  }
});

it("keys every shipped identity by its id", () => {
  for (const [id, identity] of Object.entries(tables.identity)) {
    expect(identity?.id, `identity ${id}`).toBe(id);
  }
});

it.each(["discovery", "hooks", "install", "sessions", "usage", "acp"] as const)(
  "keys every shipped %s implementation by its agent id",
  (service) => {
    for (const [id, implementation] of Object.entries(tables[service])) {
      expect(implementation?.agent, `${id}/${service}`).toBe(id);
    }
  }
);

const partial: Readonly<
  Partial<Record<BuiltinCodingAgentId, Partial<Record<Exclude<keyof Provider, "id">, boolean>>>>
> = {
  dsh: { install: true }
};

const readmeServices = ["discovery", "hooks", "install", "sessions", "usage", "acp"] as const;

it.each(["../README.md", "../../../README.md"])(
  "keeps the support matrix in %s equal to the shipped tables",
  (path) => {
    const section = readFileSync(new URL(path, import.meta.url), "utf8")
      .split("## Built-in support\n")[1]
      ?.split("\n## ")[0];
    const rows = section
      ?.split("\n")
      .filter((line) => line.startsWith("|") && !/^\|[- :|]+\|$/.test(line))
      .map((line) =>
        line
          .split("|")
          .slice(1, -1)
          .map((cell) => cell.trim())
      );
    expect(rows).toEqual([
      ["Agent", ...readmeServices],
      ...ids.map((id) => [
        `${tables.identity[id]!.displayName} (\`${id}\`)`,
        ...readmeServices.map((service) => {
          if (tables[service][id] === undefined) {
            return "—";
          }
          return partial[id as BuiltinCodingAgentId]?.[service] ? "◐" : "✓";
        })
      ])
    ]);
  }
);
