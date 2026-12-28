import { boundaries, type Layer, type PackageRule } from "./boundaries.ts";

export interface Project {
  readonly name: string;
  /** Repository-relative POSIX folder, such as `packages/sessions`. */
  readonly folder: string;
}

/** The parts of the plugin's selectors that the policies use; `boundaryLintOf` checks them against its types. */
interface ModuleSelector {
  readonly origin?: string | string[];
  readonly source?: string | string[];
  readonly internalPath?: string | string[] | null;
}
interface Entity {
  readonly element?: { readonly type?: string; readonly isUnknown?: boolean; readonly path?: null };
  readonly file?: { readonly path?: string | string[]; readonly categories?: string };
  readonly module?: ModuleSelector;
}
interface Effect {
  readonly to: Entity | Entity[];
  readonly dependency?: {
    readonly kind?: "type" | "value";
    readonly source?: string | string[];
    readonly nodeKind?: string;
  };
}
export interface Policy {
  readonly from: Entity;
  readonly allow?: Effect;
  readonly disallow?: Effect;
  readonly message?: string;
}

const MANIFEST = "infra/architecture/boundaries.ts";
/** `adapters` comes first: its folder sits inside `domain/`, and the first matching element wins. */
export const LAYERS: readonly Layer[] = ["adapters", "domain", "application", "infra", "lib"];
const TECHNICAL_LAYERS: readonly Layer[] = ["infra", "lib"];
const EFFECT_MODULES = [...boundaries.effect.modules];
const EFFECT_ENTRY = boundaries.effect.workspaceEntry.slice(1);
export const IMPORT_TYPE = "import-type";

const siblingEntries = new Map(Object.entries(boundaries.packages).map(([name, rule]) => [name, rule.siblingEntries]));

/** Packages that shells bundle and re-export: declared, without published entries of their own. */
const internalNames = Object.entries(boundaries.packages)
  .filter(([, rule]) => rule.entries === undefined)
  .map(([name]) => name);

export const isShell = (name: string): boolean => boundaries.shells.includes(name);

export function workspaceNamesOf(projects: readonly Project[]): string[] {
  return [...new Set([...internalNames, ...boundaries.shells, ...projects.map(({ name }) => name)])];
}

export const braces = (items: readonly string[]): string =>
  items.length === 1 ? (items[0] ?? "") : `{${items.join(",")}}`;
export const typeOf = (project: Project, kind: string): string =>
  `${project.folder.slice("packages/".length)}:${kind === "src" && boundaries.packages[project.name]?.providerServices ? "provider" : kind}`;
const element = (project: Project, kind: string): Entity => ({ element: { type: typeOf(project, kind) } });
const local = (project: Project, kind = "*"): Entity => ({ ...element(project, kind), module: { origin: "local" } });
const external = (module: ModuleSelector = {}): Entity => ({ module: { origin: "external", ...module } });

/**
 * Node built-ins. The plugin looks a specifier up in `builtinModules` without its `node:` prefix, so it files the
 * prefix-only built-ins, such as `node:sqlite`, as external packages.
 */
const NODE_BUILTINS: Entity[] = [{ module: { origin: "core" } }, external({ source: "node:*" })];

interface Target {
  readonly plain: ModuleSelector[];
  readonly effect: ModuleSelector[];
}

/**
 * The internal packages a package may import and the specifiers that reach them: the public entry (and its Effect
 * entry) for each of `dependsOn`, or the shell entries of `publicImports` mapped to the package they publish.
 */
function targetsOf(rule: PackageRule): Map<string, Target> {
  const targets = new Map<string, Target>();
  const add = (name: string, kind: keyof Target, module: ModuleSelector) => {
    const target = targets.get(name) ?? { plain: [], effect: [] };
    target[kind].push(module);
    targets.set(name, target);
  };
  if (rule.publicImports === undefined) {
    for (const name of rule.dependsOn) {
      for (const entry of siblingEntries.get(name) ?? []) {
        add(name, entry === EFFECT_ENTRY ? "effect" : "plain", { source: name, internalPath: entry });
      }
    }
    for (const name of rule.spiImports ?? []) {
      if (boundaries.packages[name]?.spi) {
        add(name, "plain", { source: name, internalPath: "spi" });
      }
    }
    return targets;
  }
  for (const [specifier, published] of Object.entries(rule.publicImports)) {
    const shell = boundaries.shells.find((name) => specifier.startsWith(`${name}/`));
    if (shell !== undefined && rule.dependsOn.includes(shell)) {
      const module = { source: shell, internalPath: specifier.slice(shell.length + 1) };
      const isEffect = published.endsWith(boundaries.effect.workspaceEntry);
      add(
        isEffect ? published.slice(0, -boundaries.effect.workspaceEntry.length) : published,
        isEffect ? "effect" : "plain",
        module
      );
    }
  }
  return targets;
}

