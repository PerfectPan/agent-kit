/**
 * The cases that `run-lint-cases.ts` lints: for every boundary rule of `lint.ts`, violating cases with the one rule
 * id each must report and allowed cases that must report nothing. Paths are package-relative; `fresh` names a new file
 * in the given folder, so a case keeps the folder's layer without editing a real file.
 */
import { allowed, rejects, fresh, type Case } from "./case.ts";
import { providerCases } from "./provider-cases.ts";
import { spiCases } from "./spi-cases.ts";
import { libCases } from "./lib-cases.ts";
import { siblingEntryCases } from "./sibling-entry-cases.ts";

import { allowedCases } from "./allowed-cases.ts";
import { markerAndSyntaxCases } from "./marker-and-syntax-cases.ts";
import { sessionsViolationCases } from "./sessions-violation-cases.ts";
import { shellAndEffectCases } from "./shell-and-effect-cases.ts";

const SHELL = "@rivus/agent-kit";

export const cases: Case[] = [
  ...spiCases,
  ...siblingEntryCases,
  ...providerCases,
  ...libCases,
  allowed(
    "collab root domain: catalog value",
    "agent-kit-collab",
    fresh("src/domain/x"),
    `export { ok } from "${SHELL}/catalog";`
  ),
  allowed(
    "collab root adapters: zod/mini",
    "agent-kit-collab",
    fresh("src/domain/probe/adapters/x"),
    `export * as z from "zod/mini";`
  ),
  rejects(
    "collab root domain: platform import",
    "agent-kit-collab",
    fresh("src/domain/x"),
    `export { splitLines } from "${SHELL}/platform";`,
    "layer"
  ),
  rejects(
    "collab root domain: npm import",
    "agent-kit-collab",
    fresh("src/domain/x"),
    `export * as z from "zod/mini";`,
    "external-dependency"
  ),
  allowed(
    "shell entry: lowercase numeric hyphenated public subpath",
    "agent-kit",
    fresh("src/x"),
    'export { probe } from "@rivus/agent-kit-harness/public/probe-1";'
  ),
  rejects(
    "shell entry: invalid public subpath",
    "agent-kit",
    fresh("src/x"),
    'export { probe } from "@rivus/agent-kit-harness/public/Foo_Bar.js";',
    "shell-entry"
  ),
  ...allowedCases,
  ...sessionsViolationCases,
  ...shellAndEffectCases,
  ...markerAndSyntaxCases
];
