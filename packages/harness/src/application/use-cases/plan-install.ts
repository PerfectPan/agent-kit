import {
  AgentKitError,
  definedFields,
  lookupService,
  requireService,
  type CodingAgentId
} from "@rivus/agent-kit-catalog/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";

import {
  type DroppedHook,
  droppedHooksOf,
  type HookOverlap,
  type InvalidHookPlacement,
  placeHooks
} from "../../domain/bundle/services/hook-placement.js";
import { type HookCompat, type HookSpecRejected } from "../../domain/bundle/services/hook-registrations.js";
import {
  type InstallAdapter,
  type InstallAdapters,
  type InstallContext,
  type RenderedArtifact
} from "../../domain/bundle/spi/install-adapter.js";
import { type Strategy } from "../../domain/bundle/spi/strategy.js";
import { Bundle, type BundleSnapshot, type InvalidBundle } from "../../domain/bundle/value-objects/bundle.js";
import { type InvalidPlan } from "../../domain/install-plan/errors/invalid-plan.js";
import { type PlanConflict } from "../../domain/install-plan/errors/plan-conflict.js";
import { type PlanStale } from "../../domain/install-plan/errors/plan-stale.js";
import {
  chooseStrategy,
  requiredCommands,
  strategyRequirement,
  strategyUnsupported
} from "../../domain/install-plan/services/strategy-choice.js";
import { planEvidenceScope } from "../../domain/install-plan/factories/plan-evidence-scope.js";
import { type DesiredArtifact } from "../../domain/install-plan/spi/desired-artifact.js";
import { type LocatorKey } from "../../domain/install-plan/value-objects/artifact-locator.js";
import { type ConflictChoice } from "../../domain/install-plan/value-objects/conflict.js";
import type { PendingOperations } from "../../domain/ledger/errors/pending-operations.js";
import type { MemberKeysLookup } from "../../domain/ledger/services/stored-ledger.js";
import type { HookDialects } from "../../domain/lifecycle/spi/hook-dialect.js";
import type { StrategyUnavailable } from "../errors.js";
import {
  AgentCli,
  ArtifactFiles,
  type ArtifactFailure,
  type ArtifactIoFailure,
  ExternalOwner,
  type LedgerLock,
  LedgerRepository,
  type LedgerScope,
  type RevisionConflict
} from "../ports.js";
import type { InstallProviders } from "../providers.js";
import { buildInstallPlan } from "../services/build-install-plan.js";
import { hashContent } from "../services/content-hash.js";
import { fromResult } from "../services/from-result.js";
import { type InstallPlan, registerPlan } from "../services/install-plan-handle.js";
import { ledgerScope, type ScopeOptions } from "../services/ledger-scope.js";
import {
  DEFAULT_LOCK_WAIT_MS,
  type LedgerLockError,
  type LedgerReadError,
  type LoadedLedger,
  loadLedger,
  lockLedger
} from "../services/ledger-session.js";
import { memberKeysLookup, registrationLookup } from "../services/observe.js";
import { describePlan, linkedPaths, observePlanTargets } from "../services/plan-description.js";
import { resolvePath } from "../services/resolve-path.js";

export interface PlanInstallOptions extends ScopeOptions {
  /** The agents to install into. The plan covers the owner's Artifacts for these agents only. */
  readonly agents: readonly CodingAgentId[];
  /** Explicit decisions for conflicting locators, keyed by `locatorKey`; see `PlanConflict` for what each allows. */
  readonly choices?: Readonly<Record<LocatorKey, ConflictChoice>>;
  /** A strategy per agent that replaces the adapter's preference, such as `shared-config` for hooks. */
  readonly strategies?: Readonly<
    Partial<Record<CodingAgentId, { readonly hooks?: Strategy; readonly skills?: Strategy }>>
  >;
  /** What the application read about runners of other agents' hooks, such as Grok's `[compat.claude] hooks = false`. */
  readonly compat?: readonly HookCompat[];
  readonly providers: InstallProviders;
  /** How long to wait for the LedgerLock when an earlier change left operations to recover; 10 s by default. */
  readonly lockWaitMs?: number;
}

