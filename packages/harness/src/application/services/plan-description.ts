import { definedFields, type CodingAgentId } from "@rivus/agent-kit-catalog/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";

import type { DroppedHook } from "../../domain/bundle/services/hook-placement.js";
import type { InstallAdapters, InstallContext } from "../../domain/bundle/spi/install-adapter.js";
import type { BundleRef } from "../../domain/bundle/value-objects/bundle.js";
import type { InstallPlan as PlanAggregate } from "../../domain/install-plan/aggregates/install-plan.js";
import type { ForeignHookObservation } from "../../domain/install-plan/services/legacy-ownership.js";
import type { LegacyHookSource } from "../../domain/install-plan/factories/plan-evidence-scope.js";
import { registrationCommands } from "../../domain/install-plan/services/registration-commands.js";
import type { ObservedArtifact } from "../../domain/install-plan/spi/observed-artifact.js";
import {
  type ArtifactLocatorSnapshot,
  type LocatorKey,
  locatorKey
} from "../../domain/install-plan/value-objects/artifact-locator.js";
import type { PlanStep } from "../../domain/install-plan/value-objects/plan-step.js";
import type { Ledger } from "../../domain/ledger/aggregates/ledger.js";
import type { ArtifactContent } from "../../domain/ledger/value-objects/content-hash.js";
import {
  ArtifactFiles,
  type ArtifactFailure,
  type ArtifactIoFailure,
  LedgerRepository,
  type LedgerScope
} from "../ports.js";
import type { InstallPlan, PlannedCommand, PlannedFileChange } from "./install-plan-handle.js";
import type { LedgerReadError } from "./ledger-session.js";
import { scanLegacy } from "./legacy-scan.js";
import { observe, registrationLookup } from "./observe.js";
import { resolveIo } from "./resolve-path.js";

export interface ObservedPlanTargets {
  readonly locators: ReadonlyMap<LocatorKey, ArtifactLocatorSnapshot>;
  readonly observed: ReadonlyMap<LocatorKey, ObservedArtifact>;
  readonly foreignHooks: readonly ForeignHookObservation[];
  readonly sourceMarkers: ReadonlyMap<ObservedArtifact, readonly string[]>;
}

/** Observes the plan's target locators and scans legacy sources with first-source-wins marker ownership. */
export function observePlanTargets(
  evidenceScope: {
    readonly locators: readonly ArtifactLocatorSnapshot[];
    readonly scanLegacy: boolean;
    readonly legacySources: readonly LegacyHookSource[];
  },
  setup: { readonly adapters: InstallAdapters; readonly context: InstallContext }
): Effect.Effect<ObservedPlanTargets, ArtifactFailure, ArtifactFiles | PlatformService> {
  return Effect.gen(function* () {
    const locators = new Map<LocatorKey, ArtifactLocatorSnapshot>();
    for (const locator of evidenceScope.locators) {
      locators.set(locatorKey(locator), locator);
    }
    const observed = new Map<LocatorKey, ObservedArtifact>();
    for (const [key, locator] of locators) {
      const found = yield* observe(locator, registrationLookup(setup.adapters, setup.context));
      if (found !== undefined) {
        observed.set(key, found);
      }
    }
    const foreignHooks: ForeignHookObservation[] = [];
    const sourceMarkers = new Map<ObservedArtifact, readonly string[]>();
    /** The locators whose classification a source has claimed, so the first one decides what the markers are. */
    const claimedBySource = new Set<LocatorKey>();
    if (evidenceScope.scanLegacy && evidenceScope.legacySources.length > 0) {
      for (const observation of yield* scanLegacy(evidenceScope.legacySources)) {
        const found = observation.observed;
        if (observation.runner !== undefined && observation.event !== undefined) {
          foreignHooks.push({ observed: found, runner: observation.runner, event: observation.event });
        }
        const key = locatorKey(found.locator);
        const retained = observed.get(key);
        if (retained === undefined) {
          observed.set(key, found);
          if (observation.markers !== undefined) {
            sourceMarkers.set(found, observation.markers);
          }
        } else if (!claimedBySource.has(key)) {
          // The locator was already observed as a desired or held Artifact, and a source also found it: the first
          // source to reach the locator claims its classification — a scoped source's markers govern it, and an
          // unscoped source's claim keeps the bundle's fallback against a later scoped one — so the judgment here
          // stays what the read-only listing's first-wins would give the same file.
          claimedBySource.add(key);
          if (observation.markers !== undefined) {
            sourceMarkers.set(retained, observation.markers);
          }
        }
      }
    }
    return { locators, observed, foreignHooks, sourceMarkers };
  });
}

