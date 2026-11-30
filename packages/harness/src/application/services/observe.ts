import { definedFields } from "@rivus/agent-kit-catalog/public";
import { RegistrationState } from "../../domain/bundle/value-objects/registration-state.js";
import type { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";

import {
  type CliRegistration,
  type InstallAdapters,
  type InstallContext
} from "../../domain/bundle/spi/install-adapter.js";
import {
  ownRecordOf as ownRecordOfRule,
  registrationLinkMismatch as registrationLinkMismatchRule
} from "../../domain/bundle/services/registration-record.js";
import { type ArtifactLocatorSnapshot, isWithin } from "../../domain/install-plan/value-objects/artifact-locator.js";
import { type ObservedArtifact } from "../../domain/install-plan/spi/observed-artifact.js";
import { type MemberKeysLookup } from "../../domain/ledger/services/stored-ledger.js";
import { hashContent } from "./content-hash.js";
import { expandHookSourcePattern } from "./hook-source-pattern.js";
import { ArtifactFiles, type ArtifactFailure, type ArtifactRead } from "../ports.js";
import { resolvePath } from "./resolve-path.js";

/** The command lines behind a `cli-registration` locator, from whichever adapter renders it. */
export type RegistrationLookup = (
  locator: ArtifactLocatorSnapshot
) => (CliRegistration & { readonly roots: readonly string[] }) | undefined;

export function registrationLookup(adapters: InstallAdapters, context: InstallContext): RegistrationLookup {
  return (locator) => {
    for (const adapter of Object.values(adapters)) {
      const registration = adapter?.cliRegistration?.(locator, context);
      if (registration !== undefined) {
        return { ...registration, roots: adapter?.roots(context) ?? [] };
      }
    }
    return undefined;
  };
}

/** The `memberKeys` of an `event-list` hook file's elements: each carries its own event beside its command. */
export const EVENT_LIST_MEMBER_KEYS: readonly string[] = ["event", "command"];

/**
 * The `memberKeys` a stored element locator of an `event-list` hook file was built from, for a ledger an earlier
 * version of the kit stored without them: every such file the adapters declare, by its resolved path and the pointer
 * of its hook list, as a stored locator names them. A locator in any other file or at any other pointer gets none.
 */
export function memberKeysLookup(
  adapters: InstallAdapters,
  context: InstallContext
): Effect.Effect<MemberKeysLookup, never, PlatformService> {
  return Effect.gen(function* () {
    const lists = new Set<string>();
    for (const adapter of Object.values(adapters)) {
      for (const source of adapter?.hookSources?.(context) ?? []) {
        if (source.layout !== "event-list") {
          continue;
        }
        for (const path of yield* expandHookSourcePattern(source.path)) {
          lists.add(`${yield* Effect.orElseSucceed(resolvePath(path), () => path)}${source.pointer ?? "/hooks"}`);
        }
      }
    }
    return (locator) => (lists.has(`${locator.path}${locator.pointer ?? ""}`) ? EVENT_LIST_MEMBER_KEYS : undefined);
  });
}

/** Resolve declared agent homes, never a link below them: the command line also writes those descendant paths. */
export function registrationState(
  locator: ArtifactLocatorSnapshot,
  registrations?: RegistrationLookup
): Effect.Effect<
  { readonly registration?: CliRegistration; readonly copy?: ArtifactRead; readonly symlinkTarget?: string },
  ArtifactFailure,
  ArtifactFiles | PlatformService
> {
  return Effect.gen(function* () {
    const registration = registrations?.(locator);
    if (registration === undefined) {
      return {};
    }
    const roots: { path: string; resolved: string }[] = [];
    for (const path of registration.roots) {
      roots.push({ path, resolved: yield* resolvePath(path, true) });
    }
    const normalize = (path: string): string => {
      const root = roots.find((root) => isWithin(path, root.path));
      return root === undefined ? path : `${root.resolved}${path.slice(root.path.length)}`;
    };
    const normalized: CliRegistration = definedFields({
      ...registration,
      installedCopy: registration.installedCopy === undefined ? undefined : normalize(registration.installedCopy),
      recorded:
        registration.recorded === undefined
          ? undefined
          : {
              entries: registration.recorded.entries.map((entry) => ({ ...entry, path: normalize(entry.path) })),
              copies: registration.recorded.copies.map(normalize)
            }
    });
    // Bind the command's own record path to the planned locator, not to any other allowed root containing it.
    const ownRecord = ownRecordOfRule(normalized, { pointer: locator.pointer, member: locator.member });
    let symlinkTarget =
      ownRecord !== undefined && registrationLinkMismatchRule(locator.path, ownRecord.path)
        ? ownRecord.path
        : undefined;
    const files = yield* ArtifactFiles;
    for (const target of [
      { kind: "file" as const, path: locator.path },
      ...(normalized.recorded?.entries ?? []).map((entry): ArtifactLocatorSnapshot => ({
        kind: "file",
        path: entry.path
      })),
      ...(normalized.recorded?.copies ?? []).map((path): ArtifactLocatorSnapshot => ({ kind: "dir", path }))
    ]) {
      symlinkTarget ??= (yield* files.read(target))?.symlinkTarget;
    }
    const copy =
      normalized.installedCopy === undefined
        ? undefined
        : yield* files.read({ kind: "file", path: normalized.installedCopy });
    symlinkTarget ??= copy?.symlinkTarget;
    return definedFields({
      registration: normalized,
      copy,
      symlinkTarget
    });
  });
}

/** What was found at a locator, as the domain observes it: the kind found, its hash and its content. */
export function observation(locator: ArtifactLocatorSnapshot, read: ArtifactRead): Effect.Effect<ObservedArtifact> {
  const kind = locator.kind === "file" || locator.kind === "dir" ? read.kind : locator.kind;
  return Effect.map(hashContent(read.kind, read.content), (hash) =>
    definedFields({
      locator: kind === locator.kind ? locator : { ...locator, kind },
      hash,
      content: read.content,
      symlinkTarget: read.symlinkTarget
    })
  );
}

/**
 * What is at a locator now. A command-line registration that the agent copies, such as a Codex plugin in its cache,
 * reads as that copy's text while enabled, so that an outdated copy is planned again; an explicitly disabled record
 * reads as `false`. Without a copy, an active registration reads as `true`.
 */
export function observe(
  locator: ArtifactLocatorSnapshot,
  registrations?: RegistrationLookup
): Effect.Effect<ObservedArtifact | undefined, ArtifactFailure, ArtifactFiles | PlatformService> {
  return Effect.gen(function* () {
    const files = yield* ArtifactFiles;
    const read = yield* files.read(locator);
    const state = locator.kind === "cli-registration" ? yield* registrationState(locator, registrations) : {};
    if (read === undefined) {
      return state.symlinkTarget === undefined
        ? undefined
        : yield* observation(locator, { kind: locator.kind, content: "", symlinkTarget: state.symlinkTarget });
    }
    const content =
      locator.kind === "cli-registration"
        ? (RegistrationState.observe(read.content, {
            installedCopy: state.registration?.installedCopy,
            copy:
              state.copy === undefined ? undefined : { isFile: state.copy.kind === "file", content: state.copy.content }
          }).content() ?? read.content)
        : read.content;
    const symlinkTarget = read.symlinkTarget ?? state.symlinkTarget;
    return yield* observation(locator, definedFields({ ...read, content, symlinkTarget }));
  });
}
