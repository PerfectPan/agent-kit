import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import * as z from "zod/mini";

// Packs the shell and the other packages of its release set with pnpm, as `pnpm publish` does, installs the tarballs
// into a throwaway consumer project the way a user would, and checks them from there: each tarball holds only what it
// should, every entry type-checks under node16 and bundler resolution, every entry loads in Node and reads sessions
// and their usage from a temporary home, `/cost` prices that usage, `/discovery` finds a fake agent, the companions
// run their own checks, and the hook entry starts fast in a fresh process. That consumer does not install effect, so
// it loads only the plain entries. A second consumer installs effect itself and runs a program on the Effect entries
// with exactly one copy of effect and of the shell in its tree, including one ACP turn with the test suite's fake
// agent, which speaks ACP through the SDK the tarball installs. The real home directory is never read.

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = resolve(packageRoot, "../..");
const fakeAgent = join(repoRoot, "packages/acp/test/fixtures/fake-agent.ts");
const tsc = join(packageRoot, "node_modules/.bin/tsc");
// The workspace's pnpm: it rewrites `workspace:` and `catalog:` ranges in the packed manifests the way publishing does.
const pnpm = "pnpm";
const nodeTypes = join(packageRoot, "node_modules/@types");

import {
  COMPANIONS,
  EFFECT_ENTRIES,
  FAKE_CODEX,
  ROOT_FILES,
  SEEDS,
  type Manifest,
  type ReleasePackage
} from "./smoke-consumer-fixtures.ts";
import { coldStartSource, consumerSource, effectConsumerSource, shellOnly } from "./smoke-consumer-sources.ts";

const SourceMapSchema = z.looseObject({ sources: z.optional(z.array(z.string())) });
const NameSchema = z.looseObject({ name: z.optional(z.string()) });
const VersionSchema = z.looseObject({ version: z.string() });
const ChangesetConfigSchema = z.looseObject({ fixed: z.optional(z.array(z.array(z.string()))) });
const ProjectListSchema = z.array(z.looseObject({ name: z.string(), path: z.string() }));
const ManifestSchema = z.looseObject({
  name: z.string(),
  version: z.string(),
  exports: z.record(z.string(), z.unknown()),
  peerDependencies: z.looseObject({ effect: z.string() })
});
const PackResultSchema = z.looseObject({
  filename: z.string(),
  files: z.array(z.looseObject({ path: z.string() }))
});
type PackResult = z.infer<typeof PackResultSchema>;
const CommandErrorOutputSchema = z.looseObject({
  stdout: z.catch(z.string(), ""),
  stderr: z.catch(z.string(), "")
});

// npm reads npm_config_* variables before its config files; the ones pnpm exports must not steer it.
const npmEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)));

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  try {
    return execFileSync(command, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const output = z.safeParse(CommandErrorOutputSchema, error).data;
    throw new Error(`${command} ${args.join(" ")} failed in ${cwd}\n${output?.stdout ?? ""}${output?.stderr ?? ""}`, {
      cause: error
    });
  }
}

function tarballProblems(files: readonly string[], installed: string): string[] {
  const problems: string[] = [];
  for (const file of files) {
    if (!ROOT_FILES.has(file) && !file.startsWith("dist/")) {
      problems.push(`tarball contains ${file}, outside dist/ and ${[...ROOT_FILES].join(", ")}`);
    }
    if (/\.[cm]?tsx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file)) {
      problems.push(`tarball contains TypeScript source ${file}`);
    }
    const content = readFileSync(join(installed, file), "utf8");
    if (content.includes(repoRoot)) {
      problems.push(`${file} contains the absolute repository path`);
    }
    if (file.endsWith(".map")) {
      const { sources = [] } = z.parse(SourceMapSchema, JSON.parse(content));
      for (const source of sources) {
        if (isAbsolute(source) || /^(file:|[A-Za-z]:[\\/])/.test(source) || source.includes("/Users/")) {
          problems.push(`${file} points at the absolute source path ${source}`);
        }
      }
    }
  }
  return problems;
}

/**
 * A hook process loads `/harness/events` and reads one payload. A generous bound catches an accidental heavy import
 * (Effect alone adds tens of milliseconds) without failing on a slow CI machine.
 */
const HOOK_COLD_START_BOUND_MS = 100;
const HOOK_COLD_START_RUNS = 5;

