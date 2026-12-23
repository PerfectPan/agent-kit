import { definedFields } from "@rivus/agent-kit-catalog/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";

import { planClosedError, type PlanStale } from "../../domain/install-plan/errors/plan-stale.js";
import { type ArtifactLocatorSnapshot, locatorKey } from "../../domain/install-plan/value-objects/artifact-locator.js";
import { type PlanAction, type Removal } from "../../domain/install-plan/value-objects/plan-step.js";
import type { LedgerEvent } from "../../domain/ledger/aggregates/ledger.js";
import type { StepOutcome } from "../../domain/ledger/entities/pending-operation.js";
import type { PendingOperations } from "../../domain/ledger/errors/pending-operations.js";
import type { PreImage } from "../../domain/ledger/value-objects/pre-image.js";
import type { ApplyFailed, TargetChanged } from "../errors.js";
import {
  AgentCli,
  ArtifactFiles,
  type ArtifactFailure,
  ExternalOwner,
  LedgerRepository,
  type RevisionConflict
} from "../ports.js";
import {
  checkPrecondition,
  collectConfigFileProvenance,
  collectMissingAncestors,
  executeStep,
  releaseRemovedDirectories
} from "../services/apply-step.js";
import { fromResult } from "../services/from-result.js";
import { type InstallPlan, type PlanRecord, recordOf } from "../services/install-plan-handle.js";
import {
  DEFAULT_LOCK_WAIT_MS,
  type LedgerLockError,
  type LedgerReadError,
  type LoadedLedger,
  lockLedger,
  nowIso,
  saveLedger
} from "../services/ledger-session.js";
import { memberKeysLookup, registrationLookup } from "../services/observe.js";
import { TOOL_VERSION } from "../services/tool-version.js";
import type { HarnessServices } from "./plan-install.js";

export interface ApplyInstallOptions {
  /** How long to wait for another holder of the LedgerLock; 10 s by default. Interrupting stops the wait. */
  readonly lockWaitMs?: number;
}

export interface AppliedStep {
  readonly locator: ArtifactLocatorSnapshot;
  readonly action: PlanAction;
  readonly removal?: Removal;
  /** The step's pre-image, when it captured one, so a legacy removal can be undone from it. */
  readonly preImage?: PreImage;
}

export interface ApplyReport {
  readonly planId: string;
  /** The ledger revision after the plan's outcomes were recorded. */
  readonly ledgerRevision: number;
  readonly steps: readonly AppliedStep[];
  readonly events: readonly LedgerEvent[];
}

export type ApplyInstallError =
  | PlanStale
  | PendingOperations
  | TargetChanged
  | ApplyFailed
  | ArtifactFailure
  | LedgerReadError
  | LedgerLockError
  | RevisionConflict;

type StepResult =
  | { readonly status: "done"; readonly loaded: LoadedLedger }
  | { readonly status: "skipped"; readonly loaded: LoadedLedger; readonly failure: TargetChanged }
  | { readonly status: "failed"; readonly loaded: LoadedLedger; readonly failure: ApplyFailed };

