import type { InstallProviders } from "../providers.js";
import type { CodingAgentId } from "@rivus/agent-kit-catalog/public";
import * as Effect from "effect/Effect";

import { checkOwnerMarkers, type InvalidBundle } from "../../domain/bundle/value-objects/bundle.js";
import { type OwnerSnapshot } from "../../domain/bundle/value-objects/owner.js";
import type { ArtifactLocatorSnapshot } from "../../domain/install-plan/value-objects/artifact-locator.js";
import type { InvalidPlan } from "../../domain/install-plan/errors/invalid-plan.js";
import type { PlanConflict } from "../../domain/install-plan/errors/plan-conflict.js";
import type { PlanStale } from "../../domain/install-plan/errors/plan-stale.js";
import { type PendingOperations } from "../../domain/ledger/errors/pending-operations.js";
import { Ledger } from "../../domain/ledger/aggregates/ledger.js";
import { type ApplyInstallError, applyLocked, type ApplyReport } from "./apply-install.js";
import { fromResult } from "../services/from-result.js";
import { type InstallPlan, recordOf } from "../services/install-plan-handle.js";
import { ledgerScope, type ScopeOptions } from "../services/ledger-scope.js";
import { DEFAULT_LOCK_WAIT_MS, lockLedger } from "../services/ledger-session.js";
import { memberKeysLookup, registrationLookup } from "../services/observe.js";
import { buildPlan, type HarnessServices, planSetup, requireUserScope } from "./plan-install.js";
import type { ArtifactFailure } from "../ports.js";

export interface UninstallOptions extends ScopeOptions {
  /**
   * The agents to uninstall from: by default every agent the owner's ledger entries name, and with `legacyMarkers`
   * every agent with an install adapter as well.
   */
  readonly agents?: readonly CodingAgentId[];
  /**
   * Substrings by which the owner recognizes what its older versions installed without a ledger; such Artifacts are
   * removed too.
   */
  readonly legacyMarkers?: readonly string[];
  readonly providers: InstallProviders;
  readonly lockWaitMs?: number;
}

export interface UninstallReport extends ApplyReport {
  /** The plan that was applied, with every step and note. */
  readonly plan: InstallPlan;
  /** Artifacts the user changed: they stay as the user's, without ownership entries but with protection records. */
  readonly kept: readonly ArtifactLocatorSnapshot[];
}

export type UninstallError =
  | InvalidBundle
  | PendingOperations
  | PlanStale
  | InvalidPlan
  | PlanConflict
  | ArtifactFailure
  | ApplyInstallError;

/**
 * Removes what the ledger records for an owner, under one holding of the LedgerLock: plans the removal (an install
 * plan in which the owner wants nothing) against the ledger read under the lock and applies it at once. Only the
 * owner's entries go: a file harness created is deleted, a pre-image restored, an entry other owners or agents still
 * use released, and an Artifact the user changed since is kept and reported. Empty shared configuration files are
 * deleted only with recorded file-creation provenance; pre-existing files and implicit parent directories stay.
 * With `legacyMarkers`, what older versions
 * of the owner left without a ledger is removed as well. Nothing is written at a path a dotfiles manager owns or
 * through a symlink; such steps are notes of the plan.
 */
export function uninstall(
  owner: OwnerSnapshot,
  options: UninstallOptions
): Effect.Effect<UninstallReport, UninstallError, HarnessServices> {
  return Effect.scoped(
    Effect.gen(function* () {
      requireUserScope(options);
      const bundle = yield* fromResult(checkOwnerMarkers(owner, options.legacyMarkers ?? []));
      const setup = yield* planSetup(options);
      const scope = yield* ledgerScope(options);
      const { loaded } = yield* lockLedger(scope, {
        waitMs: options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS,
        registrations: registrationLookup(setup.adapters, setup.context),
        memberKeys: yield* memberKeysLookup(setup.adapters, setup.context)
      });
      // Legacy Artifacts are in no ledger entry, so with markers every agent with an adapter is searched.
      const searched = bundle.legacyMarkers().length > 0 ? (Object.keys(setup.adapters) as CodingAgentId[]) : [];
      const agents = options.agents ?? Ledger.unionAgents(loaded.ledger.agentsOf(owner), searched);
      const plan = yield* buildPlan(scope, loaded, {
        bundle: bundle.toSnapshot(),
        agents,
        setup,
        desired: [],
        droppedHooks: []
      });
      const report = yield* applyLocked(recordOf(plan), loaded);
      return { ...report, plan, kept: recordOf(plan).aggregate.kept };
    })
  );
}