export type PlanInstallError =
  | InvalidBundle
  | HookSpecRejected
  | HookOverlap
  | InvalidHookPlacement
  | StrategyUnavailable
  | PendingOperations
  | PlanStale
  | InvalidPlan
  | PlanConflict
  | ArtifactFailure
  | LedgerReadError
  | LedgerLockError
  | RevisionConflict;

export type HarnessServices =
  | ArtifactFiles
  | LedgerRepository
  | LedgerLock
  | AgentCli
  | ExternalOwner
  | PlatformService;

/** The explicit install and hook tables of one call with its platform context; the shell handles default merging. */
export interface PlanSetup {
  readonly adapters: InstallAdapters;
  readonly dialects: HookDialects;
  readonly context: InstallContext;
}

export function planSetup(options: {
  readonly providers: InstallProviders;
}): Effect.Effect<PlanSetup, never, PlatformService> {
  return Effect.gen(function* () {
    const platform = yield* PlatformService;
    return {
      adapters: options.providers.install,
      dialects: options.providers.hooks,
      context: { home: platform.home, env: platform.env }
    };
  });
}

function adapterOf(setup: PlanSetup, agent: CodingAgentId): InstallAdapter {
  return requireService(agent, setup.adapters, "has no install adapter");
}

export function loadPlanSetup(
  options: ScopeOptions & { readonly agents: readonly CodingAgentId[]; readonly providers: InstallProviders }
): Effect.Effect<
  {
    readonly setup: PlanSetup;
    readonly scope: LedgerScope;
    readonly loaded: LoadedLedger;
    /** The `memberKeys` of the adapters' `event-list` hook files, for reading the ledger again under the lock. */
    readonly memberKeys: MemberKeysLookup;
  },
  LedgerReadError,
  PlatformService | LedgerRepository
> {
  return Effect.gen(function* () {
    const setup = yield* planSetup(options);
    for (const agent of options.agents) {
      adapterOf(setup, agent);
    }
    const scope = yield* ledgerScope(options);
    const memberKeys = yield* memberKeysLookup(setup.adapters, setup.context);
    const loaded = yield* loadLedger(scope, undefined, memberKeys);
    return { setup, scope, loaded, memberKeys };
  });
}

/** Only the user scope has built-in adapters; a project scope needs adapters that know project paths. */
export function requireUserScope(options: ScopeOptions): void {
  if ((options.scope ?? "user") !== "user") {
    throw new AgentKitError("capability-unsupported", "The built-in install adapters support the user scope only");
  }
}

/**
 * Probes every command the selected agents' strategies may need, so rendering decides on `PATH` once per agent. An
 * agent this call has no adapter for is skipped: verify renders by the ledger's agents, and rendering reports the
 * missing adapter itself when a strategy is actually needed there.
 */
export function probeCommands(
  agents: readonly CodingAgentId[],
  setup: PlanSetup
): Effect.Effect<ReadonlyMap<CodingAgentId, ReadonlySet<string>>, never, AgentCli> {
  return Effect.gen(function* () {
    const cli = yield* AgentCli;
    const available = new Map<CodingAgentId, Set<string>>();
    for (const agent of agents) {
      const found = lookupService(agent, setup.adapters);
      if (!found.ok) {
        continue;
      }
      const adapter = found.value;
      const commands = new Set<string>();
      for (const command of requiredCommands(adapter)) {
        if (yield* cli.available(command)) {
          commands.add(command);
        }
      }
      available.set(agent, commands);
    }
    return available;
  });
}

interface Rendered {
  readonly agent: CodingAgentId;
  readonly artifact: RenderedArtifact;
}

export interface RenderOptions extends Pick<PlanInstallOptions, "strategies" | "compat"> {
  /** Executables `probeCommands` found on `PATH`, per agent. */
  readonly available: ReadonlyMap<CodingAgentId, ReadonlySet<string>>;
}

