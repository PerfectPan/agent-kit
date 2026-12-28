/**
 * The boundary manifest as oxlint configuration. Every package's `vite.config.ts` passes its shared `lint` block
 * through `withBoundaryLint`, because `pnpm -r run lint` runs `vp lint` in each package and oxlint then reads only
 * that package's `lint` block; `manifest.test.ts` fails when a package under `packages/` does not. Each message starts
 * with the rule id in brackets, such as `[layer]`.
 *
 * - `boundaries/dependencies` (eslint-plugin-boundaries) checks every import of a `src/` file against policies
 *   generated from `boundaries.ts`. Workspace packages are flagged as external modules, so an import by package name
 *   is judged by its specifier, whatever it resolves to; a relative import is judged by the element of the file it
 *   resolves to. The policies are evaluated in order and the last matching one decides, so each group below first
 *   sets the message for what stays forbidden, then allows, then restricts again.
 * - `boundaries/no-unknown-files` reports `src/` files of a package that the manifest does not declare.
 * - `import/no-nodejs-modules` (built in) keeps Node built-ins in the packages that declare `nodeBuiltins`.
 * - `eslint-js/no-restricted-syntax` (oxlint-plugin-eslint) rejects computed dynamic imports, the statements a shell
 *   entry may not contain, non-`.ts` sources under `src/`, and agent markers spelled in contexts.
 *
 * Rules that concern manifests rather than source files (undeclared packages, `package.json` dependencies, entry
 * files) are checked by `manifest.test.ts`. `run-lint-cases.ts` lints the cases of `lint-cases.ts`, violating and
 * allowed ones for every rule.
 */
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { fmt as sharedFmt, lint as sharedLint } from "@perfectpan/lint-config/vite-plus";
import type { DependenciesPolicy, ElementDescriptor } from "eslint-plugin-boundaries";
import { escapeRegExp } from "es-toolkit";
import { defineConfig, type UserConfig } from "vite-plus";
import type { OxlintConfig, OxlintOverride } from "vite-plus/lint";

import { extractAgentMarkers } from "./agent-markers.ts";
import { boundaries } from "./boundaries.ts";
import {
  braces,
  IMPORT_TYPE,
  isShell,
  LAYERS,
  policiesOf,
  type Project,
  typeOf,
  workspaceNamesOf
} from "./policies.ts";
import { pnpmListJson } from "./workspace.ts";

export type { Project };

const ROOT = realpathSync(fileURLToPath(new URL("../..", import.meta.url)));
const MANIFEST = "infra/architecture/boundaries.ts";
const { resolve } = createRequire(import.meta.url);

/** `import("x")` types and `import x = require("x")`, which are not among the plugin's default dependency nodes. */
const ADDITIONAL_DEPENDENCY_NODES = [
  { selector: "TSImportType > Literal", kind: "type", name: IMPORT_TYPE },
  {
    selector: "TSImportEqualsDeclaration[importKind='type'] > TSExternalModuleReference > Literal",
    kind: "type",
    name: "import-equals"
  },
  {
    selector: "TSImportEqualsDeclaration[importKind!='type'] > TSExternalModuleReference > Literal",
    kind: "value",
    name: "import-equals"
  }
];
const SOURCES = ["src/**/*.ts"];
const TESTS = ["src/**/*.{test,spec}.*"];
/** Declaration files get only the source-file rule, which rejects them under `src/`. */
const DECLARATIONS = "src/**/*.d.ts";

/**
 * The workspace projects other than the root, as `pnpm ls -r --depth -1 --json` lists them. pnpm decides membership
 * from the globs in pnpm-workspace.yaml, so a new folder there is covered without registering it. pnpm reports real
 * paths, so `root` must be a real path too.
 */
export function workspaceProjects(root: string): Project[] {
  return (JSON.parse(pnpmListJson(root)) as { name: string; path: string }[])
    .map(({ name, path }) => ({ name, folder: relative(root, path).split("\\").join("/") }))
    .filter(({ folder }) => folder !== "");
}

/** Layer folders first, then the rest of `src/`, then the rest of the package; each file gets the first match. */
function elementsOf(project: Project): ElementDescriptor[] {
  const entries = boundaries.packages[project.name]?.entries;
  const bases = [
    `${project.folder}/src`,
    ...(entries === undefined ? [] : [`${project.folder}/src/${braces(entries)}`])
  ];
  const layers = isShell(project.name)
    ? []
    : LAYERS.flatMap((layer) =>
        bases.map((base) => ({
          type: typeOf(project, layer),
          pattern: layer === "adapters" ? `${base}/domain/*/adapters` : `${base}/${layer}`
        }))
      );
  return [
    ...layers,
    { type: typeOf(project, "src"), pattern: `${project.folder}/src` },
    { type: typeOf(project, "package"), pattern: project.folder }
  ].map((descriptor) => ({ ...descriptor, partialMatch: false, exclusive: true }));
}

