import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import * as z from "zod/mini";

import { budgetsFromLimits, factsFromLimits, type SizeLimitEntry } from "./entry-budgets.ts";
import { supportFromProviders } from "./support.ts";

const require = createRequire(import.meta.url);
const landingFactsId = "virtual:landing-facts";
const SizeLimitModuleSchema = z.object({ default: z.array(z.unknown()) });
const SizeLimitEntrySchema = z.object({ name: z.string(), limit: z.string() });
const PackageMetaSchema = z.object({ version: z.string(), license: z.string() });

/**
 * Node 24 strips types, so a package's `.size-limit.ts` loads as a value. The package is found by name: Vite
 * bundles this file into a temporary config module, so paths relative to it would not point at the source tree.
 */
async function importSizeLimits(packageName: string): Promise<readonly SizeLimitEntry[]> {
  const url = pathToFileURL(join(dirname(require.resolve(`${packageName}/package.json`)), ".size-limit.ts"));
  const imported = z.safeParse(SizeLimitModuleSchema, await import(url.href));
  if (!imported.success) {
    throw new Error(`Size-limit module ${url.pathname} has no default array`);
  }
  return imported.data.default.map((raw): SizeLimitEntry => {
    const entry = z.safeParse(SizeLimitEntrySchema, raw);
    if (!entry.success) {
      throw new Error(`Size-limit module ${url.pathname} has an entry without a string name and limit`);
    }
    return entry.data;
  });
}

export function landingFactsPlugin() {
  const resolved = `\0${landingFactsId}`;
  return {
    name: "landing-facts",
    resolveId(source: string) {
      if (source === landingFactsId) {
        return resolved;
      }
      return undefined;
    },
    async load(source: string) {
      if (source !== resolved) {
        return undefined;
      }
      const { builtinProviders } = await import("@rivus/agent-kit/providers");
      const kit = await importSizeLimits("@rivus/agent-kit");
      const collab = await importSizeLimits("@rivus/agent-kit-collab");
      const pkg = z.safeParse(
        PackageMetaSchema,
        JSON.parse(readFileSync(require.resolve("@rivus/agent-kit/package.json"), "utf8"))
      );
      if (!pkg.success) {
        throw new Error("@rivus/agent-kit/package.json is missing string version or license");
      }
      const facts = {
        support: supportFromProviders(builtinProviders),
        budgets: budgetsFromLimits(kit, collab),
        version: pkg.data.version,
        license: pkg.data.license,
        ...factsFromLimits(kit, collab)
      };
      return `export const landingFacts = ${JSON.stringify(facts)};`;
    }
  };
}
