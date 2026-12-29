/**
 * Lints the cases of `cases/suite.ts` through `@perfectpan/lint-config/boundaries`'s shared `createCaseRunner` and
 * checks that each reports exactly the expected rule ids. Run with `node run-lint-cases.ts` (this package's `test`
 * script does); it exits non-zero when a case fails.
 */
import { cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createCaseRunner, type Case, type CaseDiagnostic, type CaseResult } from "@perfectpan/lint-config/boundaries";

import { allowed, rejects } from "./cases/builders.ts";
import { cases } from "./cases/suite.ts";

const ROOT = realpathSync(fileURLToPath(new URL("../..", import.meta.url)));

/** A synthetic peer provider exists only in the fixture copy for SPI and inter-provider boundary cases. */
function addSyntheticProvider(copy: string, slim: boolean): void {
  const id = slim ? "slim-probe" : "spi-probe";
  const folder = join(copy, "packages/providers", id);
  const name = `@rivus/agent-kit-provider-${id}`;
  const contexts = ["catalog", "discovery", "sessions", "harness", "acp"].map(
    (context) => `@rivus/agent-kit-${context}`
  );
  const siblingDependencies = [
    "@rivus/agent-kit-platform",
    "@rivus/agent-kit-platform-node",
    "@rivus/agent-kit-testing"
  ];
  mkdirSync(join(folder, "src"), { recursive: true });
  writeFileSync(
    join(folder, "package.json"),
    JSON.stringify({
      name,
      type: "module",
      dependencies: Object.fromEntries([...contexts, ...siblingDependencies].map((dep) => [dep, "workspace:*"]))
    })
  );
  writeFileSync(join(folder, "src/identity.ts"), "export const probeIdentity = true;\n");
  writeFileSync(join(folder, "src/facts.ts"), `export const agentMarkers = ["${id}"];\n`);
  cpSync(join(copy, "packages/catalog/tsconfig.json"), join(folder, "tsconfig.json"));
  writeFileSync(
    join(folder, "vite.config.ts"),
    readFileSync(join(copy, "packages/catalog/vite.config.ts"), "utf8").replace("../../infra/", "../../../infra/")
  );
  symlinkSync(join(ROOT, "packages/agent-kit/node_modules"), join(folder, "node_modules"));

  const spiDeps = contexts
    .filter((context) => !slim || context !== "@rivus/agent-kit-harness")
    .map((context) => ({
      package: context,
      subpaths: ["spi"],
      ...(context === "@rivus/agent-kit-acp" ? { kind: "type" as const } : {})
    }));
  const rule = {
    folder: `packages/providers/${id}`,
    external: [],
    dependsOn: [...siblingDependencies.map((dep) => ({ package: dep, subpaths: ["public"] })), ...spiDeps],
    contexts: slim ? {} : { main: { kind: "context", directory: ".", dependsOn: [] } },
    ...(slim ? { areas: "PROVIDER_AREAS_REF" } : {})
  };
  const ruleJson = JSON.stringify(rule).replace(`"PROVIDER_AREAS_REF"`, "PROVIDER_AREAS");
  const manifest = join(copy, "infra/architecture/boundaries.ts");
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf8").replace("  packages: {", `  packages: {\n    "${name}": ${ruleJson},`)
  );
}

/** Set up synthetic fixtures, an undeclared package, a nested provider, and a dynamic provider marker in the copy. */
function prepareMainCopy(copy: string): void {
  // Context adapter targets must resolve even after the last agent implementation moves out.
  const adapters = join(copy, "packages/sessions/src/domain/session/adapters/probe");
  mkdirSync(adapters, { recursive: true });
  for (const name of ["layout", "preview"]) {
    writeFileSync(join(adapters, `${name}.ts`), "export const probe = true;\n");
  }

  addSyntheticProvider(copy, false);
  addSyntheticProvider(copy, true);

  // Added provider fact must reach the context agent-marker rule without updating infrastructure.
  const piFacts = join(copy, "packages/providers/pi/src/facts.ts");
  writeFileSync(
    piFacts,
    readFileSync(piFacts, "utf8").replace(
      "export const agentMarkers: readonly string[] = [",
      `export const agentMarkers: readonly string[] = ["PROVIDER_MARKER_PROBE",`
    )
  );

  // Undeclared package directory under packages/.
  const stray = join(copy, "packages/stray");
  mkdirSync(join(stray, "src"), { recursive: true });
  writeFileSync(join(stray, "package.json"), JSON.stringify({ name: "@rivus/agent-kit-stray", type: "module" }));
  for (const file of ["tsconfig.json", "vite.config.ts"]) {
    cpSync(join(copy, "packages/catalog", file), join(stray, file));
  }
  symlinkSync(join(ROOT, "packages/catalog/node_modules"), join(stray, "node_modules"));

  // Nested provider directory with local effect.ts isolation and domain imports.
  const nestedFolder = join(copy, "packages/providers/probe");
  cpSync(join(copy, "packages/catalog"), nestedFolder, {
    recursive: true,
    filter: (src) => basename(src) !== "node_modules"
  });
  writeFileSync(
    join(nestedFolder, "package.json"),
    JSON.stringify({ name: "@rivus/agent-kit-provider-probe", type: "module" })
  );
  writeFileSync(
    join(nestedFolder, "vite.config.ts"),
    readFileSync(join(nestedFolder, "vite.config.ts"), "utf8").replace("../../infra/", "../../../infra/")
  );
  writeFileSync(join(nestedFolder, "src/effect.ts"), "export const providerEffect = 1;\n");
  symlinkSync(join(ROOT, "packages/catalog/node_modules"), join(nestedFolder, "node_modules"));
  const manifest = join(copy, "infra/architecture/boundaries.ts");
  const nestedRule = {
    folder: "packages/providers/probe",
    external: [],
    dependsOn: [],
    contexts: { main: { kind: "context", directory: ".", dependsOn: [] } },
    areas: {
      effect: { path: "src/effect.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false }
    }
  };
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf8").replace(
      "  packages: {",
      `  packages: {\n    "@rivus/agent-kit-provider-probe": ${JSON.stringify(nestedRule)},`
    )
  );
}

