import { AgentKitError, definedFields } from "@rivus/agent-kit-catalog/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";

import { type ArtifactLocatorSnapshot, locatorKey } from "../../domain/install-plan/value-objects/artifact-locator.js";
import { type PlanStep } from "../../domain/install-plan/value-objects/plan-step.js";
import { registrationCommands } from "../../domain/install-plan/services/registration-commands.js";
import type { Ledger } from "../../domain/ledger/aggregates/ledger.js";
import type { LedgerEntry } from "../../domain/ledger/entities/ledger-entry.js";
import type { PendingOperation } from "../../domain/ledger/entities/pending-operation.js";
import type { ArtifactContent, ContentHash } from "../../domain/ledger/value-objects/content-hash.js";
import {
  AgentCli,
  type AgentCliFailure,
  ArtifactFiles,
  type ArtifactFailure,
  ExternalOwner,
  LedgerRepository,
  type LedgerRepositoryFailure
} from "../ports.js";
import type { PlanRecord } from "./install-plan-handle.js";
import { observe, type RegistrationLookup, registrationLookup, registrationState } from "./observe.js";

const parentOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));

/** The hash at the step's target now, compared with what the plan expected there. */
export function checkPrecondition(
  step: PlanStep,
  entry: LedgerEntry | undefined,
  registrations: RegistrationLookup
): Effect.Effect<
  { readonly matches: boolean; readonly actual?: ContentHash; readonly content?: ArtifactContent },
  ArtifactFailure,
  ArtifactFiles | PlatformService
> {
  return Effect.gen(function* () {
    const found = "ownedAt" in step.precondition ? undefined : yield* observe(step.locator, registrations);
    const matches = step.preconditionHolds({ entry, observed: found });
    if (found === undefined || found.content === undefined) {
      return definedFields({ matches, actual: found?.hash });
    }
    return { matches, actual: found.hash, content: found.content };
  });
}

function executeCliRegistrationStep(
  record: PlanRecord,
  step: PlanStep,
  entry: LedgerEntry | undefined
): Effect.Effect<void, ArtifactFailure | AgentCliFailure, ArtifactFiles | AgentCli | PlatformService> {
  return Effect.gen(function* () {
    const { locator } = step;
    const commands = registrationCommands(step.toSnapshot(), entry);
    if (commands === undefined) {
      throw new AgentKitError("invalid-plan", `Step ${locatorKey(locator)} has no agent to run its command line`);
    }
    // A restore-pre-image leaves the adopted registration in place; no command line and no symlink guard apply.
    if (commands.purposes.length === 0) {
      return;
    }
    const { agent } = commands;
    const registrations = registrationLookup(record.adapters, record.context);
    const checked = () =>
      Effect.gen(function* () {
        const state = yield* registrationState(locator, registrations);
        if (state.symlinkTarget !== undefined) {
          return yield* Effect.fail({
            _tag: "ArtifactIoFailure" as const,
            path: locator.path,
            operation: "write" as const,
            message: "Refusing a command-line mutation through a symlinked registration target"
          });
        }
        return state.registration;
      });
    const registration = yield* checked();
    if (registration === undefined) {
      throw new AgentKitError("capability-unsupported", `No command line registers ${locatorKey(locator)}`);
    }
    const cli = yield* AgentCli;
    for (const purpose of commands.purposes) {
      if (purpose !== "unregister") {
        yield* checked();
        yield* cli.run({ agent, ...registration.register });
        continue;
      }
      const { recorded, unregister } = registration;
      // A plain removal without the agent's command line removes what it would: its records and copies. A
      // re-registration still needs the command line, so mutating by hand before a register that cannot run
      // would leave the registration half-done.
      if (commands.purposes.length === 1 && recorded !== undefined && !(yield* cli.available(unregister.command))) {
        const files = yield* ArtifactFiles;
        for (const recordedEntry of recorded.entries) {
          yield* files.remove(recordedEntry);
        }
        for (const copy of recorded.copies) {
          yield* files.remove({ kind: "dir", path: copy });
        }
        return;
      }
      yield* checked();
      yield* cli.run({ agent, ...unregister });
    }
  });
}

/** Changes the target as the step says; steps that only change the ledger do nothing here. */
export function executeStep(
  record: PlanRecord,
  step: PlanStep,
  op: PendingOperation | undefined,
  entry: LedgerEntry | undefined
): Effect.Effect<
  void,
  ArtifactFailure | AgentCliFailure | LedgerRepositoryFailure,
  ArtifactFiles | AgentCli | LedgerRepository | PlatformService
> {
  return Effect.gen(function* () {
    if (!step.touchesDisk()) {
      return;
    }
    const { locator } = step;
    if (locator.kind === "cli-registration") {
      return yield* executeCliRegistrationStep(record, step, entry);
    }
    const files = yield* ArtifactFiles;
    if (step.action !== "remove") {
      if (step.desired === undefined) {
        throw new AgentKitError("invalid-plan", `Step ${locatorKey(locator)} writes without desired content`);
      }
      return yield* files.write(locator, step.desired.content);
    }
    if (step.removal === "restore-pre-image") {
      if (op?.preImage?.existed !== true) {
        throw new AgentKitError("invalid-plan", `Step ${locatorKey(locator)} restores without a pre-image`);
      }
      return yield* files.write(
        locator,
        yield* (yield* LedgerRepository).getPreImage(record.scope, op.preImage.blobRef)
      );
    }
    return yield* files.remove(locator, {
      removeEmptyFile:
        (locator.kind === "json-entry" || locator.kind === "toml-entry") && entry?.createdConfigFile === true
    });
  });
}

