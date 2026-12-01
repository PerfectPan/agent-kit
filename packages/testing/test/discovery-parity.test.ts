import { builtinCodingAgents as testIdentity } from "./providers.js";
import { builtinProbeRecipes as testDiscovery } from "./providers.js";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  detectAgents,
  expandProbePath,
  type Evidence,
  type Installation,
  type ProbePath,
  type ProbeRecipe,
  versionFromOutput
} from "@rivus/agent-kit-discovery/public";
import { builtinProbeRecipes } from "./providers.js";
import type { OperatingSystem } from "@rivus/agent-kit-platform/public";
import { describe, expect, it } from "vite-plus/test";

import { createMemoryPlatform, type MemoryCommand, type MemoryPlatform } from "../src/memory-platform.js";

// The reports in fixtures/discovery/agent-finder were produced by agent-finder's MoonBit scanner from the probe next
// to each one: its own test inputs, plus a synthetic probe that covers more statuses. Each probe becomes a memory
// machine, and detectAgents, given agent-finder's own provider facts (providers.json) as recipes, must report the
// same agents. The built-in recipes start from those facts and correct some of them; the last test lists which.

/** agent-finder's input: what its host layer found out about the machine. */
interface HostProbe {
  readonly os: string;
  readonly home: string;
  /** Command name to the path it resolved to on `PATH`. */
  readonly commands: Readonly<Record<string, string>>;
  readonly executablePaths: Readonly<Record<string, boolean>>;
  readonly existingPaths: Readonly<Record<string, boolean>>;
  /** `<path> <version args>` to the version output. */
  readonly versions: Readonly<Record<string, string>>;
}

interface FinderRecord {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly status: string;
  readonly command: string | null;
  readonly app_path: string | null;
  readonly version: string | null;
  readonly evidence: readonly { kind: string; value: string; exists: boolean; reason: string }[];
  readonly config_paths: readonly string[];
  readonly mcp_config_paths: readonly string[];
  readonly warnings: readonly string[];
}

interface ParityCase {
  readonly name: string;
  readonly source: string;
  readonly probe: HostProbe;
  readonly report: { readonly agents: readonly FinderRecord[] };
}

const fixtures = fileURLToPath(new URL("fixtures/discovery/agent-finder", import.meta.url));
const cases: ParityCase[] = readdirSync(fixtures)
  .filter((file) => file.endsWith(".json") && file !== "providers.json")
  .map((file) => ({ name: file.slice(0, -5), ...JSON.parse(readFileSync(`${fixtures}/${file}`, "utf8")) }));

/** One of agent-finder's provider specs. */
interface ProviderSpec {
  readonly id: string;
  readonly displayName: string;
  readonly kind: ProbeRecipe["kind"];
  readonly commandCandidates: readonly string[];
  readonly appPathCandidates: readonly string[];
  readonly configPathCandidates: readonly string[];
  readonly mcpConfigPathCandidates: readonly string[];
  readonly versionProbe: string | null;
  readonly warnings: readonly string[];
}

const { providers } = JSON.parse(readFileSync(`${fixtures}/providers.json`, "utf8")) as {
  providers: readonly ProviderSpec[];
};

/** agent-finder's provider facts as recipes; only `versioned-cli` providers have a version probe. */
const finderRecipes: Readonly<Record<string, ProbeRecipe>> = Object.fromEntries(
  providers.map((provider) => [
    provider.id,
    {
      specificationVersion: "discovery-v1",
      agent: provider.id,
      displayName: provider.displayName,
      kind: provider.kind,
      commands: provider.commandCandidates,
      appPaths: provider.appPathCandidates,
      configPaths: provider.configPathCandidates,
      mcpConfigPaths: provider.mcpConfigPathCandidates,
      ...(provider.versionProbe === null
        ? {}
        : { version: { args: provider.versionProbe.split(" "), parse: versionFromOutput, sideEffects: [] } }),
      warnings: provider.warnings
    } satisfies ProbeRecipe
  ])
);

/**
 * The machine a probe describes: each resolved command's directory on `PATH`, an executable command as a program that
 * answers its version probe from `versions` (and fails otherwise), a non-executable one as a plain file, and every
 * existing path. On Windows, `PATHEXT` lists the extensions of the resolved commands.
 */
