import { allowed, fresh, type Case } from "./builders.ts";

const PLATFORM = "@rivus/agent-kit-platform";
const CATALOG = "@rivus/agent-kit-catalog";
const SESSIONS = "@rivus/agent-kit-sessions";
const SHELL = "@rivus/agent-kit";

export const allowedCases: Case[] = [
  // allowed imports
  allowed(
    "sessions domain: kernel value and type",
    "sessions",
    fresh("src/domain/session/x"),
    `import { ok } from "${CATALOG}/public";\nimport type { Result } from "${CATALOG}/public";\nexport const a = [ok] as const;\nexport type R = Result<1, 2>;`
  ),
  allowed(
    "sessions domain: same concept",
    "sessions",
    fresh("src/domain/session/x"),
    `export * as head from "./value-objects/session-head.js";`
  ),
  allowed(
    "sessions adapters: domain and kernel",
    "sessions",
    fresh("src/domain/transcript/adapters/probe/x"),
    `export * as s from "../../../session/value-objects/session-head.js";\nexport { ok } from "${CATALOG}/public";`
  ),
  allowed(
    "sessions adapters: another concept's adapters",
    "sessions",
    fresh("src/domain/session/adapters/grok/x"),
    `export * as a from "../../../transcript/adapters/acp-updates.js";`
  ),
  allowed(
    "sessions application: platform and adapters",
    "sessions",
    fresh("src/application/use-cases/x"),
    `export { splitLines } from "${PLATFORM}/public";\nexport * as a from "../../domain/transcript/adapters/acp-updates.js";`
  ),
  allowed(
    "sessions infra: application",
    "sessions",
    fresh("src/infra/repository/x"),
    `export type * from "../../application/spi.js";`
  ),
  allowed(
    "sessions root: application",
    "sessions",
    fresh("src/x"),
    `export * as u from "./application/use-cases/list-sessions.js";`
  ),
  allowed(
    "platform-node: Node built-ins",
    "platform-node",
    fresh("src/x"),
    `export { readFile } from "node:fs/promises";\nexport * from "${PLATFORM}/public";`
  ),
  allowed(
    "sessions adapters: zod/mini",
    "sessions",
    fresh("src/domain/transcript/adapters/probe/x"),
    `export * as z from "zod/mini";`
  ),
  allowed(
    "harness application: es-toolkit",
    "harness",
    fresh("src/application/x"),
    `export { isPlainObject } from "es-toolkit";`
  ),
  allowed(
    "cost domain: type from sessions (legal)",
    "cost",
    fresh("src/domain/pricing/x"),
    `export type { UsageRecord } from "${SESSIONS}/public";`
  ),
  allowed(
    "cost root: export type from sessions",
    "cost",
    fresh("src/x"),
    `export type { UsageRecord } from "${SESSIONS}/public";`
  ),
  allowed("cost root: kernel value", "cost", fresh("src/x"), `export { ok } from "${CATALOG}/public";`),
  allowed(
    "harness application: Effect",
    "harness",
    fresh("src/application/use-cases/x"),
    `export { Effect } from "effect";`
  ),
  allowed("harness infra: Effect", "harness", fresh("src/infra/repository/x"), `export { Effect } from "effect";`),
  allowed(
    "platform-node effect.ts: Platform service and Layer",
    "platform-node",
    "src/effect.ts",
    `export { PlatformService as CaseService } from "${PLATFORM}/effect";\nexport * as CaseLayer from "effect/Layer";`
  ),
  allowed(
    "harness application: sibling Effect entry",
    "harness",
    fresh("src/application/use-cases/x"),
    `export { PlatformService } from "${PLATFORM}/effect";`
  ),
  allowed(
    "collab lease domain: shell catalog value",
    "agent-kit-collab",
    fresh("src/lease/domain/lease/aggregates/x"),
    `export { ok } from "${SHELL}/catalog";`
  ),
  allowed(
    "collab lease domain: catalog type and same concept",
    "agent-kit-collab",
    fresh("src/lease/domain/lease/x"),
    `export type { Result } from "${SHELL}/catalog";\nexport * as l from "./aggregates/lease.js";`
  ),
  allowed(
    "collab lease application: platform Effect entry and Effect",
    "agent-kit-collab",
    fresh("src/lease/application/x"),
    `export { PlatformService } from "${SHELL}/platform/effect";\nexport * as E from "effect/Effect";`
  ),
  allowed(
    "collab lease infra: platform type, zod/mini, other entry's application",
    "agent-kit-collab",
    fresh("src/lease/infra/adapters/x"),
    `export type { Platform } from "${SHELL}/platform";\nexport * as z from "zod/mini";\nexport type * from "../../../process-lock/application/ports.js";`
  ),
  allowed(
    "collab process-lock application: lease domain",
    "agent-kit-collab",
    fresh("src/process-lock/application/x"),
    `export * as l from "../../lease/domain/lease/value-objects/holder.js";`
  ),
  allowed(
    "collab lease entry file: its application",
    "agent-kit-collab",
    fresh("src/lease/x"),
    `export type * from "./application/ports.js";`
  ),
  allowed(
    "shell entry: lighter public entry",
    "agent-kit",
    fresh("src/x"),
    `export { readHookEvent } from "@rivus/agent-kit-harness/public/events";`
  ),
  allowed(
    "acp wire.ts: the SDK behind one module",
    "acp",
    "src/application/services/wire.ts",
    `export * as CaseSdk from "@agentclientprotocol/sdk/unstable";`
  ),
  allowed(
    "acp application: platform",
    "acp",
    fresh("src/application/x"),
    `export { splitLines } from "${PLATFORM}/public";`
  ),
  allowed(
    "dynamic import with a literal",
    "sessions",
    fresh("src/application/x"),
    `export const loaded = await import("./spi.js");`
  )
];
