import type { Dependency, LayerRule, WorkspaceAccess } from "@perfectpan/lint-config/boundaries";

import {
  ACP,
  CATALOG,
  COST,
  DISCOVERY,
  HARNESS,
  PLATFORM,
  PLATFORM_NODE,
  PROVIDER_SPECS,
  QUOTA,
  REDACT,
  SESSIONS,
  SHELL,
  TESTING
} from "./providers.ts";

const KERNEL_GRANTS: WorkspaceAccess = [CATALOG, { package: SHELL, subpaths: ["catalog"] }];
const KERNEL_AND_TYPES: WorkspaceAccess = [
  CATALOG,
  { package: SHELL, subpaths: ["catalog"] },
  { package: "*", kind: "type" }
];
const DOMAIN_HIDDEN = [PLATFORM, PLATFORM_NODE, `${SHELL}/platform`, `${SHELL}/platform/effect`];

export const LAYERS: Readonly<Record<string, LayerRule>> = {
  // The domain does no IO, so it never sees the Platform port, not even its types, and never reaches the shared format
  // adapters inside it: domain/<concept>/ may not import any adapters/ folder, its own or another concept's.
  domain: {
    path: "domain",
    imports: ["domain", "lib"],
    external: false,
    workspace: KERNEL_AND_TYPES,
    hidden: DOMAIN_HIDDEN,
    upstream: "type",
    nodeBuiltins: false
  },
  // Shared external-format adapters live at domain/<concept>/adapters/. They may use domain concepts and the shared
  // kernel; agent-specific adapters live in providers.
  adapters: {
    path: "domain/*/adapters",
    imports: ["domain", "adapters", "lib"],
    external: true,
    workspace: KERNEL_GRANTS,
    upstream: "value",
    nodeBuiltins: false
  },
  application: {
    path: "application",
    imports: ["domain", "adapters", "application", "lib"],
    external: true,
    workspace: "any",
    upstream: "value",
    nodeBuiltins: false
  },
  infra: {
    path: "infra",
    imports: ["domain", "application", "infra", "lib"],
    external: true,
    workspace: "any",
    upstream: "value",
    nodeBuiltins: false
  },
  // Pure utilities have no domain or IO dependencies, even when their callers do.
  lib: {
    path: "lib",
    imports: ["lib"],
    external: ["zod/mini"],
    workspace: KERNEL_GRANTS,
    upstream: "value",
    nodeBuiltins: false
  },
  root: {
    path: ".",
    imports: ["domain", "adapters", "application", "infra", "lib", "root"],
    external: true,
    workspace: "any",
    upstream: "value",
    nodeBuiltins: false
  },
  // Sub-entry layers for @rivus/agent-kit-collab (src/<entry>/<layer>/), sharing layer direction across entries.
  "entry-domain": {
    path: "*/domain",
    imports: ["entry-domain", "entry-lib", "domain", "lib"],
    external: false,
    workspace: KERNEL_AND_TYPES,
    hidden: DOMAIN_HIDDEN,
    upstream: "type",
    nodeBuiltins: false,
    kindGated: false
  },
  "entry-adapters": {
    path: "*/domain/*/adapters",
    imports: ["entry-domain", "entry-adapters", "entry-lib", "domain", "adapters", "lib"],
    external: true,
    workspace: KERNEL_GRANTS,
    upstream: "value",
    nodeBuiltins: false,
    kindGated: false
  },
  "entry-application": {
    path: "*/application",
    imports: [
      "entry-domain",
      "entry-adapters",
      "entry-application",
      "entry-lib",
      "domain",
      "adapters",
      "application",
      "lib"
    ],
    external: true,
    workspace: "any",
    upstream: "value",
    nodeBuiltins: false,
    kindGated: false
  },
  "entry-infra": {
    path: "*/infra",
    imports: ["entry-domain", "entry-application", "entry-infra", "entry-lib", "domain", "application", "infra", "lib"],
    external: true,
    workspace: "any",
    upstream: "value",
    nodeBuiltins: false,
    kindGated: false
  },
  "entry-lib": {
    path: "*/lib",
    imports: ["entry-lib", "lib"],
    external: ["zod/mini"],
    workspace: KERNEL_GRANTS,
    upstream: "value",
    nodeBuiltins: false,
    kindGated: false
  },
  "collab-root": {
    path: ".",
    imports: [
      "entry-domain",
      "entry-adapters",
      "entry-application",
      "entry-infra",
      "entry-lib",
      "domain",
      "adapters",
      "application",
      "infra",
      "lib",
      "collab-root"
    ],
    external: true,
    workspace: "any",
    upstream: "value",
    nodeBuiltins: false,
    kindGated: false
  }
};