function machineOf(probe: HostProbe): MemoryPlatform {
  const windows = probe.os === "win32";
  const separator = windows ? "\\" : "/";
  const resolved = [...new Set(Object.values(probe.commands))];
  const commands: Record<string, MemoryCommand> = {};
  const files: Record<string, string> = {};
  for (const path of resolved) {
    if (probe.executablePaths[path]) {
      commands[path] = (args) => {
        const version = probe.versions[`${path} ${args.join(" ")}`];
        return version === undefined ? { code: 1, stderr: "unknown option" } : { stdout: `${version}\n` };
      };
    } else {
      files[path] = "";
    }
  }
  const existing = Object.keys(probe.existingPaths).filter((path) => probe.existingPaths[path]);
  for (const path of existing.filter((path) => !existing.some((other) => other.startsWith(`${path}/`)))) {
    files[path] = "";
  }
  const dirs = [...new Set(resolved.map((path) => path.slice(0, path.lastIndexOf(separator))))];
  const extensions = [...new Set(resolved.map((path) => /\.[^.\\/]+$/.exec(path)?.[0] ?? ""))].filter(Boolean);
  return createMemoryPlatform({
    os: probe.os as OperatingSystem,
    home: probe.home,
    env: windows ? { Path: dirs.join(";"), PATHEXT: extensions.join(";") } : { PATH: dirs.join(":") },
    files: { ...files, [`${probe.home}/.parity`]: "" },
    commands
  });
}

const FINDER_EVIDENCE: Record<Evidence["kind"], { kind: string; reason: string }> = {
  command: { kind: "command", reason: "command resolved on PATH" },
  version: { kind: "version", reason: "version probe exited successfully" },
  app: { kind: "app_path", reason: "app path exists" },
  config: { kind: "config", reason: "config path exists" },
  "mcp-config": { kind: "mcp_config", reason: "MCP config path exists" }
};

/** The candidate as agent-finder wrote it: agent-home paths with their default home under `~`. */
function candidate(path: ProbePath, recipe: ProbeRecipe): string {
  return expandProbePath(path, { env: {}, home: "~" }, recipe, testIdentity);
}

function toFinderRecord(installation: Installation): FinderRecord {
  const recipe = finderRecipes[installation.agent];
  if (recipe === undefined) {
    throw new Error(`no recipe for ${installation.agent}`);
  }
  return {
    id: installation.agent,
    name: installation.displayName,
    type: installation.kind,
    status: installation.status,
    command: installation.command ?? null,
    app_path: installation.appPath ?? null,
    version: installation.version?.output ?? null,
    evidence: installation.evidence.map((item) => ({
      kind: FINDER_EVIDENCE[item.kind].kind,
      value: item.kind === "version" ? `${item.path} ${item.args.join(" ")}` : item.path,
      exists: true,
      reason: FINDER_EVIDENCE[item.kind].reason
    })),
    config_paths: recipe.configPaths.map((path) => candidate(path, recipe)),
    mcp_config_paths: recipe.mcpConfigPaths.map((path) => candidate(path, recipe)),
    warnings: installation.warnings
  };
}

type Fact = "name" | "kind" | "commands" | "appPaths" | "configPaths" | "mcpConfigPaths" | "version" | "warnings";
const FACTS: readonly Fact[] = [
  "name",
  "kind",
  "commands",
  "appPaths",
  "configPaths",
  "mcpConfigPaths",
  "version",
  "warnings"
];

const OPENCODE_CONFIG = "https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/config/paths.ts";
/**
 * The Cursor CLI installer, which shows the command names (`agent` primary, `cursor-agent` legacy) and the
 * `CURSOR_CONFIG_DIR` / `XDG_CONFIG_HOME` placement of its Grok switch record; the switch flag itself is in the Grok
 * Build changelog, https://grok.com/product/build/changelog.
 */
const CURSOR_CLI = "https://cursor.com/install";
const CURSOR_DESKTOP_STORAGE = "https://forum.cursor.com/t/custom-modes-where-are-they-saved/124271";
const PI_CONFIG = "https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/config.ts";
const DISCOVERY_EVIDENCE = "packages/discovery/README.md";