/** The bundle's Artifacts for the agents, as their adapters render them, with the hooks placed across agents. */
export function renderBundle(
  bundle: Bundle,
  agents: readonly CodingAgentId[],
  setup: PlanSetup,
  options: RenderOptions
): Effect.Effect<
  { readonly rendered: readonly Rendered[]; readonly droppedHooks: readonly DroppedHook[] },
  HookSpecRejected | HookOverlap | InvalidHookPlacement | StrategyUnavailable,
  never
> {
  return Effect.gen(function* () {
    const rendered: Rendered[] = [];
    const droppedHooks: DroppedHook[] = [];
    for (const artifactSpec of bundle.artifacts) {
      const spec = artifactSpec.toSnapshot();
      // No adapter installs a spec other than hooks or skills (`strategyRequirement` says `unsupported` for every
      // agent), reported against the first selected one; with none selected nothing renders.
      const unsupported = agents.find((agent) => strategyRequirement(spec, agent) === "unsupported");
      if (unsupported !== undefined) {
        return yield* Effect.fail(strategyUnsupported(unsupported, spec));
      }
      if (spec.type === "hooks") {
        const placements: { agent: CodingAgentId; file: string; strategy: Strategy }[] = [];
        for (const agent of agents) {
          if (strategyRequirement(spec, agent) === "skip") {
            continue;
          }
          const adapter = adapterOf(setup, agent);
          const strategy = yield* fromResult(
            chooseStrategy(
              adapter,
              "hooks",
              definedFields({
                override: options.strategies?.[agent]?.hooks,
                available: options.available.get(agent) ?? new Set<string>()
              })
            )
          );
          placements.push({ agent, file: adapter.hookFile(strategy, bundle.toSnapshot()), strategy });
        }
        const placed = yield* fromResult(
          placeHooks(
            spec,
            placements.map(({ agent, file }) => ({ agent, file })),
            setup.dialects,
            definedFields({ compat: options.compat })
          )
        );
        for (const [index, hooks] of placed.entries()) {
          const { strategy } = placements[index] ?? { strategy: "native-plugin" as const };
          const adapter = adapterOf(setup, hooks.agent);
          for (const artifact of adapter.renderHooks(
            strategy,
            hooks.registrations,
            bundle.toSnapshot(),
            setup.context
          )) {
            rendered.push({ agent: hooks.agent, artifact });
          }
        }
        droppedHooks.push(...droppedHooksOf(placed));
        continue;
      }
      if (spec.type !== "skill") {
        continue;
      }
      for (const agent of agents) {
        const adapter = adapterOf(setup, agent);
        const strategy = yield* fromResult(
          chooseStrategy(
            adapter,
            "skill",
            definedFields({
              override: options.strategies?.[agent]?.skills,
              available: options.available.get(agent) ?? new Set<string>()
            })
          )
        );
        for (const artifact of adapter.renderSkill(strategy, spec, setup.context)) {
          rendered.push({ agent, artifact });
        }
      }
    }
    return { rendered, droppedHooks };
  });
}

/** Resolves each rendered Artifact's path and hashes its content, once per agent that relies on it. */
export function desiredArtifacts(
  rendered: readonly Rendered[]
): Effect.Effect<readonly DesiredArtifact[], ArtifactIoFailure, PlatformService> {
  return Effect.gen(function* () {
    const desired: DesiredArtifact[] = [];
    for (const { agent, artifact } of rendered) {
      const locator = { ...artifact.locator, path: yield* resolvePath(artifact.locator.path) };
      const hash = yield* hashContent(locator.kind, artifact.content);
      for (const user of artifact.agents ?? [agent]) {
        desired.push(
          definedFields({
            agent: user,
            locator,
            content: artifact.content,
            hash,
            strategy: artifact.strategy,
            trust: artifact.trust
          })
        );
      }
    }
    return desired;
  });
}

export interface PlanInput {
  readonly bundle: BundleSnapshot;
  readonly agents: readonly CodingAgentId[];
  readonly setup: PlanSetup;
  readonly desired: readonly DesiredArtifact[];
  readonly droppedHooks: readonly DroppedHook[];
  readonly choices?: Readonly<Record<LocatorKey, ConflictChoice>>;
  readonly compat?: readonly HookCompat[];
}

