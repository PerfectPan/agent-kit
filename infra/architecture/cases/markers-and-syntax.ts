import { allowed, fresh, rejects, type Case } from "./builders.ts";

const PLATFORM = "@rivus/agent-kit-platform";
const CATALOG = "@rivus/agent-kit-catalog";
const SESSIONS = "@rivus/agent-kit-sessions";
const TESTING = "@rivus/agent-kit-testing";

export const markerAndSyntaxCases: Case[] = [
  // the agent-marker rule
  rejects(
    "agent marker: a string literal",
    "sessions",
    fresh("src/application/x"),
    `export const id = "codex";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: a home directory",
    "discovery",
    fresh("src/application/x"),
    `export const dir = ".claude";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: an environment variable",
    "acp",
    fresh("src/application/x"),
    `export const name = "CLAUDE_CONFIG_DIR";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: a literal type",
    "harness",
    fresh("src/domain/lifecycle/x"),
    `export type Host = "grok";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: an environment variable as a literal type",
    "cost",
    fresh("src/domain/pricing/x"),
    `export type Variable = "CURSOR_VERSION";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: a template literal",
    "sessions",
    fresh("src/application/x"),
    "export const id = `claude-code`;",
    "agent-marker"
  ),
  rejects(
    "agent marker: a path segment of a template literal",
    "discovery",
    fresh("src/application/x"),
    'const home = "/virtual/home";\nexport const settings = `${home}/.claude/settings.json`;',
    "agent-marker"
  ),
  rejects(
    "agent marker: a segment between expressions",
    "catalog",
    fresh("src/domain/x"),
    "const n = 1;\nexport const id = `${n}/pi/${n}`;",
    "agent-marker"
  ),
  allowed(
    "agent marker: comments",
    "sessions",
    fresh("src/application/x"),
    `// codex, "claude-code" and \`pi\` in a comment\n/** "cursor", ".claude" */\nexport const n = 1;`
  ),
  allowed(
    "agent marker: a substring of a longer string",
    "sessions",
    fresh("src/application/x"),
    `export const id = "codex-cli";\nexport const reason = "invalid-cursor";\nexport const settings = "~/.claude/settings.json";`
  ),
  allowed(
    "agent marker: template segments that only contain a marker",
    "sessions",
    fresh("src/application/x"),
    "const n = 1;\nexport const id = `${n}/codex-cli/${n}-pi/.claude-x`;"
  ),
  rejects(
    "agent marker: a static part of a template literal next to an expression",
    "acp",
    fresh("src/application/x"),
    "const n = 1;\nexport const id = `${n}codex`;",
    "agent-marker"
  ),
  rejects(
    "agent marker: an import specifier is left to the boundary rules",
    "sessions",
    fresh("src/application/x"),
    `export * from "codex";`,
    "external-dependency"
  ),
  rejects(
    "agent marker: an import() specifier is left to the boundary rules",
    "harness",
    fresh("src/application/x"),
    `export const loaded = await import("pi");`,
    "external-dependency"
  ),
  rejects(
    "agent marker: an import() template specifier is left to the boundary and dynamic-import rules",
    "harness",
    fresh("src/application/x"),
    "export const loaded = await import(`pi`);",
    "dynamic-import",
    "external-dependency"
  ),
  rejects(
    "agent marker: an import() type specifier is left to the boundary rules",
    "cost",
    fresh("src/domain/pricing/x"),
    `export type C = typeof import("cursor");`,
    "external-dependency"
  ),
  rejects(
    "agent marker: a domain adapters folder",
    "sessions",
    fresh("src/domain/session/adapters/x"),
    `export const id = "codex";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: catalog's adapters folder",
    "catalog",
    fresh("src/domain/coding-agent/adapters/x"),
    `export const id = "cursor";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: sessions session-adapters",
    "sessions",
    fresh("src/application/services/session-adapters/x"),
    `export const id = "codex";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: sessions usage-decoders",
    "sessions",
    fresh("src/application/services/usage-decoders/x"),
    `export const id = "gemini-cli";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: no host-sniffing exemption",
    "harness",
    "src/domain/lifecycle/services/sniff-source.ts",
    `export const caseHost = "opencode";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: catalog's id unions",
    "catalog",
    "src/domain/coding-agent/value-objects/coding-agent-id.ts",
    `export type CaseId = "pi";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: lifecycle services",
    "harness",
    fresh("src/domain/lifecycle/services/x"),
    `export const host = "grok";`,
    "agent-marker"
  ),
  rejects(
    "agent marker: discovery session services",
    "discovery",
    fresh("src/application/services/session-adapters/x"),
    `export const id = "codex";`,
    "agent-marker"
  ),
  allowed(
    "agent marker: a test file",
    "sessions",
    "src/application/use-cases/scan-usage.test.ts",
    `export const id = "codex";`
  ),
  allowed(
    "agent marker: a package outside the six contexts",
    "testing",
    fresh("src/x"),
    `export const agents = ["claude-code"];`
  ),

  // import forms beyond import/export declarations
  rejects(
    "an import() type of an undeclared package",
    "sessions",
    fresh("src/application/x"),
    `export type T = typeof import("${TESTING}/public");`,
    "package-dependency"
  ),
  rejects(
    "an import() type of the Platform in domain/",
    "sessions",
    fresh("src/domain/x"),
    `export type P = import("${PLATFORM}/public").Platform;`,
    "layer"
  ),
  rejects(
    "an import() type of a Node built-in",
    "sessions",
    fresh("src/application/x"),
    `export type R = import("node:stream").Readable;`,
    "node-builtin"
  ),
  allowed(
    "an import() type from a declared package in domain/",
    "cost",
    fresh("src/domain/pricing/x"),
    `export type U = import("${SESSIONS}/public").UsageRecord;`
  ),
  allowed(
    "platform-node: an import() type of a prefix-only built-in",
    "platform-node",
    fresh("src/x"),
    `export type S = typeof import("node:sqlite");`
  ),
  rejects(
    "an import() type of a prefix-only built-in",
    "sessions",
    fresh("src/application/x"),
    `export type S = typeof import("node:sqlite");`,
    "node-builtin"
  ),
  rejects(
    "an import of a prefix-only built-in",
    "sessions",
    fresh("src/application/x"),
    `export { DatabaseSync } from "node:sqlite";`,
    "node-builtin"
  ),
  rejects(
    "import = require() of an undeclared package",
    "sessions",
    fresh("src/application/x"),
    `import t = require("${TESTING}/public");\nexport const m = t;`,
    "package-dependency"
  ),

  rejects(
    "a sibling importing a bare package",
    "sessions",
    fresh("src/application/x"),
    `export { ok } from "${CATALOG}";`,
    "deep-import"
  ),
  rejects(
    "an import of a concept directory",
    "sessions",
    fresh("src/application/x"),
    `export type { SessionHead } from "../domain/session";`,
    "unresolved"
  ),
  rejects(
    "an import of a removed concept index",
    "sessions",
    fresh("src/application/x"),
    `export type { SessionHead } from "../domain/session/index.js";`,
    "unresolved"
  ),

  // resolution
  rejects(
    "a relative import that resolves to no file",
    "sessions",
    fresh("src/application/x"),
    `export * from "./does-not-exist.js";`,
    "unresolved"
  ),
  rejects(
    "a misspelled workspace package",
    "sessions",
    fresh("src/application/x"),
    `export * from "@rivus/agent-kit-catalgo";`,
    "external-dependency"
  ),
  rejects(
    "a .tsx file under src/",
    "sessions",
    fresh("src/application/x", "tsx"),
    "export const x = 1;",
    "source-file"
  ),
  rejects("a syntax error", "sessions", fresh("src/application/x"), "export const = ;", "parse")
];
