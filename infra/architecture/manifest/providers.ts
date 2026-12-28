import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { AreaRule, Dependency, PackageRule, WorkspaceAccess } from "@perfectpan/lint-config/boundaries";
import { escapeRegExp } from "es-toolkit";

import { extractAgentMarkers } from "./agent-markers.ts";

export interface ProviderMeta {
  readonly services: readonly string[];
  readonly facts: string;
}

export interface ProviderSpec {
  readonly folder: string;
  readonly services: readonly string[];
  readonly spiImports: readonly string[];
  readonly testsOnly: readonly string[];
  readonly external: readonly string[];
}

export const PLATFORM = "@rivus/agent-kit-platform";
export const PLATFORM_NODE = "@rivus/agent-kit-platform-node";
export const CATALOG = "@rivus/agent-kit-catalog";
export const SESSIONS = "@rivus/agent-kit-sessions";
export const DISCOVERY = "@rivus/agent-kit-discovery";
export const HARNESS = "@rivus/agent-kit-harness";
export const COST = "@rivus/agent-kit-cost";
export const QUOTA = "@rivus/agent-kit-quota";
export const SHELL = "@rivus/agent-kit";
export const COLLAB = "@rivus/agent-kit-collab";
export const ACP = "@rivus/agent-kit-acp";
export const TESTING = "@rivus/agent-kit-testing";
export const REDACT = "@rivus/agent-kit-redact";

export const CODEX = "@rivus/agent-kit-provider-codex";
export const CLAUDE_CODE = "@rivus/agent-kit-provider-claude-code";
export const GROK = "@rivus/agent-kit-provider-grok";
export const OPENCODE = "@rivus/agent-kit-provider-opencode";
export const GEMINI_CLI = "@rivus/agent-kit-provider-gemini-cli";
export const CURSOR = "@rivus/agent-kit-provider-cursor";
export const PI = "@rivus/agent-kit-provider-pi";
export const QODER = "@rivus/agent-kit-provider-qoder";
export const KILO = "@rivus/agent-kit-provider-kilo";
export const KIMI = "@rivus/agent-kit-provider-kimi";
export const AGY = "@rivus/agent-kit-provider-agy";
export const CLINE = "@rivus/agent-kit-provider-cline";
export const AMP = "@rivus/agent-kit-provider-amp";
export const QWEN_CODE = "@rivus/agent-kit-provider-qwen-code";
export const AUGGIE = "@rivus/agent-kit-provider-auggie";
export const DROID = "@rivus/agent-kit-provider-droid";
export const COPILOT = "@rivus/agent-kit-provider-copilot";
export const GOOSE = "@rivus/agent-kit-provider-goose";
export const DIM = "@rivus/agent-kit-provider-dim";
const DSH = "@rivus/agent-kit-provider-dsh";
export const ZCODE = "@rivus/agent-kit-provider-zcode";

const ALL_PROVIDER_SERVICES: readonly string[] = [
  "identity",
  "discovery",
  "hooks",
  "install",
  "sessions",
  "usage",
  "acp"
];
const ALL_PROVIDER_SPI: readonly string[] = [CATALOG, DISCOVERY, HARNESS, SESSIONS, ACP];

function providerSpec(
  folder: string,
  overrides: {
    readonly services?: readonly string[];
    readonly spiImports?: readonly string[];
    readonly testsOnly?: readonly string[];
    readonly external?: readonly string[];
  } = {}
): ProviderSpec {
  return {
    folder,
    services: overrides.services ?? ALL_PROVIDER_SERVICES,
    spiImports: overrides.spiImports ?? ALL_PROVIDER_SPI,
    testsOnly: overrides.testsOnly ?? [TESTING],
    external: overrides.external ?? ["zod/mini"]
  };
}