const modulesOf = (targets: Iterable<Target>): Entity[] =>
  [...targets].flatMap(({ plain, effect }) => [...plain, ...effect].map((module) => external(module)));

/** Root-relative patterns for the package-relative prefixes of `effect.allowedPaths`. */
const effectPathsOf = (project: Project): string[] =>
  (boundaries.effect.allowedPaths[project.name] ?? []).map((prefix) =>
    prefix.endsWith("/") ? `${project.folder}/${prefix}**` : `${project.folder}/${prefix}`
  );

function shellPolicies(project: Project): Policy[] {
  return [
    {
      from: element(project, "src"),
      disallow: { to: [external(), { module: { origin: ["local", "core"] } }] },
      message: `[shell-entry] {{dependency.source}}: import an internal package's public entry or a declared local binding, "<package>/public[/<name>]"`
    },
    {
      from: element(project, "src"),
      allow: {
        to: external({
          source: internalNames.filter((name) => boundaries.packages[name]?.providerServices === undefined),
          internalPath: ["public", "public/+([a-z0-9-])"]
        })
      }
    },
    ...Object.entries(boundaries.packages).flatMap(([name, rule]): Policy[] =>
      (rule.providerServices ?? []).map((service): Policy => ({
        from: { ...element(project, "src"), file: { path: `${project.folder}/src/providers/${service}.ts` } },
        allow: { to: external({ source: name, internalPath: service }) }
      }))
    ),
    ...Object.entries(boundaries.shellImports).map(([file, sources]): Policy => ({
      from: { ...element(project, "src"), file: { path: `${project.folder}/${file}` } },
      allow: { to: local(project), dependency: { source: [...sources] } }
    }))
  ];
}

/** Messages for what no later policy allows: npm packages, workspace packages, and relative imports. */
function forbiddenByDefault(project: Project, rule: PackageRule, workspaceNames: readonly string[]): Policy[] {
  const all = element(project, "*");
  return [
    {
      from: all,
      disallow: { to: external() },
      message: `[external-dependency] {{dependency.source}}: not in the external allowlist of ${project.name}, which lists exact specifiers (${MANIFEST})`
    },
    {
      from: element(project, "domain"),
      disallow: { to: external() },
      message: "[external-dependency] {{dependency.source}}: domain/ may not import npm packages"
    },
    {
      from: all,
      disallow: { to: external({ source: [...workspaceNames] }) },
      message: `[package-dependency] {{dependency.source}}: ${project.name} may not depend on {{to.module.source}} (see ${MANIFEST})`
    },
    ...(rule.testsOnly ?? []).map((name): Policy => ({
      from: all,
      disallow: { to: external({ source: name }) },
      message: `[package-dependency] {{dependency.source}}: only the tests of ${project.name} may use ${name} (see ${MANIFEST})`
    })),
    {
      from: all,
      disallow: { to: local(project) },
      message: "[layer] {{dependency.source}}: {{from.element.type}} may not import {{to.element.type}}"
    },
    {
      from: all,
      disallow: {
        to: [
          { element: { type: `!${typeOf(project, "*")}` }, module: { origin: "local" } },
          { element: { isUnknown: true }, module: { origin: "local" } }
        ]
      },
      message: `[relative-escape] {{dependency.source}}: leaves ${project.name}; import another package by its name`
    },
    {
      from: all,
      disallow: { to: { element: { isUnknown: true, path: null }, module: { origin: "local" } } },
      message: "[unresolved] {{dependency.source}}: the import resolver found no file"
    }
  ];
}