function preflightSteps(
  record: PlanRecord,
  ledger: LoadedLedger["ledger"],
  steps: PlanRecord["aggregate"]["steps"],
  registrations: ReturnType<typeof registrationLookup>
) {
  return Effect.gen(function* () {
    const planId = record.aggregate.planId;
    const repository = yield* LedgerRepository;
    const files = yield* ArtifactFiles;
    const preImages: Record<string, PreImage> = {};
    const { createdConfigFiles, revokedConfigFiles } = yield* collectConfigFileProvenance(ledger, steps, registrations);
    const absentConfigFiles = new Set<string>();
    const inspectedConfigFiles = new Set<string>();
    const missingAncestors = yield* collectMissingAncestors(steps, record.aggregate.toSnapshot().target.roots);
    for (const step of steps) {
      const check = yield* checkPrecondition(step, ledger.entry(step.locator), registrations);
      if (!check.matches) {
        return yield* Effect.fail(
          definedFields({
            _tag: "TargetChanged",
            planId,
            locator: step.locator,
            expected: step.precondition,
            actual: check.actual,
            completed: 0
          } satisfies TargetChanged)
        );
      }
      if (step.capturePreImage && check.actual !== undefined && check.content !== undefined) {
        const blobRef = yield* repository.putPreImage(record.scope, check.content);
        preImages[locatorKey(step.locator)] = { existed: true, hash: check.actual, blobRef };
      }
      const { locator } = step;
      if (
        (locator.kind === "json-entry" || locator.kind === "toml-entry") &&
        step.action !== "remove" &&
        step.touchesDisk() &&
        !inspectedConfigFiles.has(locator.path)
      ) {
        inspectedConfigFiles.add(locator.path);
        if ((yield* files.read({ kind: "file", path: locator.path })) === undefined) {
          absentConfigFiles.add(locator.path);
          createdConfigFiles.add(locator.path);
        }
      }
    }
    return { preImages, createdConfigFiles, revokedConfigFiles, absentConfigFiles, missingAncestors };
  });
}

/**
 * Applies a plan while the caller holds the scope's LedgerLock and `loaded` is the ledger read under it: re-checks
 * every precondition before writing anything, keeps the pre-images the plan asks for, records every step as pending,
 * then runs the steps in order. Each step re-checks its precondition, writes and records its outcome in one
 * uninterruptible region, so interruption lands only between steps and leaves the steps that did not run pending for
 * the next holder to probe. A step that finds its target changed, or fails, ends the apply; nothing is retried.
 */
export function applyLocked(
  record: PlanRecord,
  start: LoadedLedger
): Effect.Effect<
  ApplyReport,
  ApplyInstallError,
  ArtifactFiles | AgentCli | LedgerRepository | ExternalOwner | PlatformService
