# Agent Guidelines

This repository is intended to become a maintainable, publishable project. Treat every change as if it may be reviewed, packaged, indexed, and installed by users.

## Working Rules

- Keep changes scoped to the user request and nearby code.
- Prefer existing project patterns over new abstractions.
- Do not commit local config, credentials, generated logs, temporary workspaces, build artifacts, or machine-specific paths.
- Do not add private tokens, internal hostnames, private repository names, or personal filesystem paths.
- Use `rg` for searches when available.
- Update tests and documentation when behavior changes.

## Project-Specific Commands

This is a pnpm workspace TypeScript monorepo. The pnpm version is pinned in the root `package.json`
`packageManager` field (corepack and CI resolve it automatically). The root `package.json` is itself a private
workspace project: it publishes nothing and holds the `pnpm -r` shortcuts. Node comes from `.node-version`.

```bash
# Install local Git hooks (pre-commit repository checks, pre-push blocks direct pushes to main):
./scripts/install-git-hooks.sh

# Install dependencies from the committed lockfile (CI does the same with --frozen-lockfile):
pnpm install

# After adding or changing a dependency, refresh the lockfile and commit it:
pnpm install

# Aggregate gate: format:check, check:docs, duplicates, build, lint, knip, knip:production, typecheck, test, check:package:
pnpm run check

# Pending change records (CI runs it before the aggregate gate; gh-repo-checks v1.4.0 or later):
gh repo-checks release-plan

# Workspace-wide gate (unused files, exports or dependencies fail CI):
pnpm run knip
# The same analysis over the production entries only; code that only tests reach fails here:
pnpm run knip:production

# Individual gates (run in every workspace package that defines them, in dependency order):
pnpm run format        # or format:check
pnpm run build         # internal packages have no build step; the shell's vp pack bundles them
pnpm run lint          # vp lint: oxlint with type-aware rules, TypeScript diagnostics and the boundary rules
pnpm run typecheck
pnpm run test          # includes the boundary manifest test and lint cases in infra/architecture
pnpm run check:package # after build: publint, attw (ESM-only), size-limit and the dist check of the shell
pnpm run size:update  # rebuild the published packages and reset every size-limit budget to measured size + headroom

# Work on one package (add ... after the name to include its workspace dependencies):
pnpm --filter @rivus/agent-kit-platform run test

# Private website (TanStack Start + Fumadocs). It is not published and needs no changeset:
pnpm --filter website build
pnpm --filter website typecheck

# Record a release note for changed packages. Non-interactive form (works without a terminal):
pnpm changeset add --patch @rivus/agent-kit -m "Update runtime dependencies."
# Interactive prompt (needs a terminal); preview with `pnpm changeset status --verbose`:
pnpm changeset

# Repository, PR/MR title and description checks:
gh repo-checks repository
gh repo-checks pr-title "docs: update project template"
gh repo-checks pr-body pr-body.md

# GitHub repository setup dry run:
gh repo-checks protect --repo OWNER/REPO
```

Workspace members are the folders that the globs in `pnpm-workspace.yaml` match (`packages/*`,
`packages/providers/*`, `infra/*`, `tests/*`, `scripts`, `apps/*`):

- `packages/agent-kit` is `@rivus/agent-kit`, the published shell. Its `src/<entry>.ts` files re-export names individually and bind routed functions to per-service provider tables,
  importing internal packages' `public.ts` (or a lighter public sub-entry such as
  `@rivus/agent-kit-harness/public/events`); every subpath in its `exports` map is one entry in the `pack` block of
  its `vite.config.ts`, and `vp pack` bundles the internal packages and their declarations into `dist`.
- `packages/agent-kit-collab` is `@rivus/agent-kit-collab`, the second published package, with its own code: each
  entry lives in `src/<entry>/` (layers at `src/<entry>/<layer>/`, entry file `src/<entry>/public.ts`). It reaches
  `@rivus/agent-kit` only through the public entries listed in `boundaries.ts`, as a peer (`workspace:^`). Both
  packages are the one `fixed` group in `.changeset/config.json`: one version, one release PR, one publish run.
- The other folders under `packages/`, such as `packages/platform`, are private internal packages named
  `@rivus/agent-kit-<folder>`, one per bounded context, with `"private": true`. Each exports `src/public.ts`
  for sibling packages and the shell, plus `src/spi.ts` where provider helpers are needed, straight from TypeScript source, and is a `workspace:*`
  devDependency of the shell. Their tsconfig enables `isolatedDeclarations` because the shell's declaration bundler
  (Oxc) needs explicit types on exported declarations; keep exports whose type is only inferred, such as zod
  schemas, module-private.