/**
 * Observes everything the plan may touch (the desired locators, every locator the owner holds, and where older
 * versions of the owner may have left something) and builds the plan against `loaded`; the view and its record for
 * `registerPlan`.
 */
export function buildPlan(
  scope: LedgerScope,
  loaded: LoadedLedger,
  input: PlanInput
): Effect.Effect<
  InstallPlan,
  PendingOperations | PlanStale | InvalidPlan | PlanConflict | ArtifactFailure | LedgerReadError,
  ArtifactFiles | ExternalOwner | LedgerRepository | PlatformService
> {
  return Effect.gen(function* () {
    const { bundle, agents, setup } = input;
    const { ledger } = loaded;
    const evidenceScope = planEvidenceScope(
      definedFields({
        owner: bundle.owner,
        legacyMarkers: bundle.legacyMarkers ?? [],
        agents,
        desired: input.desired,
        ledger,
        adapters: setup.adapters,
        dialects: setup.dialects,
        context: setup.context,
        compat: input.compat
      })
    );
    const { locators, observed, foreignHooks, sourceMarkers } = yield* observePlanTargets(evidenceScope, setup);
    const paths = [
      ...new Set([...locators.values(), ...[...observed.values()].map((found) => found.locator)].map((l) => l.path))
    ];
    const managed = yield* (yield* ExternalOwner).managedPaths(paths);
    const linked = yield* linkedPaths(paths);
    const roots: string[] = [];
    for (const candidate of evidenceScope.rootCandidates) {
      roots.push(yield* resolvePath(candidate, true));
    }
    const aggregate = yield* fromResult(
      buildInstallPlan(
        definedFields({
          planId: crypto.randomUUID(),
          bundle,
          target: { scope: scope.scope, agents, roots: [...new Set(roots)] },
          desired: input.desired,
          choices: input.choices,
          managedPaths: Object.fromEntries(managed),
          linkedPaths: linked,
          foreignHooks,
          dialects: setup.dialects
        }),
        ledger,
        [...observed.values()],
        sourceMarkers
      )
    );
    const view = yield* describePlan(scope, aggregate, ledger, observed, input);
    return registerPlan(view, { scope, adapters: setup.adapters, context: setup.context, aggregate });
  });
}

/**
 * Plans the installation of a bundle into agents, without writing: renders the bundle with each agent's preferred
 * strategy (hooks placed so that no event fires twice in an agent that runs another agent's hooks), reads what is on
 * disk and in the ledger, and checks the plan invariants. A plan with a conflict and no explicit choice fails with
 * `PlanConflict`, listing the choices that would resolve each. When an earlier change left operations pending, it
 * takes the LedgerLock long enough to probe and settle them first.
 */
export function planInstall(
  bundle: BundleSnapshot,
  options: PlanInstallOptions
): Effect.Effect<InstallPlan, PlanInstallError, HarnessServices> {
  return Effect.gen(function* () {
    requireUserScope(options);
    const checked = yield* fromResult(Bundle.restore(bundle));
    const { setup, scope, loaded: initial, memberKeys } = yield* loadPlanSetup(options);
    let loaded = initial;
    if (loaded.ledger.pending.length > 0) {
      const registrations = registrationLookup(setup.adapters, setup.context);
      const waitMs = options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS;
      loaded = (yield* Effect.scoped(lockLedger(scope, { waitMs, registrations, memberKeys }))).loaded;
    }
    const available = yield* probeCommands(options.agents, setup);
    const { rendered, droppedHooks } = yield* renderBundle(checked, options.agents, setup, {
      ...options,
      available
    });
    const desired = yield* desiredArtifacts(rendered);
    return yield* buildPlan(
      scope,
      loaded,
      definedFields({
        bundle: checked.toSnapshot(),
        agents: options.agents,
        setup,
        desired,
        droppedHooks,
        compat: options.compat,
        choices: options.choices
      })
    );
  });
}