function allowed(project: Project, rule: PackageRule, targets: Map<string, Target>): Policy[] {
  const activeLayers: readonly Layer[] = rule.kind === "technical" ? TECHNICAL_LAYERS : LAYERS;
  const kinds = ["src", ...activeLayers] as const;
  const workspace = kinds.flatMap((kind): Policy[] => {
    const mode = kind === "src" ? "any" : boundaries.layers[kind].workspace;
    const hidden = kind === "src" ? [] : (boundaries.layers[kind].hidden ?? []);
    return [...targets].flatMap(([name, target]): Policy[] => {
      if (mode === "any" || name === boundaries.sharedKernel) {
        return [{ from: element(project, kind), allow: { to: modulesOf([target]) } }];
      }
      return mode === "kernel-and-types" && !hidden.includes(name)
        ? [{ from: element(project, kind), allow: { to: modulesOf([target]), dependency: { kind: "type" } } }]
        : [];
    });
  });
  const everywhere = rule.external.filter((specifier) => rule.externalOnlyIn?.[specifier] === undefined);
  const npm = kinds.flatMap((kind): Policy[] => {
    const layer = kind === "src" ? true : boundaries.layers[kind].external;
    const sources = everywhere.filter((specifier) => layer === true || (layer !== false && layer.includes(specifier)));
    return sources.length === 0
      ? []
      : [{ from: element(project, kind), allow: { to: external(), dependency: { source: sources } } }];
  });
  const effectPaths = effectPathsOf(project);
  return [
    {
      from: element(project, "src"),
      allow: {
        to:
          rule.kind === "technical"
            ? [local(project, "src"), ...TECHNICAL_LAYERS.map((target) => local(project, target))]
            : local(project)
      }
    },
    ...activeLayers.map((layer): Policy => ({
      from: element(project, layer),
      allow: {
        to: boundaries.layers[layer].layers
          .filter((target) => activeLayers.includes(target))
          .map((target) => local(project, target))
      }
    })),
    ...workspace,
    ...npm,
    ...Object.entries(rule.externalOnlyIn ?? {}).map(([specifier, files]): Policy => ({
      from: { file: { path: files.map((file) => `${project.folder}/${file}`) } },
      allow: { to: external(), dependency: { source: specifier } }
    })),
    ...(effectPaths.length === 0
      ? []
      : [{ from: { file: { path: effectPaths } }, allow: { to: external({ source: EFFECT_MODULES }) } }]),
    // Node built-ins are left to import/no-nodejs-modules.
    { from: element(project, "*"), allow: { to: NODE_BUILTINS } }
  ];
}

/** Restrictions over the allowed imports, in increasing precedence, so that the most specific rule id names a violation. */
function restricted(
  project: Project,
  rule: PackageRule,
  targets: Map<string, Target>,
  workspaceNames: readonly string[]
): Policy[] {
  const all = element(project, "*");
  const kernel = boundaries.sharedKernel;
  const effectPaths = effectPathsOf(project);
  const layerRestrictions = LAYERS.flatMap((layer): Policy[] => {
    const { workspace, hidden = [] } = boundaries.layers[layer];
    const others = [...targets].filter(([name]) => name !== kernel);
    const visible = others.filter(([name]) => !hidden.includes(name)).map(([, target]) => target);
    const invisible = others.filter(([name]) => hidden.includes(name)).map(([, target]) => target);
    const from = element(project, layer);
    const policies: Policy[] = [];
    if (workspace === "kernel" && visible.length > 0) {
      policies.push({
        from,
        disallow: { to: modulesOf(visible) },
        message: `[layer] {{dependency.source}}: ${layer}/ may only import the shared kernel ${kernel}`
      });
    }
    if (workspace === "kernel-and-types" && visible.length > 0) {
      policies.push({
        from,
        disallow: { to: modulesOf(visible), dependency: { kind: "value" } },
        message: `[layer] {{dependency.source}}: ${layer}/ may only use import type / export type from {{to.module.source}}`
      });
    }
    if (invisible.length > 0) {
      policies.push({
        from,
        disallow: { to: modulesOf(invisible) },
        message: `[layer] {{dependency.source}}: ${layer}/ may not import it, not even its types`
      });
    }
    return policies;
  });
  const shellEntries =
    rule.publicImports === undefined
      ? [external({ source: [...boundaries.shells] })]
      : boundaries.shells.flatMap((shell) => {
          const entries = Object.keys(rule.publicImports ?? {})
            .filter((specifier) => specifier.startsWith(`${shell}/`))
            .map((specifier) => specifier.slice(shell.length + 1));
          return [
            external({ source: shell, internalPath: null }),
            external({ source: shell, internalPath: entries.length === 0 ? "**" : `!${braces(entries)}` })
          ];
        });
  return [
    ...(rule.typesOnly ?? []).map((name): Policy => ({
      from: all,
      disallow: {
        to: modulesOf([...targets].filter(([target]) => target === name).map(([, target]) => target)),
        dependency: { kind: "value" }
      },
      message: `[types-only] {{dependency.source}}: ${project.name} may only use import type / export type from ${name} (see ${MANIFEST})`
    })),
    ...layerRestrictions,
    ...Object.entries(rule.externalOnlyIn ?? {}).map(([specifier, files]): Policy => ({
      from: { ...all, file: { path: `!${braces(files.map((file) => `${project.folder}/${file}`))}` } },
      disallow: { to: external(), dependency: { source: specifier } },
      message: `[external-dependency] {{dependency.source}}: only ${files.join(", ")} of ${project.name} may import it (${MANIFEST})`
    })),
    ...workspaceNames
      .filter((name) => !isShell(name) && !boundaries.packages[name]?.providerServices)
      .flatMap((name): Policy[] => {
        const entries = siblingEntries.get(name) ?? [];
        const choices = [...entries, ...(boundaries.packages[name]?.spi ? ["spi"] : [])];
        return [
          {
            from: all,
            disallow: { to: external({ source: name, internalPath: null }) },
            message: `[package-dependency] {{dependency.source}}: bare package imports are not allowed; use an explicit entry (${choices.map((entry) => `${name}/${entry}`).join(", ")}) with the required dependency or SPI access`
          },
          {
            from: all,
            disallow: { to: external({ source: name, internalPath: `!${braces([...entries, "spi"])}` }) },
            message: `[deep-import] {{dependency.source}}: import an entry listed under the target package's siblingEntries or a declared SPI entry in ${MANIFEST}`
          }
        ];
      }),
    {
      from: all,
      disallow: {
        to: external({
          source: workspaceNames.filter((name) => !rule.spiImports?.includes(name) || !boundaries.packages[name]?.spi),
          internalPath: "spi"
        })
      },
      message: `[spi-import] {{dependency.source}}: declare the dependency's SPI access under spiImports in ${MANIFEST}`
    },
    {
      from: effectPaths.length === 0 ? all : { ...all, file: { path: `!${braces(effectPaths)}` } },
      disallow: {
        to: [
          external({ source: EFFECT_MODULES }),
          ...(rule.publicImports === undefined
            ? [...siblingEntries].flatMap(([name, entries]) =>
                entries
                  .filter((entry) => entry === EFFECT_ENTRY)
                  .map((entry) => external({ source: name, internalPath: entry }))
              )
            : [...targets.values()].flatMap(({ effect }) => effect.map((module) => external(module)))),
          { ...local(project), file: { categories: "effect-entry" } }
        ]
      },
      message: `[effect] {{dependency.source}}: Effect is only allowed in the paths listed under effect in ${MANIFEST}`
    },
    {
      from: all,
      disallow: { to: shellEntries },
      message: `[public-entry] {{dependency.source}}: import one of the public entries of {{to.module.source}} listed under publicImports in ${MANIFEST}`
    },
    // import/no-nodejs-modules does not see `import("node:…")` types.
    ...(rule.nodeBuiltins === true
      ? []
      : [
          {
            from: all,
            disallow: { to: NODE_BUILTINS, dependency: { nodeKind: IMPORT_TYPE } },
            message: "[node-builtin] {{dependency.source}}: only the Node platform package may import Node built-ins"
          }
        ])
  ];
}