/** The median time, over fresh Node processes, from before the import to after one readHookEvent call. */
function hookColdStartMs(consumer: string): number {
  const runs = Array.from({ length: HOOK_COLD_START_RUNS }, () =>
    Number(run(process.execPath, ["cold-start.mjs"], consumer).trim())
  ).toSorted((a, b) => a - b);
  return runs[Math.floor(runs.length / 2)] ?? Number.NaN;
}

/**
 * Real paths of the packages named effect that Node resolution can reach from `nodeModules`: top-level, scoped and
 * nested folders, followed through links. Each `node_modules` folder is read once, so a link cycle ends.
 */
function effectCopies(nodeModules: string): string[] {
  const copies = new Set<string>();
  const visited = new Set<string>();
  const visit = (dir: string): void => {
    if (!existsSync(dir)) {
      return;
    }
    const real = realpathSync(dir);
    if (visited.has(real)) {
      return;
    }
    visited.add(real);
    for (const name of readdirSync(real)) {
      if (name.startsWith(".")) {
        continue;
      }
      const folders = name.startsWith("@")
        ? readdirSync(join(real, name)).map((child) => join(real, name, child))
        : [join(real, name)];
      for (const folder of folders) {
        const manifest = join(folder, "package.json");
        if (existsSync(manifest) && z.parse(NameSchema, JSON.parse(readFileSync(manifest, "utf8"))).name === "effect") {
          copies.add(realpathSync(folder));
        }
        visit(join(folder, "node_modules"));
      }
    }
  };
  visit(nodeModules);
  return [...copies];
}

function npmInstall(cwd: string, specs: readonly string[]): void {
  writeFileSync(join(cwd, "package.json"), `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`);
  run(
    "npm",
    [
      "install",
      ...specs,
      "--registry",
      "https://registry.npmjs.org/",
      "--no-audit",
      "--no-fund",
      "--loglevel",
      "error"
    ],
    cwd,
    npmEnv
  );
}

function tsconfig(module: string, moduleResolution: string, lib: readonly string[]): string {
  const compilerOptions = {
    module,
    moduleResolution,
    target: "ES2024",
    lib,
    strict: true,
    exactOptionalPropertyTypes: true,
    noUncheckedIndexedAccess: true,
    noEmit: true,
    // The published declarations are part of what is checked.
    skipLibCheck: false,
    typeRoots: [nodeTypes],
    types: ["node"]
  };
  return `${JSON.stringify({ compilerOptions, files: ["consumer.ts"] }, null, 2)}\n`;
}

/** Type-checks `consumer.ts` in `cwd` under node16 and bundler resolution. */
function typecheck(cwd: string, lib: readonly string[]): void {
  for (const [name, module, moduleResolution] of [
    ["node16", "node16", "node16"],
    ["bundler", "preserve", "bundler"]
  ] as const) {
    writeFileSync(join(cwd, `tsconfig.${name}.json`), tsconfig(module, moduleResolution, lib));
    run(tsc, ["-p", `tsconfig.${name}.json`], cwd);
  }
}

/**
 * The shell first, then the other packages of its `fixed` group in `.changeset/config.json`, which are released with
 * it. Changesets reads the group from that config and the smoke test lists the workspace folders.
 */
function releaseSet(shell: Manifest): ReleasePackage[] {
  const config = z.parse(
    ChangesetConfigSchema,
    JSON.parse(readFileSync(join(repoRoot, ".changeset", "config.json"), "utf8"))
  );
  const group = config.fixed?.find((names) => names.includes(shell.name)) ?? [];
  const projects = z.parse(ProjectListSchema, JSON.parse(run(pnpm, ["ls", "-r", "--depth", "-1", "--json"], repoRoot)));
  return [
    { folder: packageRoot, manifest: shell, effectEntries: EFFECT_ENTRIES, companion: undefined },
    ...group
      .filter((name) => name !== shell.name)
      .map((name) => {
        const companion = COMPANIONS[name];
        if (companion === undefined) {
          throw new Error(`${name} is released with ${shell.name}; add it to COMPANIONS`);
        }
        const folder = projects.find((project) => project.name === name)?.path;
        if (folder === undefined) {
          throw new Error(`${name} is in the fixed group of ${shell.name} but not in the workspace`);
        }
        const manifest = z.parse(ManifestSchema, JSON.parse(readFileSync(join(folder, "package.json"), "utf8")));
        return { folder, manifest, effectEntries: companion.effectEntries, companion };
      })
  ];
}

