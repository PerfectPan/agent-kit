import { fresh, rejects, type Case } from "./builders.ts";

const PLATFORM = "@rivus/agent-kit-platform";
const CATALOG = "@rivus/agent-kit-catalog";
const SESSIONS = "@rivus/agent-kit-sessions";
const TESTING = "@rivus/agent-kit-testing";

export const sessionsViolationCases: Case[] = [
  // violations in sessions
  rejects(
    "node:* in a domain file",
    "sessions",
    fresh("src/domain/session/x"),
    `export { readFile } from "node:fs";`,
    "node-builtin"
  ),
  rejects(
    "a bare Node built-in in application/",
    "sessions",
    fresh("src/application/x"),
    `export { join } from "path";`,
    "node-builtin"
  ),
  rejects(
    "Node types in an adapters file",
    "sessions",
    fresh("src/domain/transcript/adapters/probe/x"),
    `export type { Readable } from "node:stream";`,
    "node-builtin"
  ),
  rejects(
    "Effect in an adapters file",
    "sessions",
    fresh("src/domain/session/adapters/probe/x"),
    `export { Effect } from "effect";`,
    "external-dependency",
    "pinned"
  ),
  rejects(
    "Effect in a pure package",
    "sessions",
    fresh("src/application/x"),
    `export { Effect } from "effect";`,
    "external-dependency",
    "pinned"
  ),
  rejects(
    "Effect types in a pure package",
    "sessions",
    fresh("src/domain/x"),
    `export type { Effect } from "effect/Effect";`,
    "external-dependency",
    "pinned"
  ),
  rejects(
    "a deep import into another package's domain/",
    "sessions",
    fresh("src/application/x"),
    `export { id } from "${CATALOG}/src/domain/coding-agent/value-objects/coding-agent-id.js";`,
    "deep-import"
  ),
  rejects(
    "a sibling importing a private source entry",
    "sessions",
    fresh("src/application/x"),
    `export { ok } from "${CATALOG}/src/public.ts";`,
    "deep-import"
  ),
  rejects(
    "a relative import into another package",
    "sessions",
    fresh("src/application/x"),
    `export * as c from "../../../catalog/src/domain/coding-agent/value-objects/coding-agent-id.js";`,
    "relative-escape"
  ),
  rejects(
    "a value import from a non-kernel package in domain/",
    "sessions",
    fresh("src/domain/x"),
    `export { splitLines } from "${PLATFORM}/public";`,
    "layer"
  ),
  rejects(
    "an inline type modifier in domain/",
    "sessions",
    fresh("src/domain/x"),
    `import { type Platform } from "${PLATFORM}/public";\nexport type P = Platform;`,
    "layer"
  ),
  rejects(
    "an adapters file importing application/",
    "sessions",
    fresh("src/domain/transcript/adapters/probe/x"),
    `export type * from "../../../../application/spi.js";`,
    "layer"
  ),
  rejects(
    "an adapters file importing a non-kernel package",
    "sessions",
    fresh("src/domain/transcript/adapters/probe/x"),
    `export type { Platform } from "${PLATFORM}/public";`,
    "layer"
  ),
  rejects(
    "a concept importing its own adapters/",
    "sessions",
    fresh("src/domain/session/x"),
    `export * as c from "./adapters/probe/layout.js";`,
    "layer"
  ),
  rejects(
    "a concept importing another concept's adapters/",
    "sessions",
    fresh("src/domain/transcript/x"),
    `export * as g from "../session/adapters/probe/preview.js";`,
    "layer"
  ),
  rejects(
    "zod/mini at the legacy src/domain/adapters/ path",
    "sessions",
    fresh("src/domain/adapters/x"),
    `export * as z from "zod/mini";`,
    "external-dependency"
  ),
  rejects(
    "domain/ importing the package root",
    "sessions",
    fresh("src/domain/x"),
    `export * as p from "../public.js";`,
    "layer"
  ),
  rejects(
    "an undeclared package dependency",
    "sessions",
    fresh("src/application/x"),
    `export { m } from "${TESTING}/public";`,
    "package-dependency"
  ),
  rejects(
    "an npm package outside the allowlist",
    "sessions",
    fresh("src/application/x"),
    `export { groupBy } from "lodash-es";`,
    "external-dependency"
  ),
  rejects(
    "a computed dynamic import",
    "sessions",
    fresh("src/application/x"),
    `const name = "./ports.js";\nexport const m = await import(name);`,
    "dynamic-import"
  ),
  rejects(
    "Platform types in domain/",
    "sessions",
    fresh("src/domain/x"),
    `import type { Platform } from "${PLATFORM}/public";\nexport type P = Platform;`,
    "layer"
  ),
  rejects(
    "a Platform type re-export in domain/",
    "sessions",
    fresh("src/domain/x"),
    `export type { FileStat } from "${PLATFORM}/public";`,
    "layer"
  ),
  rejects(
    "zod's full entry where only zod/mini is allowed",
    "sessions",
    fresh("src/domain/transcript/adapters/probe/x"),
    `export { z } from "zod";`,
    "external-dependency"
  ),
  rejects(
    "another zod subpath",
    "sessions",
    fresh("src/domain/transcript/adapters/probe/x"),
    `export * as z from "zod/v4/classic";`,
    "external-dependency"
  ),
  rejects(
    "es-toolkit's lodash-compatible layer",
    "sessions",
    fresh("src/application/x"),
    `export { get } from "es-toolkit/compat";`,
    "external-dependency"
  ),
  rejects(
    "a package importing itself by name",
    "sessions",
    fresh("src/application/x"),
    `export * from "${SESSIONS}/public";`,
    "package-dependency"
  ),
  rejects(
    "cost domain: value from sessions",
    "cost",
    fresh("src/domain/pricing/x"),
    `export { decodeUsage } from "${SESSIONS}/public";`,
    "types-only"
  ),
  rejects(
    "cost root: value re-export from sessions",
    "cost",
    fresh("src/x"),
    `export { decodeUsage } from "${SESSIONS}/public";`,
    "types-only"
  ),
  rejects(
    "cost root: export * from sessions",
    "cost",
    fresh("src/x"),
    `export * from "${SESSIONS}/public";`,
    "types-only"
  ),
  rejects(
    "cost root: inline type modifier from sessions",
    "cost",
    fresh("src/x"),
    `import { type UsageRecord } from "${SESSIONS}/public";\nexport type U = UsageRecord;`,
    "types-only"
  ),
  rejects(
    "harness domain: Effect",
    "harness",
    fresh("src/domain/ledger/x"),
    `export { Effect } from "effect";`,
    "external-dependency",
    "pinned"
  ),
  rejects(
    "harness events.ts: Effect",
    "harness",
    "src/events.ts",
    `export { Effect as CaseEffect } from "effect";`,
    "pinned"
  )
];