it("adds Auggie from verified upstream facts beyond the agent-finder snapshot", () => {
  expect(providers.some((provider) => provider.id === "auggie")).toBe(false);
  const recipe = builtinProbeRecipes.auggie;
  expect(recipe.commands).toEqual(["auggie"]);
  expect(
    recipe.configPaths.map((path) =>
      expandProbePath(
        path,
        { home: "/u/me", env: { AUGMENT_CACHE_DIR: "/cache", AUGGIE_CODING_AGENT_DIR: "/agent" } },
        recipe,
        testIdentity
      )
    )
  ).toEqual(["/cache/session.json"]);
});

/**
 * Every fact of a built-in recipe that differs from agent-finder's, with the source that settled it. A `warnings`
 * entry means agent-finder's "needs validation" caveat was dropped because the source confirmed the facts, or
 * replaced by a caveat naming what is still unverified.
 */
const EXPECTED_DIFFERENCES: readonly { agent: string; fact: Fact; source: string }[] = [
  ...(["configPaths", "warnings"] as const).map((fact) => ({
    agent: "amp",
    fact,
    source: "packages/providers/amp/README.md"
  })),
  ...(["name", "kind", "commands", "configPaths", "version", "warnings"] as const).map((fact) => ({
    agent: "cline",
    fact,
    source: "packages/providers/cline/README.md"
  })),
  // Catalog owns display names.
  { agent: "opencode", fact: "name", source: "packages/providers/opencode/src/identity.ts" },
  // Agent-owned session and credential paths replace installer-writable homes and shared MCP configuration.
  { agent: "opencode", fact: "configPaths", source: DISCOVERY_EVIDENCE },
  { agent: "opencode", fact: "mcpConfigPaths", source: DISCOVERY_EVIDENCE },
  { agent: "opencode", fact: "warnings", source: OPENCODE_CONFIG },
  { agent: "claude-code", fact: "configPaths", source: DISCOVERY_EVIDENCE },
  { agent: "claude-code", fact: "mcpConfigPaths", source: DISCOVERY_EVIDENCE },
  { agent: "codex", fact: "configPaths", source: DISCOVERY_EVIDENCE },
  { agent: "codex", fact: "mcpConfigPaths", source: DISCOVERY_EVIDENCE },
  // The legacy Cursor CLI's names are cursor-agent and, primary, agent; the latter is left out because other agents
  // install that command.
  { agent: "cursor", fact: "commands", source: CURSOR_CLI },
  // Narrow the desktop User roots to application storage; keep the CLI credential locations from its auth probe.
  { agent: "cursor", fact: "configPaths", source: CURSOR_DESKTOP_STORAGE },
  { agent: "cursor", fact: "mcpConfigPaths", source: DISCOVERY_EVIDENCE },
  // The warnings name the unprobed agent command, the unfollowed directory overrides and the legacy CLI's Grok Build
  // switch.
  { agent: "cursor", fact: "warnings", source: CURSOR_CLI },
  { agent: "pi", fact: "configPaths", source: DISCOVERY_EVIDENCE },
  { agent: "pi", fact: "warnings", source: PI_CONFIG },
  { agent: "gemini-cli", fact: "configPaths", source: DISCOVERY_EVIDENCE },
  { agent: "gemini-cli", fact: "mcpConfigPaths", source: DISCOVERY_EVIDENCE },
  // agent-finder's Qoder facts predate the CLI: the command, the user settings path, the display name and the
  // account-only warning come from the installed 1.1.88 binary and the agent SDK.
  { agent: "qoder", fact: "commands", source: "packages/providers/qoder/src/facts.ts" },
  { agent: "qoder", fact: "configPaths", source: "packages/providers/qoder/src/facts.ts" },
  { agent: "qoder", fact: "name", source: "packages/providers/qoder/src/facts.ts" },
  { agent: "qoder", fact: "warnings", source: "packages/providers/qoder/src/facts.ts" }
];

