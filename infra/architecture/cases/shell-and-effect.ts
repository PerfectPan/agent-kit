import { allowed, fresh, rejects, type Case } from "./builders.ts";

const PLATFORM = "@rivus/agent-kit-platform";
const CATALOG = "@rivus/agent-kit-catalog";
const SHELL = "@rivus/agent-kit";
const COLLAB = "@rivus/agent-kit-collab";

export const shellAndEffectCases: Case[] = [
  // Effect entries
  rejects(
    "Effect in the plain Platform port",
    "platform",
    fresh("src/x"),
    `export type { Effect } from "effect/Effect";`,
    "pinned"
  ),
  rejects(
    "Effect in the plain Node platform",
    "platform-node",
    fresh("src/x"),
    `export * as Layer from "effect/Layer";`,
    "pinned"
  ),
  rejects(
    "a sibling's Effect entry in a plain package",
    "sessions",
    fresh("src/application/x"),
    `export { PlatformService } from "${PLATFORM}/effect";`,
    "package-dependency",
    "pinned"
  ),
  rejects(
    "a sibling's Effect entry in an Effect context's domain/",
    "harness",
    fresh("src/domain/lifecycle/x"),
    `export type { PlatformService } from "${PLATFORM}/effect";`,
    "layer",
    "pinned"
  ),
  rejects(
    "the shell's Effect entry of a sibling",
    "harness",
    fresh("src/application/x"),
    `export { PlatformService } from "${PLATFORM}/public/effect";`,
    "package-dependency"
  ),
  rejects(
    "a plain public entry re-exporting the package's Effect entry",
    "platform",
    "src/public.ts",
    `export { PlatformService as CaseService } from "./effect.js";`,
    "layer"
  ),
  rejects(
    "a plain sibling helper re-exporting it",
    "platform",
    fresh("src/x"),
    `export * as CaseEffect from "./effect";`,
    "layer"
  ),
  rejects(
    "a plain module importing its types",
    "platform",
    fresh("src/x"),
    `import type { PlatformService } from "./effect.ts";\nexport type S = PlatformService;`,
    "layer"
  ),
  rejects(
    "the Node platform importing its Layer",
    "platform-node",
    fresh("src/x"),
    `export { NodePlatformLive } from "./effect.js";`,
    "layer"
  ),

  // collab
  rejects(
    "collab: Platform types in its domain/",
    "agent-kit-collab",
    fresh("src/lease/domain/lease/x"),
    `export type { Platform } from "${SHELL}/platform";`,
    "layer"
  ),
  rejects(
    "collab: the Platform service in the plain process lock",
    "agent-kit-collab",
    fresh("src/process-lock/application/x"),
    `export { PlatformService } from "${SHELL}/platform/effect";`,
    "pinned"
  ),
  rejects(
    "collab: Effect in the plain process lock",
    "agent-kit-collab",
    fresh("src/process-lock/application/x"),
    `export * as Effect from "effect";`,
    "pinned"
  ),
  rejects(
    "collab: an agent-kit entry outside publicImports",
    "agent-kit-collab",
    fresh("src/lease/infra/adapters/x"),
    `export { createNodePlatform } from "${SHELL}/node";`,
    "package-dependency"
  ),
  rejects(
    "collab: agent-kit's internal packages",
    "agent-kit-collab",
    fresh("src/lease/application/x"),
    `export { ok } from "${CATALOG}/public";`,
    "package-dependency"
  ),
  rejects(
    "collab: a layer violation inside an entry folder",
    "agent-kit-collab",
    fresh("src/lease/domain/lease/x"),
    `export type * from "../../application/ports.js";`,
    "layer"
  ),
  rejects(
    "collab: a Node built-in",
    "agent-kit-collab",
    fresh("src/process-lock/application/x"),
    `export { open } from "node:fs/promises";`,
    "node-builtin"
  ),
  rejects(
    "shell: re-export of collab",
    "agent-kit",
    fresh("src/x"),
    `export { acquireProcessLock } from "${COLLAB}/public";`,
    "package-dependency"
  ),
  rejects(
    "other packages: a shell entry",
    "sessions",
    fresh("src/application/x"),
    `export { ok } from "${SHELL}/catalog";`,
    "package-dependency"
  ),

  // source files, external-only-in, tests-only, shell entries
  rejects(
    "a declaration file under src/",
    "sessions",
    fresh("src/domain/x", "d.ts"),
    `export * from "../application/spi.js";`,
    "source-file"
  ),
  rejects(
    "a JavaScript file under src/",
    "sessions",
    fresh("src/domain/x", "js"),
    `export * from "../application/spi.js";`,
    "source-file"
  ),
  rejects(
    "an .mts file under src/",
    "sessions",
    fresh("src/application/x", "mts"),
    `export * from "./spi.js";`,
    "source-file"
  ),
  rejects(
    "acp: the SDK outside wire.ts",
    "acp",
    fresh("src/application/x"),
    `export * as acp from "@agentclientprotocol/sdk/unstable";`,
    "pinned"
  ),
  rejects(
    "acp: the SDK in infra",
    "acp",
    fresh("src/infra/repository/x"),
    `export * as acp from "@agentclientprotocol/sdk/unstable";`,
    "pinned"
  ),
  rejects(
    "acp: a tests-only dependency",
    "acp",
    fresh("src/application/x"),
    `export { createNodePlatform } from "@rivus/agent-kit-platform-node/public";`,
    "package-dependency"
  ),
  rejects(
    "harness: a tests-only dependency",
    "harness",
    fresh("src/application/x"),
    `export { createNodePlatform } from "@rivus/agent-kit-platform-node/public";`,
    "package-dependency"
  ),
  rejects(
    "shell entry: re-export from a non-public entry",
    "agent-kit",
    fresh("src/x"),
    `export { readHookEvent } from "@rivus/agent-kit-harness/events";`,
    "deep-import"
  ),
  rejects("shell entry: export *", "agent-kit", fresh("src/x"), `export * from "${PLATFORM}/public";`, "entry-export"),
  rejects(
    "shell entry: a re-export from a bare package",
    "agent-kit",
    fresh("src/x"),
    `export { splitLines } from "${PLATFORM}";`,
    "deep-import"
  ),
  rejects(
    "shell entry: a re-export from a non-workspace package",
    "agent-kit",
    fresh("src/x"),
    `export { z } from "zod/mini";`,
    "external-dependency"
  ),
  allowed(
    "shell entry: binding code",
    "agent-kit",
    fresh("src/x"),
    `import { splitLines } from "${PLATFORM}/public";\nexport const split = splitLines;`
  ),

  allowed(
    "shell: declared hooks binding",
    "agent-kit",
    "src/harness/events.ts",
    'export { hooksTable as hookTableProbe } from "../providers/hooks.js";'
  ),
  rejects(
    "shell: hooks entry cannot load all providers",
    "agent-kit",
    "src/harness/events.ts",
    'export { builtinProviders as allProvidersProbe } from "../providers/builtin.js";',
    "layer"
  ),
  rejects(
    "shell: undeclared local import",
    "agent-kit",
    fresh("src/x"),
    'export { hooksTable } from "./providers/hooks.js";',
    "layer"
  ),

  allowed(
    "agent marker: generic values and plain file names",
    "sessions",
    fresh("src/application/x"),
    'export const generic = ["invalid-cursor", "api", "settings.json", "auth.json", "agent", "share"];'
  ),
  rejects(
    "agent marker: a provider alias",
    "catalog",
    fresh("src/domain/x"),
    'export const alias = "claude";',
    "agent-marker"
  ),
  allowed(
    "agent marker: standard home environment name",
    "catalog",
    fresh("src/domain/x"),
    'export const home = "XDG_DATA_HOME";'
  )
];