/** The paths that are symlinks themselves, with what they point to, found without following them. */
export function linkedPaths(
  paths: readonly string[]
): Effect.Effect<Readonly<Record<string, string>>, ArtifactIoFailure, PlatformService> {
  return Effect.gen(function* () {
    const { fs } = yield* PlatformService;
    const linked: Record<string, string> = {};
    for (const path of paths) {
      const target = yield* Effect.tryPromise({
        try: async () => ((await fs.stat(path))?.kind === "symlink" ? ((await fs.realpath(path)) ?? path) : undefined),
        catch: (cause) => resolveIo(path, cause)
      });
      if (target !== undefined) {
        linked[path] = target;
      }
    }
    return linked;
  });
}

/**
 * The content a step leaves at its target, or `undefined` when it leaves nothing or does not write there.
 * The executor resolves a restored pre-image from its blob reference.
 */
function contentAfter(
  scope: LedgerScope,
  step: PlanStep,
  ledger: Ledger
): Effect.Effect<ArtifactContent | undefined, LedgerReadError, LedgerRepository> {
  return Effect.gen(function* () {
    const after = step.contentAfter(ledger.entry(step.locator)?.preImage);
    if (after === undefined || "desired" in after) {
      return after?.desired;
    }
    return yield* (yield* LedgerRepository).getPreImage(scope, after.preImage);
  });
}

function isArtifactRecord(content: ArtifactContent | undefined): content is Readonly<Record<string, ArtifactContent>> {
  // Narrows the known ArtifactContent union to its directory record variant.
  return content !== null && content !== undefined && typeof content === "object" && !Array.isArray(content);
}

/** A directory's content as files by relative path; nothing for anything else. */
function filesOf(content: ArtifactContent | undefined): Readonly<Record<string, ArtifactContent>> {
  return isArtifactRecord(content) ? content : {};
}

function textOf(content: ArtifactContent | undefined): string | undefined {
  return typeof content === "string" ? content : content === undefined ? undefined : JSON.stringify(content);
}

/** Each file's text before and after, and the command lines, for the steps that change something on disk. */
export function describePlan(
  scope: LedgerScope,
  aggregate: PlanAggregate,
  ledger: Ledger,
  observed: ReadonlyMap<LocatorKey, ObservedArtifact>,
  input: {
    readonly agents: readonly CodingAgentId[];
    readonly setup: { readonly adapters: InstallAdapters; readonly context: InstallContext };
    readonly droppedHooks: readonly DroppedHook[];
  }
): Effect.Effect<Omit<InstallPlan, "status">, ArtifactFailure | LedgerReadError, ArtifactFiles | LedgerRepository> {
  return Effect.gen(function* () {
    const files = yield* ArtifactFiles;
    const changes: PlannedFileChange[] = [];
    const commands: PlannedCommand[] = [];
    const entryChanges = new Map<
      string,
      { format: "json" | "toml"; changes: { locator: ArtifactLocatorSnapshot; content: ArtifactContent | undefined }[] }
    >();
    for (const step of aggregate.steps) {
      if (!step.touchesDisk()) {
        continue;
      }
      const { locator } = step;
      const after = yield* contentAfter(scope, step, ledger);
      const before = observed.get(locatorKey(locator))?.content;
      switch (locator.kind) {
        case "json-entry":
        case "toml-entry": {
          const format = locator.kind === "toml-entry" ? "toml" : "json";
          const pending = entryChanges.get(locator.path) ?? { format, changes: [] };
          pending.changes.push({ locator, content: after });
          entryChanges.set(locator.path, pending);
          break;
        }
        case "dir": {
          const was = filesOf(before);
          const will = filesOf(after);
          for (const name of [...new Set([...Object.keys(was), ...Object.keys(will)])].toSorted()) {
            const beforeText = textOf(was[name]);
            const afterText = textOf(will[name]);
            if (beforeText !== afterText) {
              changes.push(
                definedFields({
                  path: `${locator.path}/${name}`,
                  before: beforeText,
                  after: afterText
                })
              );
            }
          }
          break;
        }
        case "cli-registration": {
          const commandsForStep = registrationCommands(step.toSnapshot(), ledger.entry(locator));
          if (commandsForStep === undefined || commandsForStep.purposes.length === 0) {
            break;
          }
          const registration = registrationLookup(input.setup.adapters, input.setup.context)(locator);
          if (registration !== undefined) {
            for (const purpose of commandsForStep.purposes) {
              commands.push({ agent: commandsForStep.agent, ...registration[purpose], purpose, locator });
            }
          }
          break;
        }
        default: {
          const beforeText = textOf(before);
          const afterText = textOf(after);
          changes.push(
            definedFields({
              path: locator.path,
              before: beforeText,
              after: afterText
            })
          );
        }
      }
    }
    for (const [path, { format, changes: edits }] of entryChanges) {
      changes.push({ path, ...(yield* files.preview(path, format, edits)) });
    }
    const { planId, basedOn, bundle, steps, expectedTrustPrompts, notes } = aggregate.toSnapshot();
    return {
      planId,
      bundle: bundle as BundleRef,
      agents: input.agents,
      basedOn,
      steps,
      changes,
      commands,
      expectedTrustPrompts,
      notes,
      droppedHooks: input.droppedHooks
    };
  });
}