export function policiesOf(project: Project, workspaceNames: readonly string[]): Policy[] {
  if (isShell(project.name)) {
    return shellPolicies(project);
  }
  const rule = boundaries.packages[project.name];
  if (rule === undefined) {
    return [];
  }
  const targets = targetsOf(rule);
  return [
    ...forbiddenByDefault(project, rule, workspaceNames),
    ...allowed(project, rule, targets),
    ...restricted(project, rule, targets, workspaceNames),
    ...(rule.providerServices === undefined
      ? []
      : Object.entries({
          hooks: {
            local: ["facts.ts"],
            external: ["@rivus/agent-kit-catalog/spi", "@rivus/agent-kit-harness/spi", "zod/mini"]
          },
          usage: {
            local: ["facts.ts", "layout.ts", "records.ts", "records/**"],
            external: ["@rivus/agent-kit-catalog/spi", "@rivus/agent-kit-sessions/spi", "zod/mini"]
          }
        }).flatMap(([service, imports]): Policy[] => {
          // Constrain the whole allowed local set, so a helper cannot reintroduce a forbidden service. Resolved
          // paths keep nested records helpers independent of how many ../ segments their imports need.
          const paths = imports.local.map((path) => `${project.folder}/src/${path}`);
          const from = {
            ...element(project, "src"),
            file: { path: [`${project.folder}/src/${service}.ts`, ...paths] }
          };
          return [
            {
              from,
              disallow: {
                to: [external(), { module: { origin: "core" } }],
                dependency: { source: `!${braces(imports.external)}` }
              },
              message: `[provider-entry] {{dependency.source}}: ${service} must keep its slim import graph`
            },
            {
              from,
              disallow: {
                to: { ...local(project), file: { path: `!${braces(paths)}` } }
              },
              message: `[provider-entry] {{dependency.source}}: ${service} must keep its slim import graph`
            }
          ];
        }))
  ];
}