function pack(folder: string, destination: string): PackResult {
  const packed = z.parse(
    PackResultSchema,
    JSON.parse(run(pnpm, ["pack", "--json", "--pack-destination", destination], folder, npmEnv))
  );
  return { ...packed, filename: resolve(destination, packed.filename) };
}

const started = performance.now();
const work = mkdtempSync(join(tmpdir(), "agent-kit-smoke-"));
try {
  const sources = releaseSet(
    z.parse(ManifestSchema, JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")))
  );
  const packs = sources.map(({ folder }) => pack(folder, work));
  const tarballs = packs.map((packed) => packed.filename);
  const consumer = join(work, "consumer");
  mkdirSync(consumer);
  npmInstall(consumer, tarballs);
  // The installed manifests are the packed ones, in which pnpm replaced the `workspace:` and `catalog:` ranges of the
  // source manifests with the versions a consumer sees.
  const packages = sources.map((release) => ({
    ...release,
    manifest: z.parse(
      ManifestSchema,
      JSON.parse(readFileSync(join(consumer, "node_modules", release.manifest.name, "package.json"), "utf8"))
    )
  }));
  const [{ manifest } = shellOnly()] = packages;
  for (const release of packages) {
    if (release.manifest.peerDependencies.effect !== manifest.peerDependencies.effect) {
      throw new Error(
        `${release.manifest.name} peerDependencies.effect (${release.manifest.peerDependencies.effect}) differs from ${manifest.name} (${manifest.peerDependencies.effect})`
      );
    }
  }
  if (effectCopies(join(consumer, "node_modules")).length > 0) {
    throw new Error("npm installed effect, which must stay an optional peer");
  }

  const problems = packages.flatMap((release, index) =>
    tarballProblems(
      (packs[index]?.files ?? []).map((file) => file.path),
      join(consumer, "node_modules", release.manifest.name)
    ).map((problem) => `${release.manifest.name}: ${problem}`)
  );
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }

  const home = join(work, "home");
  for (const seed of SEEDS) {
    mkdirSync(dirname(join(home, seed.target)), { recursive: true });
    cpSync(join(repoRoot, seed.fixture), join(home, seed.target), { recursive: true });
  }
  const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  for (const entry of readdirSync(home, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      utimesSync(join(entry.parentPath, entry.name), anHourAgo, anHourAgo);
    }
  }

  const bin = join(work, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "codex"), FAKE_CODEX);
  chmodSync(join(bin, "codex"), 0o755);

  writeFileSync(join(consumer, "consumer.ts"), consumerSource(packages, home, work, bin));
  typecheck(consumer, ["ES2024"]);
  const output = run(process.execPath, ["consumer.ts"], consumer).trim();

  writeFileSync(join(consumer, "cold-start.mjs"), coldStartSource(manifest));
  const coldStart = hookColdStartMs(consumer);
  if (!(coldStart < HOOK_COLD_START_BOUND_MS)) {
    throw new Error(`/harness/events took ${coldStart} ms to import and read one payload`);
  }

  const devEffectVersion = z.parse(
    VersionSchema,
    JSON.parse(readFileSync(join(packageRoot, "node_modules/effect/package.json"), "utf8"))
  ).version;
  const effectConsumer = join(work, "effect-consumer");
  mkdirSync(effectConsumer);
  npmInstall(effectConsumer, [...tarballs, `effect@${devEffectVersion}`]);
  const copies = effectCopies(join(effectConsumer, "node_modules"));
  if (copies.length !== 1) {
    throw new Error(`expected one copy of effect, found ${copies.length}: ${copies.join(", ")}`);
  }
  writeFileSync(join(effectConsumer, "consumer.ts"), effectConsumerSource(packages, home, work, devEffectVersion));
  cpSync(fakeAgent, join(effectConsumer, "fake-agent.ts"));
  // effect's own declarations name DOM types such as TextDecoderOptions.
  typecheck(effectConsumer, ["ES2024", "DOM"]);
  // os.homedir() reads HOME, so NodePlatformLive builds its platform with the temporary home.
  const effectOutput = run(process.execPath, ["consumer.ts"], effectConsumer, { ...process.env, HOME: home }).trim();

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(
    `smoke-consumer: ok in ${seconds}s (${packages.map((release) => release.manifest.name).join(" + ")}; ` +
      `${output.split("\n").join(", ")}; ` +
      `/harness/events cold start ${coldStart.toFixed(1)} ms; ${effectOutput.split("\n").join(", ")}; ` +
      "effect once, shared with the host)"
  );
} catch (error) {
  console.error(`smoke-consumer: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