- `infra/architecture` is the private `architecture-boundaries` project: `boundaries.ts` declares allowed package
  dependencies, layer rules, npm and Node built-in allowlists, the Effect allowlist and the provider facts paths used
  by the agent-marker rule; `lint.ts` turns them into `vp lint` rules and exposes `packageViteConfig` and
  `withBoundaryLint` so every package under `packages/` runs the same shared lint and format configuration. Its tests
  check the package manifests and `vite.config.ts` files against `boundaries.ts` and the shared config, and lint
  violating and allowed cases of every rule.
- `scripts/` is the private `repo-scripts` project for repository automation written in TypeScript and run directly
  by Node.
- `tests/smoke` is the private `agent-kit-smoke` project: smoke tests against the coding agents installed on this
  machine, run by hand with `pnpm run smoke` there (see its README). Its `test` script is empty, so CI never runs them.
- `apps/website` is the private `website` project: the bilingual site, built with TanStack Start and Fumadocs.
  It is not published and does not need a changeset. `apps/website-api` is the private `website-api` project that
  generates the API reference with TypeDoc; it alone uses `catalog:typescript6`, since TypeDoc does not support
  TypeScript 7.

Every package defines the `build`, `lint`, `typecheck`, `test`, `format` and `format:check` scripts that the root
`pnpm -r` shortcuts call; pnpm skips a package whose script is empty. Shared dependency versions live in the
`pnpm-workspace.yaml` catalog, referenced as `catalog:`; `catalogMode: strict` rejects `pnpm add` of an
already-cataloged package at an out-of-range version, but it does not police hand-edited manifests, so keep shared
versions in the catalog deliberately. `docs/development/release.md` is the release runbook.

Do not claim implementation work is complete until the relevant commands pass, or until skipped commands are explained with concrete blockers.

## Development Workflow

For non-trivial changes:

1. Understand the requested behavior, affected domain concepts, ownership boundaries, and data flow.
2. Check the Change Design Gate in `CONTRIBUTING.md`. Bugfixes and routine changes need only a clear PR/MR summary and validation. For larger changes that meet the gate, write or review the active Plan in `docs/plans/` before implementing, and do not start a Plan that is blocked on an unresolved decision.
3. Keep the implementation scoped to the task and nearby code.
4. Update tests and documentation when behavior, public contracts, or workflow expectations change.
5. Ensure local Git hooks are installed for the checkout when practical.
6. Run repository checks, title checks, and project-specific validation gates.
7. For a newly created GitHub repository, configure branch protection with `gh repo-checks protect --repo OWNER/REPO --check check --apply` (add `--approvals 0` for a single maintainer) using an admin-authorized account.
8. If this change completes an active Plan, retire it in the final PR/MR per [`docs/AGENTS.md` §4](docs/AGENTS.md#4-retiring-a-plan).
9. Open or update the PR/MR with a summary of what changed and why, the exact validation and skipped gates, and any risks.

## Releases

- A PR that changes a published package's source, manifest or build config, an internal package that the shell
  bundles, or the lockfile, includes a changeset under `.changeset/`. A change in an internal package needs a
  changeset for `@rivus/agent-kit`. A lockfile change that only adds or updates the private website's or
  `website-api`'s dependencies needs none. Create it with `pnpm changeset add --<patch|minor|major> <package> -m "<text>"`
  (format in `CONTRIBUTING.md`); while the packages are 0.x, a breaking change is `minor`, never `major`. CI does not
  check for missing changesets; adding one is the author's and the reviewer's call.
- Never bump versions, edit `CHANGELOG.md`, create release tags, or publish by hand. Every push to `main` runs the
  one Release workflow (`publish-npm.yml`): while changesets are pending it opens or updates the draft version PR,
  and once a merged version PR has consumed them it publishes the new versions and tags and releases each package.
  Follow `docs/development/release.md`.
- Workspace dependencies between packages use `workspace:*`; pnpm replaces them with exact versions when packing.

## Repository Architecture

- When changing the website, follow the source boundaries in [apps/website/README.md](apps/website/README.md).
- `docs/architecture/conventions.md` is the authority for context and provider layouts, shared external-format adapters,
  plain TypeScript and Effect rules, and the ban on hand-written shape guards;
  `CONTEXT.md` is the glossary. Change `infra/architecture/boundaries.ts` in the same PR as a new package,
  package dependency or npm import specifier (the allowlist matches exact specifiers such as `zod/mini`).
- The website (`apps/website`) styles with Tailwind CSS utilities in the markup; see its README for the layering and
  the few stylesheet rules that remain. Do not add stylesheets or class selectors; its architecture test fails on them.
  Use the shadcn components in `apps/website/src/components/ui` and `cn()` (`src/lib/utils.ts`) for class merging;
  `pnpm --filter website run lint` checks the classes with `eslint-plugin-better-tailwindcss`.
- Organize code by domain boundaries, layer boundaries, and test boundaries before mechanical one-file-per-export preferences.
- Keep domain rules, application services, infrastructure adapters, UI/CLI entrypoints, persistence, and test fixtures separated when those responsibilities exist.
- Put unit tests next to the code they test (for TypeScript, `foo.test.ts` beside `foo.ts`; other languages follow their own convention). Integration tests, which cross modules, run a built artifact, or go through an external boundary such as HTTP or a database, live in the package's `test/` directory, with shared fixtures under `test/fixtures/`.
- JavaScript or TypeScript projects take shared lint, format, and `tsconfig` rules from the `PerfectPan/lint-config` repository; see its README. Extend those shared configs instead of copying them. Every private package under `packages/` must use `packageViteConfig` from `infra/architecture/lint.ts`, and published packages (`packages/agent-kit`, `packages/agent-kit-collab`) must use the unmodified shared `fmt` block and pass the unmodified shared `lint` block (with only `ignorePatterns: ["dist/**"]`) through `withBoundaryLint`. Do not relax shared lint rules, raise limits such as `complexity` or `max-lines`, or add per-package overrides in `vite.config.ts` under `packages/`; refactor the code to satisfy the shared rules instead (`infra/architecture/manifest.test.ts` enforces this).
- Do not introduce a shared abstraction unless it removes real duplication, clarifies a boundary, or matches an existing project pattern.
- When a file starts mixing multiple responsibilities or layers, split by responsibility rather than by arbitrary size.

## Documentation

- Read [`docs/AGENTS.md`](docs/AGENTS.md) before writing non-code knowledge: adding or changing a file under `docs/`, choosing between a doc and a `Why:` comment, or retiring a Plan.
- Keep `README.md` focused on orientation, quick start, and current user-facing behavior.
- Use `CONTRIBUTING.md` for contribution workflow.
- Use `docs/plans/` for active implementation plans while non-trivial work is in flight, and retire completed plans when code lands.
- Record user-facing changes with changesets (`.changeset/*.md`, written by `pnpm changeset`) in the same PR; do not edit generated changelogs or add a hand-written root `CHANGELOG.md`.
- When behavior, configuration, commands, APIs, deployment, or architecture change, update the relevant docs in the same PR/MR or explain why no docs changed.

## AI Delivery Workflow

When an AI agent completes implementation work:

1. Inspect `git status --short --branch`.
2. Verify generated files, secrets, machine paths, and build artifacts are not staged.
3. Run the required verification gates and record the exact commands.
4. Commit pending changes with a concise conventional commit message.
5. Push the branch and verify the remote head.
6. Create or reuse a GitHub Pull Request when the task is not landing directly on `main`.
7. Include a delivery summary with what changed and why, validation, and remaining risks.

## Review Evidence

- PR/MR titles must be English and follow `type(scope): summary`, including bot-generated release and dependency PRs such as `chore(release): version packages`; use `gh repo-checks pr-title` to verify them.
- PR/MR descriptions must have a Summary (what changed and why) and a Validation section (exact commands and results, skipped gates with reasons); add Risks when there are any. Do not add agent attribution lines such as "Generated with <tool>". Verify the body with `gh repo-checks pr-body` before opening or updating the PR/MR. Bot-opened PRs are exempt from the description check, not the title check.
- If a claim depends on logs, screenshots, package output, deployed behavior, or generated artifacts, attach or link the evidence in the PR/MR.
- Update the PR/MR description after substantial code changes, review-driven revisions, rebases that change behavior, or validation reruns.
- Keep GitHub PR and GitLab MR templates in sync if the project uses both hosting styles.

## Git

- Branch names should be short and descriptive, such as `feat/release-source`.
- Commit messages should be concise and use conventional prefixes when they fit.
- Signed commits are preferred when local git signing is configured.
- Do not rewrite or discard user changes unless explicitly requested.

## Publish Safety Check

Before pushing public-facing or package-facing changes, scan for accidental private references. Adjust globs for the project stack:

```bash
rg --hidden --no-ignore -n "/Users/[A-Za-z]|BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,}" . \
  --glob '!.git/**' \
  --glob '!.omx/**' \
  --glob '!**/node_modules/**' \
  --glob '!**/dist/**' \
  --glob '!/AGENTS.md' \
  --glob '!/CONTRIBUTING.md' \
  --glob '!/SECURITY.md'
```