/** The boundary rules cover the projects under `packages/`. */
const projects = workspaceProjects(ROOT).filter(({ folder }) => folder.startsWith("packages/"));
const workspaceNames = workspaceNamesOf(projects);

const MARKERS = [
  ...new Set(
    Object.entries(boundaries.packages).flatMap(([name, rule]) => {
      if (rule.providerServices === undefined) {
        return [];
      }
      if (rule.providerFacts === undefined) {
        throw new Error(`${MANIFEST}: ${name} is missing providerFacts`);
      }
      return extractAgentMarkers(rule.providerFacts, readFileSync(join(ROOT, rule.providerFacts), "utf8"));
    })
  )
]
  .map((marker) => escapeRegExp(marker))
  .join("|");
/** A module specifier is a Literal too; the boundary rules judge it instead. */
const MODULE_SPECIFIERS = [
  "ImportDeclaration > Literal",
  "ExportAllDeclaration > Literal",
  "ExportNamedDeclaration > Literal",
  "ImportExpression > Literal",
  "TSImportType > Literal",
  "TSExternalModuleReference > Literal"
].join(", ");
const AGENT_MARKER_MESSAGE = `[agent-marker] this value names one agent, and agent knowledge belongs in providers (markers from their facts.ts)`;

/** A rule entry at error level with the given options. */
const error = (...options: unknown[]): ["error", ...unknown[]] => ["error", ...options];

const syntax = {
  dynamicImport: {
    selector: "ImportExpression[source.type!='Literal']",
    message:
      "[dynamic-import] dynamic import() needs a string literal specifier so that the import graph can be checked"
  },
  shellEntry: [
    { selector: "ExportAllDeclaration", message: "[shell-entry] list re-exported names instead of export *" }
  ],
  // A string literal or literal type whose whole value is a marker, and a piece of a template literal's static text
  // (each part between expressions, split on `/`) that is one. Comments are not nodes, so they are never reported.
  agentMarker: [
    { selector: `Literal[value=/^(?:${MARKERS})$/]:not(${MODULE_SPECIFIERS})`, message: AGENT_MARKER_MESSAGE },
    {
      selector: `TemplateElement[value.cooked=/(?:^|\\/)(?:${MARKERS})(?:\\/|$)/]:not(ImportExpression > TemplateLiteral > TemplateElement)`,
      message: AGENT_MARKER_MESSAGE
    }
  ],
  sourceFile: {
    selector: "Program",
    message:
      "[source-file] only .ts sources belong under src/; declaration and JavaScript files bypass the import check"
  }
};

interface BoundaryLint {
  readonly jsPlugins: NonNullable<OxlintConfig["jsPlugins"]>;
  readonly settings: NonNullable<OxlintConfig["settings"]>;
  readonly overrides: NonNullable<OxlintConfig["overrides"]>;
}