/** The generated override must enable the Node boundary rule even when the top-level plugins list omits import. */
function prepareRestrictedPluginsCopy(copy: string): void {
  const config = join(copy, "packages/sessions/vite.config.ts");
  const restricted = [
    'import { fmt, lint } from "@perfectpan/lint-config/vite-plus";',
    'import { defineConfig } from "vite-plus";',
    'import { withBoundaryLint } from "../../infra/architecture/lint.ts";',
    'export default defineConfig({ fmt, lint: { ...withBoundaryLint(lint, import.meta.url), plugins: ["typescript"] } });'
  ].join("\n");
  writeFileSync(config, `${restricted}\n`);
}

function lineOf(diagnostic: CaseDiagnostic): string {
  return `${diagnostic.filename}: ${diagnostic.code ?? ""}: ${diagnostic.message}`;
}

function reportResult(result: CaseResult): boolean {
  const { case: entry, reported, passed, diagnostics } = result;
  console.log(
    `${passed ? "PASS" : "FAIL"} | ${entry.name} | ${entry.pkg}/${entry.path} | expected [${entry.expected.join(",")}] got [${reported.join(",")}] | ${diagnostics[0] ? lineOf(diagnostics[0]) : ""}`
  );
  if (!passed) {
    console.log(diagnostics.map(lineOf).join("\n"));
  }
  return passed;
}

const extraMainCases: Case[] = [
  rejects(
    "agent marker: added provider fact",
    "catalog",
    "src/marker-probe.ts",
    'export const marker = "PROVIDER_MARKER_PROBE";',
    "agent-marker"
  ),
  rejects("an undeclared package directory", "stray", "src/index.ts", "export const stray = 1;", "undeclared-source"),
  rejects(
    "provider plain entry: local Effect entry",
    "providers/probe",
    "src/plain.ts",
    'export { providerEffect } from "./effect.js";',
    "layer"
  ),
  allowed(
    "provider plain entry: local plain entry",
    "providers/probe",
    "src/allowed.ts",
    'export { ok } from "./domain/result/value-objects/result.js";'
  )
];

const restrictedCases: Case[] = [
  rejects(
    "typescript-only top-level plugins: Node builtin",
    "sessions",
    "src/plugin-node.ts",
    'export { readFile } from "node:fs/promises";',
    "node-builtin"
  ),
  allowed(
    "typescript-only top-level plugins: allowed import",
    "sessions",
    "src/plugin-plain.ts",
    'export { ok } from "@rivus/agent-kit-catalog/public";'
  )
];

const started = performance.now();
let failures = 0;

const mainRunner = createCaseRunner({ root: ROOT, perPackage: true, prepare: prepareMainCopy });
const restrictedRunner = createCaseRunner({ root: ROOT, perPackage: true, prepare: prepareRestrictedPluginsCopy });

try {
  const mainResults = await mainRunner.run([...cases, ...extraMainCases]);
  for (const result of mainResults) {
    if (!reportResult(result)) {
      failures += 1;
    }
  }
  const restrictedResults = await restrictedRunner.run(restrictedCases);
  for (const result of restrictedResults) {
    if (!reportResult(result)) {
      failures += 1;
    }
  }
} finally {
  mainRunner.close();
  restrictedRunner.close();
}

const total = cases.length + extraMainCases.length + restrictedCases.length;
const seconds = ((performance.now() - started) / 1000).toFixed(1);
console.log(`${total} cases, ${failures} failed, ${seconds} s`);
process.exitCode = failures === 0 ? 0 : 1;
