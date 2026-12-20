import { existsSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { knip } from '@perfectpan/lint-config/knip';
import type { KnipConfig } from 'knip';

// Packages that publish every subpath from dist/ need their source entry points spelled out:
// pack replaces the exports map with dist paths, so `./subpath` maps back to the source file
// behind it. Subpaths without a source file (./package.json) are skipped.
function sourceEntries(
  directory: string,
  toSource: (subpath: string) => string
): string[] {
  const manifest = JSON.parse(readFileSync(new URL(`./${directory}/package.json`, import.meta.url), 'utf8')) as {
    exports?: Record<string, unknown>;
  };
  return Object.keys(manifest.exports ?? {})
    .map(subpath => (subpath === '.' ? toSource('.') : toSource(subpath.slice(2))))
    .filter(sourcePath => existsSync(new URL(`./${directory}/${sourcePath}`, import.meta.url)))
    .map(sourcePath => `${sourcePath}!`);
}

// The inline *.test.ts files are discovered by vitest. Configuration and tag hints fail the run.
//
// Project patterns with a trailing `!` are the production scope for `knip --production`; the
// unsuffixed test and script patterns below only widen the default-mode analysis. Workspaces
// without a `src/` tree (automation scripts, the architecture manifest, the smoke tests, the
// private TypeDoc runner and the testing package) are development-only and carry no suffixed
// pattern, so they contribute nothing to the production analysis.
const productionPackage = ['src/**/*.ts!', 'test/**/*.ts'];
const developmentOnly = ['**/*.ts'];

const config: KnipConfig = {
  ...knip,

  // eslint-plugin-boundaries and oxlint-plugin-eslint are declared in infra/architecture and load
  // through withBoundaryLint in every package's vite.config.ts; eslint-import-resolver-typescript
  // is referenced by name inside the boundaries resolver options; @effect/language-service is a
  // tsconfig language-service plugin. None of these resolve from the file that mentions them.
  ignoreDependencies: [
    '@effect/language-service',
    'eslint-import-resolver-typescript',
    'eslint-plugin-boundaries',
    'oxlint-plugin-eslint'
  ],
  workspaces: {
    '.': {},
    scripts: { project: developmentOnly },
    'infra/**': { project: developmentOnly },
    'tests/**': { project: developmentOnly },
    'packages/testing': {
      // The testing package is test infrastructure consumed as a devDependency. The boundary
      // manifest pins its five workspace packages to `dependencies` (production-cycle
      // enforcement), and every import lands in test code, so the `!`-suffixed ignore entries
      // keep them out of the production analysis alone.
      ignoreDependencies: [
        '@rivus/agent-kit-catalog!',
        '@rivus/agent-kit-discovery!',
        '@rivus/agent-kit-harness!',
        '@rivus/agent-kit-platform!',
        '@rivus/agent-kit-sessions!'
      ],
      project: developmentOnly
    },
    'packages/**': { project: productionPackage },
    'packages/agent-kit': {
      // One source file per subpath export: ./cost/prices builds src/cost/prices.ts.
      entry: sourceEntries('packages/agent-kit', subpath => `src/${subpath}.ts`),
      // The ACP SDK is internal to the /acp bundle and @decimalturn/toml-patch and shell-quote
      // ship inside dist (governed by check-dist.ts and .size-limit.ts); es-toolkit and
      // jsonc-parser resolve from this package's context when packing bundles the workspace
      // harness sources. None of the six is imported from this package's own src. zod ships the
      // same way (vp pack inlines zod/mini into dist; check-dist.ts imports it at dev time), so
      // the `!`-suffixed entry keeps it out of the production analysis only.
      ignoreDependencies: [
        '@agentclientprotocol/sdk',
        '@decimalturn/toml-patch',
        'es-toolkit',
        'jsonc-parser',
        'shell-quote',
        'zod!'
      ],
      project: [...productionPackage, 'scripts/**/*.ts']
    },
    'packages/agent-kit-collab': {
      // One entry per subpath export: ./lease builds src/lease/public.ts; the lease and
      // process-lock workers are spawned by path from the tests (default-mode only).
      entry: [
        ...sourceEntries('packages/agent-kit-collab', subpath => `src/${subpath}/public.ts`),
        'test/workers/*.ts'
      ],
      project: [...productionPackage, 'scripts/**/*.ts']
    },
    'packages/harness': {
      // The ledger worker and legacy OpenCode plugin are loaded by path from the tests (default-mode only).
      entry: ['test/workers/*.ts', 'test/fixtures/*.js'],
      // The Windows read-denial fixture denies read access with `icacls`.
      ignoreBinaries: ['icacls'],
      project: productionPackage
    },
    'apps/website': {
      // TanStack Start registers the file-based routes on its own; the MDX docs import
      // agent-support-table.tsx directly, a hop Knip cannot follow. @rivus/agent-kit-collab is
      // resolved from this package by website-api's generate-api-reference.ts, never imported.
      // The same holds for @rivus/agent-kit, and @tanstack/react-start only loads through the
      // vite plugin and routeTree.gen.ts. Their `!`-suffixed ignore entries apply to the
      // production analysis alone.
      entry: ['src/routes/**/*.{ts,tsx}!', 'src/features/docs/agent-support-table.tsx!'],
      ignoreDependencies: ['@rivus/agent-kit-collab', '@rivus/agent-kit!', '@tanstack/react-start!'],
      // facts-plugin.ts is loaded by vite.config.ts, which stays out of the production analysis.
      project: [
        'src/**/*.{ts,tsx,css}!',
        'test/**/*.ts',
        'content/**/*.mdx!',
        'scripts/**/*.mjs',
        '!src/features/landing/facts-plugin.ts!'
      ]
    },
    'apps/website-api': {
      // typedoc and typedoc-plugin-markdown are spawned through createRequire by
      // src/generate-api-reference.ts, which Knip cannot follow.
      ignoreDependencies: ['typedoc', 'typedoc-plugin-markdown'],
      // A private TypeDoc runner (see its package.json description): development-only.
      project: developmentOnly
    }
  }
};

export default config;