/** The plugins, settings and overrides that apply the boundary rules to the package in the repository-relative `folder`. */
export function boundaryLintOf(folder: string): BoundaryLint {
  const manifest = JSON.parse(readFileSync(`${ROOT}/${folder}/package.json`, "utf8")) as { name: string };
  const project = { name: manifest.name, folder };
  const rule = boundaries.packages[project.name];
  const base = isShell(project.name) ? [syntax.dynamicImport, ...syntax.shellEntry] : [syntax.dynamicImport];
  const policies: DependenciesPolicy[] = policiesOf(project, workspaceNames);
  const sourceRules: OxlintOverride["rules"] = {
    "boundaries/dependencies": error({
      default: "disallow",
      checkAllOrigins: true,
      checkUnknownLocals: true,
      checkInternals: true,
      policies
    }),
    "boundaries/no-unknown-files": "error",
    "eslint-js/no-restricted-syntax": error(...base)
  };
  if (rule?.nodeBuiltins !== true) {
    sourceRules["import/no-nodejs-modules"] = "error";
  }
  const overrides: OxlintOverride[] = [
    {
      files: SOURCES,
      excludeFiles: [...TESTS, DECLARATIONS],
      // A package may replace the top-level plugin list; the Node boundary rule still needs its built-in plugin.
      plugins: ["import"],
      rules: sourceRules
    },
    ...(!boundaries.agentMarkers.packages.includes(project.name)
      ? []
      : [
          {
            files: SOURCES,
            excludeFiles: [...TESTS, DECLARATIONS],
            rules: { "eslint-js/no-restricted-syntax": error(...base, ...syntax.agentMarker) }
          }
        ]),
    ...(rule?.kind !== "technical"
      ? []
      : [
          {
            files: SOURCES,
            excludeFiles: [
              ...TESTS,
              DECLARATIONS,
              "src/lib/**/*.ts",
              "src/infra/**/*.ts",
              "src/public.ts",
              ...(rule.spi ? ["src/spi.ts"] : [])
            ],
            rules: {
              "eslint-js/no-restricted-syntax": error(
                ...base,
                ...(boundaries.agentMarkers.packages.includes(project.name) ? syntax.agentMarker : []),
                {
                  selector: "Program",
                  message: `[context-kind] ${project.name} is a technical context (lib/ and infra/ only; see ${MANIFEST})`
                }
              )
            }
          }
        ]),
    {
      files: ["src/**/*.{d.ts,js,jsx,mjs,cjs,mts,cts,tsx}"],
      excludeFiles: TESTS,
      rules: { "eslint-js/no-restricted-syntax": error(syntax.sourceFile) }
    }
  ];
  return {
    jsPlugins: [
      { name: "boundaries", specifier: resolve("eslint-plugin-boundaries") },
      { name: "eslint-js", specifier: resolve("oxlint-plugin-eslint") }
    ],
    settings: {
      "boundaries/root-path": ROOT,
      "boundaries/elements": projects
        .filter(({ name }) => isShell(name) || boundaries.packages[name] !== undefined)
        .flatMap(elementsOf),
      "boundaries/files": projects.map(({ folder }) => ({
        category: "effect-entry",
        pattern: `${folder}/src${boundaries.effect.workspaceEntry}.ts`
      })),
      "boundaries/flag-as-external": { customSourcePatterns: workspaceNames.flatMap((name) => [name, `${name}/**`]) },
      "boundaries/additional-dependency-nodes": ADDITIONAL_DEPENDENCY_NODES,
      "boundaries/legacy-templates": false,
      "import/resolver": { typescript: { alwaysTryTypes: true } }
    },
    overrides
  };
}

// `@effect/vitest` test blocks that oxlint's standalone-expect rule does not recognize by default.
const EFFECT_TEST_BLOCKS = ["it.effect", "it.effect.each", "it.live"];

/**
 * Adds the boundary rules and `@effect/vitest` test-block allowlist to a package's lint block;
 * `configUrl` is the `import.meta.url` of its `vite.config.ts`.
 */
export function withBoundaryLint(lint: OxlintConfig, configUrl: string): OxlintConfig {
  const folder = relative(ROOT, realpathSync(dirname(fileURLToPath(configUrl))))
    .split("\\")
    .join("/");
  const boundary = boundaryLintOf(folder);
  return {
    ...lint,
    rules: {
      "vitest/no-standalone-expect": ["error", { additionalTestBlockFunctions: EFFECT_TEST_BLOCKS }],
      ...lint.rules
    },
    jsPlugins: [...(lint.jsPlugins ?? []), ...boundary.jsPlugins],
    settings: { ...lint.settings, ...boundary.settings },
    overrides: [...(lint.overrides ?? []), ...boundary.overrides]
  };
}

/** Shared `vite.config.ts` factory for workspace packages under `packages/`. */
export function packageViteConfig(
  configUrl: string,
  options: {
    readonly ignoreFixtures?: boolean;
    readonly testTimeout?: number;
    readonly windowsTestTimeout?: number;
  } = {}
): UserConfig {
  const config: UserConfig = {
    fmt: options.ignoreFixtures
      ? { ...sharedFmt, ignorePatterns: [...sharedFmt.ignorePatterns, "test/fixtures/**"] }
      : sharedFmt,
    lint: withBoundaryLint(sharedLint, configUrl)
  };
  const timeout =
    process.platform === "win32"
      ? (options.windowsTestTimeout ?? options.testTimeout)
      : (options.testTimeout ?? (options.windowsTestTimeout !== undefined ? 5_000 : undefined));
  if (timeout !== undefined) {
    config.test = { testTimeout: timeout };
  }
  return defineConfig(config);
}

/** Reads `package.json` `exports` beside `configUrl` into a pack entry map, skipping `./package.json`. */
export function exportEntriesFromManifest(
  configUrl: string,
  toSource: (subpath: string) => string
): { readonly version: string; readonly entry: Record<string, string> } {
  const manifest = JSON.parse(readFileSync(new URL("package.json", configUrl), "utf8")) as {
    version: string;
    exports: Record<string, unknown>;
  };
  return {
    version: manifest.version,
    entry: Object.fromEntries(
      Object.keys(manifest.exports)
        .filter((subpath) => subpath !== "./package.json")
        .map((subpath) => [subpath.slice(2), toSource(subpath.slice(2))])
    )
  };
}
