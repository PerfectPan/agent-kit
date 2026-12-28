/**
 * Architecture boundary manifest: which package may import which, and what each layer or area inside a package may
 * import. `lint.ts` turns it into the `vp lint` rules of every `packages/<name>/src` file via
 * `@perfectpan/lint-config/boundaries`, and `manifest.test.ts` checks the package manifests against it.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { BoundaryManifest } from "@perfectpan/lint-config/boundaries";

import { KINDS, LAYERS, SHELL_DEPENDS_ON, SHELL_EXPORTS, SHELL_IMPORTS } from "./manifest/layers.ts";
import {
  ACP,
  AGY,
  AMP,
  AUGGIE,
  CATALOG,
  CLAUDE_CODE,
  CLINE,
  CODEX,
  COLLAB,
  COPILOT,
  COST,
  CURSOR,
  DIM,
  DISCOVERY,
  DROID,
  GEMINI_CLI,
  GOOSE,
  GROK,
  HARNESS,
  KILO,
  KIMI,
  OPENCODE,
  PI,
  PLATFORM,
  PLATFORM_NODE,
  PROVIDER_AREAS,
  PROVIDER_SPECS,
  QODER,
  QUOTA,
  QWEN_CODE,
  REDACT,
  SESSIONS,
  SHELL,
  TESTING,
  ZCODE,
  agentMarkersPattern,
  providerPackageRule,
  type ProviderMeta
} from "./manifest/providers.ts";

export interface RepoPackageMeta {
  readonly siblingEntries: readonly string[];
  readonly spi?: true;
  readonly testsOnly?: readonly string[];
  readonly provider?: ProviderMeta;
  readonly collabEntries?: readonly string[];
  readonly shell?: true;
}

const ROOT = realpathSync(fileURLToPath(new URL("../..", import.meta.url)));

const EFFECT_ALLOWED: readonly string[] = [
  "packages/platform/src/effect.ts",
  "packages/platform-node/src/effect.ts",
  "packages/testing/src/effect.ts",
  "packages/harness/src/application/**",
  "packages/harness/src/infra/**",
  "packages/acp/src/application/**",
  "packages/acp/src/infra/**",
  "packages/agent-kit-collab/src/lease/application/**",
  "packages/agent-kit-collab/src/lease/infra/**",
  "packages/agent-kit-collab/src/lanes/application/**",
  "packages/agent-kit-collab/src/lanes/infra/**"
];

const MARKERS = agentMarkersPattern(ROOT);

/** A module specifier is a Literal too; the boundary rules judge it instead. */
const MODULE_SPECIFIERS = [
  "ImportDeclaration > Literal",
  "ExportAllDeclaration > Literal",
  "ExportNamedDeclaration > Literal",
  "ImportExpression > Literal",
  "TSImportType > Literal",
  "TSExternalModuleReference > Literal"
].join(", ");

const CONTEXT_PACKAGE = { main: { kind: "context", directory: ".", dependsOn: [] } } as const;

export const packageMeta: Readonly<Record<string, RepoPackageMeta>> = {
  ...Object.fromEntries(
    Object.entries(PROVIDER_SPECS).map(([name, spec]): [string, RepoPackageMeta] => [
      name,
      {
        siblingEntries: [],
        testsOnly: spec.testsOnly,
        provider: {
          services: spec.services,
          facts: `packages/providers/${spec.folder}/src/facts.ts`
        }
      }
    ])
  ),
  [PLATFORM]: { siblingEntries: ["public", "effect"] },
  [PLATFORM_NODE]: { siblingEntries: ["public"] },
  [CATALOG]: { siblingEntries: ["public"], spi: true },
  [SESSIONS]: { siblingEntries: ["public"], spi: true },
  [DISCOVERY]: { siblingEntries: ["public"], spi: true, testsOnly: [GEMINI_CLI, CODEX] },
  [HARNESS]: {
    siblingEntries: ["public/events"],
    spi: true,
    testsOnly: [PLATFORM_NODE, PI, CURSOR, GEMINI_CLI, OPENCODE, GROK, CLAUDE_CODE, CODEX, ZCODE]
  },
  [COST]: { siblingEntries: ["public"] },
  [QUOTA]: { siblingEntries: ["public"], spi: true, testsOnly: [TESTING] },
  [ACP]: { siblingEntries: [], spi: true, testsOnly: [PLATFORM_NODE] },
  [TESTING]: {
    siblingEntries: ["public"],
    testsOnly: [
      PI,
      CURSOR,
      GEMINI_CLI,
      OPENCODE,
      GROK,
      CLAUDE_CODE,
      CODEX,
      ZCODE,
      KIMI,
      QODER,
      DIM,
      GOOSE,
      AGY,
      COPILOT,
      AMP,
      CLINE,
      KILO,
      QWEN_CODE,
      AUGGIE,
      DROID,
      ACP,
      PLATFORM_NODE
    ]
  },
  [REDACT]: { siblingEntries: [] },
  [COLLAB]: { siblingEntries: [], collabEntries: ["lanes", "lease", "process-lock"] },
  [SHELL]: { siblingEntries: [], shell: true }
};

