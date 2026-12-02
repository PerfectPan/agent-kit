import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { builtinProviders } from "@rivus/agent-kit/providers";
import { describe, expect, it } from "vite-plus/test";

import { AGENT_IDENTITY } from "./agent-identity.ts";

const DOCS_DIR = resolve(import.meta.dirname, "../../../content/docs");
const readDoc = (lang: "en" | "zh", relPath: string): string => readFileSync(resolve(DOCS_DIR, lang, relPath), "utf8");

// The support table renders one row per built-in provider and throws inside a Suspense boundary when one has no
// identity, which the prerender reports as a page without its table, not as a failure.
it("lists an identity for every built-in provider", () => {
  expect(new Set(AGENT_IDENTITY.map((agent) => agent.id))).toEqual(
    new Set(builtinProviders.map((provider) => provider.id))
  );
});

describe("prose docs stay in sync with builtinProviders", () => {
  const totalCount = builtinProviders.length;
  const acpCount = builtinProviders.filter((provider) => provider.acp !== undefined).length;
  const noUsageNames = builtinProviders
    .filter((provider) => provider.usage === undefined)
    .map((provider) => provider.identity?.displayName ?? provider.id);
  const noHooksNames = builtinProviders
    .filter((provider) => provider.hooks === undefined)
    .map((provider) => provider.identity?.displayName ?? provider.id);
  const noAcpNames = builtinProviders
    .filter((provider) => provider.acp === undefined)
    .map((provider) => provider.identity?.displayName ?? provider.id);

  it.each(["en", "zh"] as const)("%s/index.mdx states the current built-in agent count", (lang) => {
    const body = readDoc(lang, "index.mdx");
    expect(body).toContain(lang === "en" ? `${totalCount} built-in Agents` : `${totalCount} 个主流 Agent`);
  });

  it.each(["en", "zh"] as const)("%s/connection/acp.mdx matches built-in ACP profile count and exclusions", (lang) => {
    const body = readDoc(lang, "connection/acp.mdx");
    expect(body).toContain(lang === "en" ? `${acpCount} profiles in total` : `全部 ${acpCount} 个内置 Agent`);
    for (const name of noAcpNames) {
      expect(body).toContain(name);
    }
  });

  it.each(["en", "zh"] as const)("%s/agents.mdx and token-usage.mdx name every usage and hook exclusion", (lang) => {
    const agentsBody = readDoc(lang, "agents.mdx");
    const usageBody = readDoc(lang, "connection/token-usage.mdx");
    for (const name of noUsageNames) {
      expect(agentsBody).toContain(name);
      expect(usageBody).toContain(name);
    }
    for (const name of noHooksNames) {
      expect(agentsBody).toContain(name);
    }
  });
});