export function collectConfigFileProvenance(
  ledger: Ledger,
  steps: readonly PlanStep[],
  registrations: RegistrationLookup
): Effect.Effect<
  { readonly createdConfigFiles: Set<string>; readonly revokedConfigFiles: Set<string> },
  never,
  ArtifactFiles | PlatformService
> {
  return Effect.gen(function* () {
    const configPaths = new Set(
      steps
        .filter((step) => step.locator.kind === "json-entry" || step.locator.kind === "toml-entry")
        .map((step) => step.locator.path)
    );
    const createdConfigFiles = new Set<string>();
    const revokedConfigFiles = new Set<string>();
    for (const entry of ledger.entries()) {
      const { locator } = entry;
      if (
        entry.createdConfigFile !== true ||
        (locator.kind !== "json-entry" && locator.kind !== "toml-entry") ||
        !configPaths.has(locator.path) ||
        createdConfigFiles.has(locator.path)
      ) {
        continue;
      }
      // Creation evidence is optional, so failures here count as non-matches, including for this owner's entries.
      // Required precondition reads still propagate failures on the operation's targets.
      const found = yield* Effect.match(observe(locator, registrations), {
        onFailure: () => undefined,
        onSuccess: (observed) => observed
      });
      if (found?.hash === entry.contentHash && found.symlinkTarget === undefined) {
        createdConfigFiles.add(locator.path);
        revokedConfigFiles.delete(locator.path);
      } else {
        revokedConfigFiles.add(locator.path);
      }
    }
    return { createdConfigFiles, revokedConfigFiles };
  });
}

/**
 * What each writing step's recursive mkdir is missing, observed before anything is written: the ancestors the
 * install will have created within the resolved installation roots. Only these, once the step that creates them
 * has run, become ledger claims; a step that never runs, or an apply that dies first, stays unclaimed.
 */
export function collectMissingAncestors(
  steps: readonly PlanStep[],
  roots: readonly string[]
): Effect.Effect<Map<string, string[]>, never, PlatformService> {
  return Effect.gen(function* () {
    const platform = yield* PlatformService;
    const withinRoots = (dir: string): boolean => roots.some((root) => dir === root || dir.startsWith(`${root}/`));
    const missingAncestors = new Map<string, string[]>();
    for (const step of steps) {
      if (step.action === "remove" || !step.touchesDisk()) {
        continue;
      }
      const missing: string[] = [];
      for (let dir = parentOf(step.locator.path); withinRoots(dir); dir = parentOf(dir)) {
        const seen = yield* Effect.match(
          Effect.tryPromise(() => platform.fs.stat(dir)),
          {
            onFailure: () => null,
            onSuccess: (stat) => stat
          }
        );
        if (seen === null || seen !== undefined) {
          // A failed stat leaves existence unknown; a present stat means this directory and its ancestors already exist.
          break;
        }
        missing.push(dir);
      }
      if (missing.length > 0) {
        missingAncestors.set(locatorKey(step.locator), missing);
      }
    }
    return missingAncestors;
  });
}

/**
 * Releases positively claimed ancestor directories emptied by removals, walking upward and stopping at pre-existing,
 * unknown, nonempty, symlinked or externally managed paths.
 */
export function releaseRemovedDirectories(
  ledger: Ledger,
  owner: string,
  removedLocators: readonly ArtifactLocatorSnapshot[]
): Effect.Effect<Set<string>, ArtifactFailure, ExternalOwner | PlatformService> {
  return Effect.gen(function* () {
    const releasedDirs = new Set<string>();
    if (removedLocators.length === 0) {
      return releasedDirs;
    }
    const platform = yield* PlatformService;
    const directories = ledger.toSnapshot().directories ?? {};
    const chains = removedLocators.map((locator) => {
      const chain: { readonly path: string; readonly last: boolean; readonly claimed: boolean }[] = [];
      for (let dir = parentOf(locator.path); ; dir = parentOf(dir)) {
        const claim = directories[dir];
        if (claim === undefined) {
          break;
        }
        chain.push({ path: dir, last: claim.owners.length === 1, claimed: claim.owners.includes(owner) });
        if (claim.owners.length > 1) {
          break;
        }
      }
      return chain;
    });
    const managed = yield* (yield* ExternalOwner).managedPaths(chains.flat().map((dir) => dir.path));
    for (const chain of chains) {
      for (const { path, last, claimed } of chain) {
        if (!last && !claimed) {
          // The claim names other owners only: the directory stays, and this apply releases nothing of it.
          break;
        }
        if (!last) {
          // Other owners still use the directory: this owner's claim ends, the directory stays.
          releasedDirs.add(path);
          break;
        }
        if (managed.has(path)) {
          break;
        }
        const found = yield* Effect.match(
          Effect.tryPromise(() => platform.fs.stat(path)),
          {
            onFailure: () => null,
            onSuccess: (stat) => stat
          }
        );
        if (found === null) {
          // The stat failed, so the directory's state is unknown: stop the chain without releasing its claim,
          // rather than failing the apply after its steps have been saved.
          break;
        }
        if (found === undefined) {
          // Gone already, by an interrupted cleanup: release the claim and keep walking.
          releasedDirs.add(path);
          continue;
        }
        if (found.kind !== "dir") {
          break;
        }
        // A nonempty directory refuses the nonrecursive removal: its claim stays for a later cleanup.
        const removed = yield* Effect.match(
          Effect.tryPromise(() => platform.fs.remove(path)),
          {
            onFailure: () => undefined,
            onSuccess: () => true as const
          }
        );
        if (removed !== true) {
          break;
        }
        releasedDirs.add(path);
      }
    }
    return releasedDirs;
  });
}