describe("parity with agent-finder", () => {
  it("has agent-finder's 26 agents in its order, and the registered built-in agents in report order", () => {
    const finderOrder = cases[0]?.report.agents.map((agent) => agent.id) ?? [];
    expect(Object.keys(finderRecipes)).toEqual(finderOrder);
    // detectAgents reports in table order, so the builtin table keeps finder's relative order, with Grok at the end.
    // Qoder moves behind it: agent-finder tracks the IDE, the kit probes the CLI.
    const builtin: Readonly<Record<string, ProbeRecipe>> = builtinProbeRecipes;
    expect(Object.keys(builtinProbeRecipes)).toEqual([
      "auggie",
      ...finderOrder.filter((id) => builtin[id] !== undefined && id !== "qoder" && id !== "amp" && id !== "cline"),
      "grok",
      "kimi",
      "qoder",
      "dim",
      "agy",
      "amp",
      "droid",
      "kilo",
      "copilot",
      "qwen-code",
      "cline",
      "goose"
    ]);
    expect(cases.map((parityCase) => parityCase.name).toSorted()).toEqual([
      "doctor-config-only",
      "host-probe",
      "mixed",
      "scan-runnable",
      "scan-windows"
    ]);
  });

  for (const parityCase of cases) {
    it(`reports what agent-finder reported for ${parityCase.name} (${parityCase.source})`, async () => {
      const installations = await detectAgents(machineOf(parityCase.probe), {
        providers: { discovery: finderRecipes, identity: testIdentity }
      });
      expect(installations.map(toFinderRecord)).toEqual(parityCase.report.agents);
    });
  }

  it("counts statuses like agent-finder's doctor", async () => {
    const parityCase = cases.find((candidateCase) => candidateCase.name === "doctor-config-only");
    expect(parityCase).toBeDefined();
    const installations = await detectAgents(machineOf(parityCase?.probe as HostProbe), {
      providers: { discovery: finderRecipes, identity: testIdentity }
    });
    const count = (status: string) => installations.filter((installation) => installation.status === status).length;
    expect([installations.length, count("found"), count("runnable"), count("missing"), count("unknown")]).toEqual([
      26, 1, 0, 25, 0
    ]);
    expect(installations.flatMap((installation) => installation.warnings).length).toBeGreaterThan(0);
  });

  it("resolves Windows commands through PATHEXT like agent-finder's resolveCommand", async () => {
    const platform = createMemoryPlatform({
      os: "win32",
      home: "C:\\Users\\tester",
      env: {
        PATH: "C:\\Program Files\\Microsoft VS Code\\bin;C:\\Windows\\System32",
        PATHEXT: ".COM;.EXE;.BAT;.CMD"
      },
      files: { "C:\\Program Files\\Microsoft VS Code\\bin\\cursor-agent.CMD": "" }
    });
    const [cursor] = await detectAgents(platform, {
      agents: ["cursor"],
      providers: { discovery: testDiscovery, identity: testIdentity }
    });
    expect(cursor?.command).toBe("C:\\Program Files\\Microsoft VS Code\\bin\\cursor-agent.CMD");
  });

  it("differs from agent-finder's facts exactly where upstream sources corrected them", () => {
    const facts = (recipe: ProbeRecipe): Record<Fact, unknown> => ({
      name: recipe.displayName,
      kind: recipe.kind,
      commands: recipe.commands,
      appPaths: recipe.appPaths.map((path) => candidate(path, recipe)),
      configPaths: recipe.configPaths.map((path) => candidate(path, recipe)),
      mcpConfigPaths: recipe.mcpConfigPaths.map((path) => candidate(path, recipe)),
      version: recipe.version?.args,
      warnings: recipe.warnings
    });
    const builtin: Readonly<Record<string, ProbeRecipe>> = builtinProbeRecipes;
    const differences = providers
      .filter((provider) => builtin[provider.id] !== undefined)
      .flatMap((provider) => {
        const [mine, original] = [
          facts(builtin[provider.id] as ProbeRecipe),
          facts(finderRecipes[provider.id] as ProbeRecipe)
        ];
        return FACTS.filter((fact) => JSON.stringify(mine[fact]) !== JSON.stringify(original[fact])).map(
          (fact) => `${provider.id} ${fact}`
        );
      });
    expect(differences.toSorted()).toEqual(
      EXPECTED_DIFFERENCES.map(({ agent, fact }) => `${agent} ${fact}`).toSorted()
    );
  });
});