export const PROVIDER_SPECS: Readonly<Record<string, ProviderSpec>> = {
  [CODEX]: providerSpec("codex", {
    services: [...ALL_PROVIDER_SERVICES, "quota"],
    spiImports: [...ALL_PROVIDER_SPI, QUOTA]
  }),
  [CLAUDE_CODE]: providerSpec("claude-code"),
  [GROK]: providerSpec("grok", { testsOnly: [TESTING, PLATFORM] }),
  [OPENCODE]: providerSpec("opencode", { testsOnly: [TESTING, PLATFORM_NODE] }),
  [GEMINI_CLI]: providerSpec("gemini-cli"),
  [CURSOR]: providerSpec("cursor", {
    services: ["identity", "discovery", "hooks", "install", "acp"],
    spiImports: [CATALOG, DISCOVERY, HARNESS, ACP]
  }),
  [PI]: providerSpec("pi"),
  [ZCODE]: providerSpec("zcode", { testsOnly: [TESTING, PLATFORM_NODE] }),
  [QODER]: providerSpec("qoder"),
  [GOOSE]: providerSpec("goose", { testsOnly: [TESTING, PLATFORM_NODE] }),
  [DIM]: providerSpec("dim", { testsOnly: [TESTING, PLATFORM_NODE] }),
  [KIMI]: providerSpec("kimi"),
  [AGY]: providerSpec("agy", {
    services: [...ALL_PROVIDER_SERVICES, "quota"],
    spiImports: [...ALL_PROVIDER_SPI, QUOTA]
  }),
  [COPILOT]: providerSpec("copilot"),
  [CLINE]: providerSpec("cline"),
  [KILO]: providerSpec("kilo", { testsOnly: [TESTING, PLATFORM_NODE] }),
  [AMP]: providerSpec("amp", {
    services: ["identity", "discovery", "hooks", "install"],
    spiImports: [CATALOG, DISCOVERY, HARNESS],
    external: []
  }),
  [QWEN_CODE]: providerSpec("qwen-code"),
  [AUGGIE]: providerSpec("auggie"),
  [DROID]: providerSpec("droid", {
    services: ["identity", "discovery", "hooks", "install", "acp"],
    spiImports: [CATALOG, DISCOVERY, HARNESS, ACP],
    external: []
  }),
  [DSH]: providerSpec("dsh", {
    services: ["identity", "discovery", "install", "sessions", "usage", "acp"],
    spiImports: [CATALOG, DISCOVERY, HARNESS, SESSIONS, ACP],
    testsOnly: [TESTING, PLATFORM_NODE]
  })
};

const HOOKS_SLIM_WORKSPACE: WorkspaceAccess = [
  { package: CATALOG, subpaths: ["spi"] },
  { package: HARNESS, subpaths: ["spi"] }
];
const USAGE_SLIM_WORKSPACE: WorkspaceAccess = [
  { package: CATALOG, subpaths: ["spi"] },
  { package: SESSIONS, subpaths: ["spi"] }
];
const USAGE_SLIM_IMPORTS = ["facts", "layout", "records-file", "records-dir"] as const;

// Slim provider sub-graphs: hooks and its facts helper stay isolated from sessions/install/discovery, and usage and
// its layout/records helpers stay isolated from hooks and full session translation.
export const PROVIDER_AREAS: Readonly<Record<string, AreaRule>> = {
  facts: {
    path: "src/facts.ts",
    imports: [],
    external: ["zod/mini"],
    workspace: [{ package: CATALOG, subpaths: ["spi"] }],
    nodeBuiltins: false
  },
  hooks: {
    path: "src/hooks.ts",
    imports: ["facts"],
    external: ["zod/mini"],
    workspace: HOOKS_SLIM_WORKSPACE,
    nodeBuiltins: false
  },
  layout: {
    path: "src/layout.ts",
    imports: USAGE_SLIM_IMPORTS,
    external: ["zod/mini"],
    workspace: USAGE_SLIM_WORKSPACE,
    nodeBuiltins: false
  },
  "records-file": {
    path: "src/records.ts",
    imports: USAGE_SLIM_IMPORTS,
    external: ["zod/mini"],
    workspace: USAGE_SLIM_WORKSPACE,
    nodeBuiltins: false
  },
  "records-dir": {
    path: "src/records",
    imports: USAGE_SLIM_IMPORTS,
    external: ["zod/mini"],
    workspace: USAGE_SLIM_WORKSPACE,
    nodeBuiltins: false
  },
  usage: {
    path: "src/usage.ts",
    imports: USAGE_SLIM_IMPORTS,
    external: ["zod/mini"],
    workspace: USAGE_SLIM_WORKSPACE,
    nodeBuiltins: false
  },
  src: {
    path: "src",
    imports: ["src", ...USAGE_SLIM_IMPORTS, "hooks", "usage"],
    external: true,
    workspace: "any",
    nodeBuiltins: false
  }
};

export function providerPackageRule(spec: ProviderSpec, areas: Readonly<Record<string, AreaRule>>): PackageRule {
  return {
    folder: `packages/providers/${spec.folder}`,
    external: spec.external,
    exports: Object.fromEntries(spec.services.map((service) => [service, "value" as const])),
    dependsOn: spec.spiImports.map((pkg): Dependency => ({ package: pkg, subpaths: ["spi"] })),
    contexts: {},
    areas
  };
}

export function agentMarkersPattern(root: string): string {
  return [
    ...new Set(
      Object.values(PROVIDER_SPECS).flatMap((spec) => {
        const factsPath = `packages/providers/${spec.folder}/src/facts.ts`;
        return extractAgentMarkers(factsPath, readFileSync(join(root, factsPath), "utf8"));
      })
    )
  ]
    .map((marker) => escapeRegExp(marker))
    .join("|");
}