const effectAreas = (nodeBuiltins: boolean) => ({
  effect: { path: "src/effect.ts", imports: ["src"], external: true, workspace: "any" as const, nodeBuiltins },
  src: { path: "src", imports: ["src"], external: true, workspace: "any" as const, nodeBuiltins }
});

const standardContextPackage = (folder: string) => ({
  folder,
  exports: { public: "value" as const, spi: "value" as const },
  dependsOn: [
    { package: CATALOG, subpaths: ["public"] },
    { package: PLATFORM, subpaths: ["public"] }
  ],
  external: ["zod/mini"],
  contexts: CONTEXT_PACKAGE
});

export const boundaries: BoundaryManifest = {
  root: ROOT,
  manifestPath: "infra/architecture/boundaries.ts",
  packages: {
    ...Object.fromEntries(
      Object.entries(PROVIDER_SPECS).map(([name, spec]) => [name, providerPackageRule(spec, PROVIDER_AREAS)])
    ),
    [PLATFORM]: {
      folder: "packages/platform",
      exports: { public: "value", effect: "value", "public/effect": "value" },
      dependsOn: [],
      external: ["effect", "effect/*"],
      contexts: {},
      areas: effectAreas(false)
    },
    [PLATFORM_NODE]: {
      folder: "packages/platform-node",
      exports: { public: "value", "public/effect": "value" },
      dependsOn: [{ package: PLATFORM, subpaths: ["public", "effect"] }],
      external: ["zod/mini", "effect", "effect/*"],
      contexts: {},
      areas: effectAreas(true)
    },
    [CATALOG]: {
      folder: "packages/catalog",
      exports: { public: "value", spi: "value" },
      dependsOn: [],
      external: [],
      contexts: CONTEXT_PACKAGE
    },
    // zod/mini is the only zod entry the plan allows.
    [SESSIONS]: standardContextPackage("packages/sessions"),
    [DISCOVERY]: standardContextPackage("packages/discovery"),
    // The built `/harness/events` entry imports nothing, which check-dist enforces; `vp pack` bundles zod/mini into the
    // entries that use it. shell-quote reads the first word of a hook command for doctor and stays behind that one module.
    [HARNESS]: {
      folder: "packages/harness",
      exports: {
        public: "value",
        "public/events": "value",
        "public/install": "value",
        "public/+([a-z0-9-])": "value",
        spi: "value"
      },
      dependsOn: [
        { package: CATALOG, subpaths: ["public"] },
        { package: PLATFORM, subpaths: ["public", "effect"] }
      ],
      external: [
        "zod/mini",
        "es-toolkit",
        "jsonc-parser",
        "@decimalturn/toml-patch",
        "shell-quote",
        "effect",
        "effect/*"
      ],
      contexts: CONTEXT_PACKAGE
    },
    // cost is pure computation that takes nothing but types from sessions, in its entry files too.
    [COST]: {
      folder: "packages/cost",
      exports: { public: "value", "public/prices": "value" },
      dependsOn: [
        { package: CATALOG, subpaths: ["public"] },
        { package: SESSIONS, subpaths: ["public"], kind: "type" }
      ],
      external: ["zod/mini"],
      contexts: CONTEXT_PACKAGE
    },
    // quota is plain TS with optional Platform.fetch and process runners; zhipu and deepseek live in the context
    // because they are model-platform billing providers rather than coding agents.
    [QUOTA]: {
      folder: "packages/quota",
      exports: { public: "value", spi: "value" },
      entries: [{ file: "src/public.ts" }, { file: "src/spi.ts" }],
      dependsOn: [
        { package: CATALOG, subpaths: ["public"] },
        { package: PLATFORM, subpaths: ["public"] }
      ],
      external: ["zod/mini"],
      contexts: { main: { kind: "technical", directory: ".", dependsOn: [] } }
    },
    // The ACP SDK is an internal dependency kept behind one module, so no SDK type reaches public.ts.
    [ACP]: {
      folder: "packages/acp",
      exports: { public: "value", "public/profiles": "value", spi: "value" },
      dependsOn: [
        { package: CATALOG, subpaths: ["public"] },
        { package: PLATFORM, subpaths: ["public", "effect"] },
        { package: SESSIONS, subpaths: ["public"] }
      ],
      external: ["zod/mini", "@agentclientprotocol/sdk/unstable", "effect", "effect/*"],
      contexts: CONTEXT_PACKAGE
    },
    // es-toolkit gives the runner-agnostic conformance checks a deep equality without a test framework.
    [TESTING]: {
      folder: "packages/testing",
      exports: { public: "value", "public/effect": "value" },
      dependsOn: [
        { package: PLATFORM, subpaths: ["public"] },
        { package: CATALOG, subpaths: ["public"] },
        { package: SESSIONS, subpaths: ["public"] },
        { package: DISCOVERY, subpaths: ["public"] },
        { package: HARNESS, subpaths: ["public/events", "spi"] },
        { package: COST, subpaths: ["public"] }
      ],
      external: ["es-toolkit", "effect", "effect/*"],
      contexts: {},
      areas: effectAreas(false)
    },
    // A utility module of pure functions; es-toolkit's isPlainObject is its one dependency.
    [REDACT]: {
      folder: "packages/redact",
      exports: { public: "value" },
      dependsOn: [],
      external: ["es-toolkit"],
      contexts: {},
      areas: {
        src: { path: "src", imports: ["src"], external: true, workspace: "any", nodeBuiltins: false }
      }
    },
    // The second published package. It reaches agent-kit only through its public entries, which are peers at
    // runtime, so a process holds one copy of the Platform types and the Result helpers.
    [COLLAB]: {
      folder: "packages/agent-kit-collab",
      exports: { lanes: "value", lease: "value", "process-lock": "value" },
      dependsOn: [{ package: SHELL, subpaths: ["catalog", "platform", "platform/effect"] }],
      external: ["zod/mini", "effect", "effect/*"],
      contexts: { main: { kind: "collab", directory: ".", dependsOn: [] } }
    },
    // Published shell that binds providers and re-exports named public APIs. Its own src/ never imports npm packages
    // (external: false on the area), while package.json lists the runtime dependencies of the bundled internal code.
    [SHELL]: {
      folder: "packages/agent-kit",
      exports: SHELL_EXPORTS,
      dependsOn: SHELL_DEPENDS_ON,
      external: [],
      bundledExternal: [
        "@agentclientprotocol/sdk",
        "@decimalturn/toml-patch",
        "es-toolkit",
        "jsonc-parser",
        "shell-quote",
        "zod"
      ],
      contexts: {},
      areas: {
        src: {
          path: "src",
          imports: [],
          external: false,
          workspace: "any",
          nodeBuiltins: false,
          localImports: SHELL_IMPORTS
        }
      }
    }
  },
  layers: LAYERS,
  kinds: KINDS,
  pinned: {
    effect: EFFECT_ALLOWED,
    "@effect/*": EFFECT_ALLOWED,
    [`${PLATFORM}/effect`]: EFFECT_ALLOWED,
    [`${SHELL}/platform/effect`]: EFFECT_ALLOWED,
    "shell-quote": ["packages/harness/src/application/services/hook-program.ts"],
    "@agentclientprotocol/sdk/unstable": ["packages/acp/src/application/services/wire.ts"]
  },
  syntax: [
    {
      tag: "agent-marker",
      message: "this value names one agent, and agent knowledge belongs in providers (markers from their facts.ts)",
      selectors: [
        `Literal[value=/^(?:${MARKERS})$/]:not(${MODULE_SPECIFIERS})`,
        `TemplateElement[value.cooked=/(?:^|\\/)(?:${MARKERS})(?:\\/|$)/]:not(ImportExpression > TemplateLiteral > TemplateElement)`
      ],
      in: { packages: [CATALOG, DISCOVERY, SESSIONS, HARNESS, ACP, COST, QUOTA] }
    },
    {
      tag: "source-file",
      message: "only .ts sources belong under src/; .tsx files are not allowed in packages/",
      selectors: ["Program"],
      in: { files: ["packages/**/src/**/*.tsx"] }
    },
    {
      tag: "entry-export",
      message: "list re-exported names instead of export *",
      selectors: ["ExportAllDeclaration"],
      in: { packages: [SHELL] }
    },
    {
      tag: "types-only",
      message: `${COST} may only use declaration-level import type / export type from ${SESSIONS}`,
      selectors: [
        "ImportDeclaration[source.value=/^@rivus\\/agent-kit-sessions(?:\\/|$)/][importKind!='type']:has(> ImportSpecifier[importKind='type']):not(:has(> ImportSpecifier[importKind!='type']))",
        "ExportNamedDeclaration[source.value=/^@rivus\\/agent-kit-sessions(?:\\/|$)/][exportKind!='type']:has(> ExportSpecifier[exportKind='type']):not(:has(> ExportSpecifier[exportKind!='type']))"
      ],
      in: { packages: [COST] }
    }
  ]
};