> {
  return Effect.gen(function* () {
    const plan = record.aggregate;
    const { planId, steps } = plan;
    const ledger = start.ledger;
    const stale = plan.staleAgainst(ledger);
    if (stale !== undefined) {
      return yield* Effect.fail(stale satisfies PlanStale);
    }
    const files = yield* ArtifactFiles;
    const registrations = registrationLookup(record.adapters, record.context);
    const createdDirs = new Set<string>();
    const { preImages, createdConfigFiles, revokedConfigFiles, absentConfigFiles, missingAncestors } =
      yield* preflightSteps(record, ledger, steps, registrations);
    const begun = yield* fromResult(
      ledger.begin(plan, {
        at: yield* nowIso,
        toolVersion: TOOL_VERSION,
        preImages,
        createdConfigFiles: [...createdConfigFiles],
        revokedConfigFiles: [...revokedConfigFiles]
      })
    );
    let loaded = yield* Effect.uninterruptible(saveLedger(record.scope, start, begun));
    record.aggregate = (yield* fromResult(plan.markApplied())).state;

    const events: LedgerEvent[] = [];
    const applied: AppliedStep[] = [];
    const recordOutcome = (outcome: StepOutcome, from: LoadedLedger) =>
      Effect.gen(function* () {
        const transition = from.ledger.complete([outcome], { at: yield* nowIso });
        events.push(...transition.events);
        return yield* saveLedger(record.scope, from, transition);
      });

    for (const [index, step] of steps.entries()) {
      const result: StepResult = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const entry = loaded.ledger.entry(step.locator);
          const op = loaded.ledger.pending.find((pending) => locatorKey(pending.locator) === locatorKey(step.locator));
          const check = yield* checkPrecondition(step, start.ledger.entry(step.locator), registrations);
          // Entry absence alone does not detect a pre-existing empty file introduced after pending was saved.
          const createsConfigFile =
            step.action !== "remove" && step.touchesDisk() && absentConfigFiles.has(step.locator.path);
          const fileAppeared =
            createsConfigFile && (yield* files.read({ kind: "file", path: step.locator.path })) !== undefined;
          if (!check.matches || fileAppeared) {
            const failure: TargetChanged = definedFields({
              _tag: "TargetChanged",
              planId,
              locator: step.locator,
              expected: step.precondition,
              actual: check.actual,
              completed: index
            } satisfies TargetChanged);
            return {
              status: "skipped",
              loaded: yield* recordOutcome({ locator: step.locator, status: "skipped" }, loaded),
              failure
            } as const;
          }
          const error = yield* Effect.match(executeStep(record, step, op, entry), {
            onFailure: (cause) => cause,
            onSuccess: () => undefined
          });
          if (error !== undefined) {
            const failure: ApplyFailed = {
              _tag: "ApplyFailed",
              planId,
              locator: step.locator,
              cause: error,
              completed: index
            };
            return {
              status: "failed",
              loaded: yield* recordOutcome({ locator: step.locator, status: "failed" }, loaded),
              failure
            } as const;
          }
          if (createsConfigFile) {
            absentConfigFiles.delete(step.locator.path);
          }
          return {
            status: "done",
            loaded: yield* recordOutcome({ locator: step.locator, status: "done" }, loaded)
          } as const;
        })
      );
      loaded = result.loaded;
      if (result.status !== "done") {
        // The steps after this one did not start, so they keep their old records.
        const rest = steps
          .slice(index + 1)
          .map((later): StepOutcome => ({ locator: later.locator, status: "skipped" }));
        if (rest.length > 0) {
          const transition = loaded.ledger.complete(rest, { at: yield* nowIso });
          loaded = yield* Effect.uninterruptible(saveLedger(record.scope, loaded, transition));
        }
        return yield* Effect.fail(result.failure);
      }
      const key = locatorKey(step.locator);
      applied.push(
        definedFields({
          locator: step.locator,
          action: step.action,
          removal: step.removal,
          preImage: preImages[key]
        })
      );
      // The step wrote, so the ancestors it was missing exist now: their creation is certain, and they become
      // claims with the save below. An apply that fails or dies before it claims nothing, however much it created.
      for (const dir of missingAncestors.get(key) ?? []) {
        createdDirs.add(dir);
      }
    }
    const releasedDirs = yield* releaseRemovedDirectories(
      loaded.ledger,
      plan.bundle.owner,
      applied.filter((step) => step.action === "remove").map((step) => step.locator)
    );
    if (createdDirs.size > 0 || releasedDirs.size > 0) {
      const transition = loaded.ledger.updateDirectories(
        plan.bundle.owner,
        [...createdDirs],
        [...releasedDirs].toSorted()
      );
      if (transition.state !== loaded.ledger) {
        loaded = yield* saveLedger(record.scope, loaded, transition);
      }
    }
    return { planId, ledgerRevision: loaded.ledger.revision, steps: applied, events };
  });
}

/**
 * Applies a plan from `planInstall` once. Under the scope's LedgerLock it probes what an earlier holder left pending,
 * refuses the plan when the ledger moved on since it was built or when any target no longer holds what the plan saw
 * (nothing is written then), and otherwise runs the steps with the guarantees of `applyLocked`. The lock is released
 * only after the step in flight finished and its outcome was recorded.
 *
 * Writes into files that agents and other tools share are not compare-and-swap: a writer that does not take the
 * LedgerLock can still change a file between the re-check and the write, and that change is lost without a trace.
 */
export function applyInstall(
  plan: InstallPlan,
  options: ApplyInstallOptions = {}
): Effect.Effect<ApplyReport, ApplyInstallError, HarnessServices> {
  return Effect.scoped(
    Effect.gen(function* () {
      const record = yield* Effect.sync(() => recordOf(plan));
      const { basedOn, planId, status } = record.aggregate;
      const closed = planClosedError({ planId, status, basedOn });
      if (closed !== undefined) {
        return yield* Effect.fail(closed satisfies PlanStale);
      }
      const { loaded } = yield* lockLedger(record.scope, {
        waitMs: options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS,
        lineage: basedOn.ledgerLineage,
        registrations: registrationLookup(record.adapters, record.context),
        memberKeys: yield* memberKeysLookup(record.adapters, record.context)
      });
      return yield* applyLocked(record, loaded);
    })
  );
}