export const KINDS: Readonly<Record<string, readonly string[]>> = {
  context: ["adapters", "domain", "application", "infra", "lib", "root"],
  technical: ["infra", "lib"],
  collab: [
    "entry-adapters",
    "entry-domain",
    "entry-application",
    "entry-infra",
    "entry-lib",
    "adapters",
    "domain",
    "application",
    "infra",
    "lib",
    "collab-root"
  ]
};

export const SHELL_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  "src/catalog.ts": ["./providers/identity.js"],
  "src/acp.ts": ["./providers/acp.js", "./providers/types.js"],
  "src/discovery.ts": ["./providers/discovery.js", "./providers/identity.js", "./providers/types.js"],
  "src/harness/events.ts": ["../providers/hooks.js", "../providers/types.js"],
  "src/harness.ts": [
    "./providers/install.js",
    "./providers/hooks.js",
    "./providers/identity.js",
    "./providers/types.js"
  ],
  "src/providers/acp.ts": ["./merge.js", "./types.js"],
  "src/providers/builtin.ts": [
    "./types.js",
    "./identity.js",
    "./discovery.js",
    "./hooks.js",
    "./install.js",
    "./sessions.js",
    "./usage.js",
    "./acp.js"
  ],
  "src/providers/discovery.ts": ["./merge.js", "./types.js"],
  "src/providers/hooks.ts": ["./merge.js", "./types.js"],
  "src/providers/identity.ts": ["./merge.js", "./types.js"],
  "src/providers/install.ts": ["./merge.js", "./types.js"],
  "src/providers/merge.ts": ["./types.js"],
  "src/providers/sessions.ts": ["./merge.js", "./types.js"],
  "src/providers/unsupported.ts": ["./types.js", "./identity.js"],
  "src/providers/usage.ts": ["./merge.js", "./types.js"],
  "src/providers.ts": ["./providers/types.js", "./providers/builtin.js"],
  "src/quota.ts": ["./providers/quota.js"],
  "src/sessions.ts": ["./providers/sessions.js", "./providers/identity.js", "./providers/types.js"],
  "src/testing.ts": ["./providers/hooks.js", "./providers/identity.js", "./providers/types.js"],
  "src/transcript/usage.ts": ["../providers/usage.js", "../providers/identity.js", "../providers/types.js"],
  "src/transcript.ts": [
    "./providers/sessions.js",
    "./providers/usage.js",
    "./providers/identity.js",
    "./providers/types.js"
  ]
};

export const SHELL_EXPORTS: Readonly<Record<string, "value">> = {
  acp: "value",
  catalog: "value",
  cost: "value",
  "cost/prices": "value",
  discovery: "value",
  harness: "value",
  "harness/events": "value",
  node: "value",
  "node/effect": "value",
  platform: "value",
  "platform/effect": "value",
  providers: "value",
  quota: "value",
  redact: "value",
  sessions: "value",
  testing: "value",
  "testing/effect": "value",
  transcript: "value",
  "transcript/usage": "value"
};

export const SHELL_DEPENDS_ON: readonly Dependency[] = [
  { package: PLATFORM, subpaths: ["public", "public/effect"] },
  { package: PLATFORM_NODE, subpaths: ["public", "public/effect"] },
  { package: CATALOG, subpaths: ["public"] },
  { package: SESSIONS, subpaths: ["public"] },
  { package: DISCOVERY, subpaths: ["public"] },
  { package: HARNESS, subpaths: ["public", "public/events", "public/install", "public/+([a-z0-9-])"] },
  { package: COST, subpaths: ["public", "public/prices"] },
  { package: QUOTA, subpaths: ["public"] },
  { package: ACP, subpaths: ["public", "public/profiles"] },
  { package: TESTING, subpaths: ["public", "public/effect"] },
  { package: REDACT, subpaths: ["public"] },
  ...Object.entries(PROVIDER_SPECS).flatMap(([name, spec]): Dependency[] =>
    spec.services.map((service) => ({
      package: name,
      subpaths: [service],
      from: [`src/providers/${service}.ts`]
    }))
  )
];
