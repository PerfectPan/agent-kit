import { definedFields, lookupService } from "@rivus/agent-kit-catalog/public";
import type { InstallProviders } from "../providers.js";
import type { CodingAgentId } from "@rivus/agent-kit-catalog/public";
import type { Platform } from "@rivus/agent-kit-platform/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";
import * as z from "zod/mini";

import { foreignHookFiles } from "../../domain/bundle/services/hook-registrations.js";
import { type ArtifactSource, type HookSource } from "../../domain/bundle/spi/install-adapter.js";
import { type OwnerSnapshot } from "../../domain/bundle/value-objects/owner.js";
import {
  type ArtifactLocatorSnapshot,
  elementMember
} from "../../domain/install-plan/value-objects/artifact-locator.js";
import { isBrokenSymlink } from "../../domain/install-plan/services/observation.js";
import { threeWayVerify } from "../../domain/ledger/services/three-way-verify.js";
import { lenient } from "../../lib/lenient.js";
import {
  duplicateHooks,
  type CommandHook,
  type HookFinding,
  hookHealth,
  type HookProblem
} from "../../domain/lifecycle/services/hook-health.js";
import { hookProgram, programCandidates } from "../services/hook-program.js";
import { expandHookSourcePattern } from "../services/hook-source-pattern.js";
import { ledgerScope, type ScopeOptions } from "../services/ledger-scope.js";
import { type LedgerReadError, loadLedger } from "../services/ledger-session.js";
import { EVENT_LIST_MEMBER_KEYS, memberKeysLookup, observe, registrationLookup } from "../services/observe.js";
import { type HarnessServices, planSetup, type PlanSetup, requireUserScope } from "./plan-install.js";
import { resolvePath } from "../services/resolve-path.js";
import { ArtifactFiles, LedgerLock, type LedgerScope } from "../ports.js";

/** One finding, in the shape of dotagents' checks: `fix` is left to a later `doctor --fix`. */
export interface Check {
  readonly name: "ledger" | "pending" | "lock" | "drift" | "broken-symlink" | HookProblem;
  readonly status: "ok" | "warn" | "error";
  readonly message: string;
  readonly locator?: ArtifactLocatorSnapshot;
}

/** What a hook problem says, from the values the domain classified; the wording matches what doctor has reported. */
function hookMessage(finding: HookFinding): string {
  switch (finding.problem) {
    case "unknown-event":
      return `${finding.agent} has no hook event "${finding.event}"; this hook never runs`;
    case "timeout-unit":
      return `timeout ${finding.timeout} is in milliseconds for ${finding.agent}; it looks like seconds`;
    case "stale-path":
      return `${finding.program} does not exist`;
    case "duplicate-hook":
      return finding.markedCount === undefined
        ? `${finding.agent} runs this hook twice for ${finding.event}`
        : `${finding.agent} runs ${finding.markedCount} hooks of one application for ${finding.event}`;
  }
}

const hookCheck = (finding: HookFinding): Check => ({
  name: finding.problem,
  status: "warn",
  message: hookMessage(finding),
  locator: finding.locator
});

/** What keeps a ledger from being used, from the failure `loadLedger` reported; a refused record names its key. */
function ledgerMessage(failure: LedgerReadError): string {
  switch (failure._tag) {
    case "LedgerRepositoryFailure":
      return `${failure.reason}: ${failure.message}`;
    case "LedgerVersionUnsupported":
      return `schema version ${String(failure.schemaVersion)} is not supported; this kit reads ${failure.supported.join(", ")}`;
    case "InvalidLedger":
      return failure.key === undefined ? failure.reason : `${failure.reason} (key ${failure.key})`;
  }
}

export interface DoctorOptions extends ScopeOptions {
  /** Only this owner's ledger entries are compared with the disk; every owner's by default. */
  readonly owner?: OwnerSnapshot;
  /** The agents whose hook configuration is read; every agent with an install adapter by default. */
  readonly agents?: readonly CodingAgentId[];
  /**
   * Substrings that identify one application's hooks, such as its current command and its legacy markers: an event
   * that runs more than one of them in an agent is reported as firing twice.
   */
  readonly markers?: readonly string[];
  readonly providers: InstallProviders;
}

/** One command hook an agent runs, as `event` in the agent's own names. */
interface FoundHook {
  readonly event: string;
  readonly command: string;
  /** The fields `hookHealth` reads; the rest of the registration stays in the file. */
  readonly hook: { readonly timeout?: number };
  /** Where it is written; its pointer holds the event as that file names it. */
  readonly locator: ArtifactLocatorSnapshot;
  /** Written in one of the agent's own files rather than another agent's that it also runs. */
  readonly own: boolean;
}

/**
 * A hook file's shape, read leniently: an event whose list is not a list holds no hooks, a group without a hook list
 * holds none, and a hook's `timeout` of another type reads as absent. A hook is one registration only when its
 * `command` is a string.
 */
const HookList = lenient(z.array(z.unknown()), []);
const HookEvents = lenient(z.record(z.string(), HookList), {});
const HookGroup = lenient(z.looseObject({ hooks: HookList }), { hooks: [] });
const HookRegistration = z.looseObject({ command: z.string(), timeout: lenient(z.optional(z.number()), undefined) });
/** One element of an `event-list` source, such as Kimi's `[[hooks]]` entries: the element carries its own event. */
const HookListElement = z.looseObject({
  event: z.string(),
  command: z.string(),
  timeout: lenient(z.optional(z.number()), undefined)
});
const NamedHookGroup = z.looseObject({ hooks: z.array(z.unknown()) });
const NamedHooks = z.record(z.string(), z.unknown());

interface HookFileTarget {
  readonly kind: "json-entry" | "toml-entry";
  readonly path: string;
  readonly pointer: string;
}

function collectNamedHooks(content: unknown, target: HookFileTarget): Omit<FoundHook, "own">[] {
  const { kind, path, pointer } = target;
  const found: Omit<FoundHook, "own">[] = [];
  const root = NamedHooks.safeParse(content);
  if (!root.success) {
    return found;
  }
  for (const [hookName, spec] of Object.entries(root.data)) {
    const record = NamedHooks.safeParse(spec);
    if (!record.success || record.data["enabled"] === false) {
      continue;
    }
    const escapedName = hookName.replaceAll("~", "~0").replaceAll("/", "~1");
    for (const [event, entries] of Object.entries(record.data)) {
      if (!Array.isArray(entries)) {
        continue;
      }
      const escapedEvent = event.replaceAll("~", "~0").replaceAll("/", "~1");
      const recordRegistration = (raw: unknown, memberIn: "hook-group" | "element"): void => {
        const registration = HookRegistration.safeParse(raw);
        if (registration.success) {
          found.push({
            event,
            command: registration.data.command,
            hook: { timeout: registration.data.timeout },
            locator: {
              kind,
              path,
              pointer: `${pointer}/${escapedName}/${escapedEvent}`,
              member: registration.data.command,
              memberIn
            }
          });
        }
      };
      for (const entry of entries) {
        const group = NamedHookGroup.safeParse(entry);
        if (!group.success) {
          recordRegistration(entry, "element");
          continue;
        }
        group.data.hooks.forEach((hook) => recordRegistration(hook, "hook-group"));
      }
    }
  }
  return found;
}

function collectEventListHooks(content: unknown, target: HookFileTarget): Omit<FoundHook, "own">[] {
  const { kind, path, pointer } = target;
  const found: Omit<FoundHook, "own">[] = [];
  // Parse each element on its own, like the grouped and flat paths do: one invalid entry drops itself, not the
  // file's other hooks.
  for (const element of Array.isArray(content) ? content : []) {
    const { event, command, timeout } = HookListElement.safeParse(element).data ?? {};
    if (event === undefined || command === undefined) {
      continue;
    }
    found.push({
      event,
      command,
      hook: { timeout },
      locator: {
        kind,
        path,
        pointer,
        member: elementMember([event, command]),
        memberIn: "element",
        memberKeys: EVENT_LIST_MEMBER_KEYS
      }
    });
  }
  return found;
}

/** The command hooks in one file, by the event the file names them under. */
function hooksInFile(
  source: HookSource,
  path: string
): Effect.Effect<readonly Omit<FoundHook, "own">[], never, ArtifactFiles> {
  return Effect.gen(function* () {
    const kind = source.format === "toml" ? "toml-entry" : "json-entry";
    const pointer =
      source.pointer ?? (source.layout === "event-map" || source.layout === "named-hooks" ? "" : "/hooks");
    const target: HookFileTarget = { kind, path, pointer };
    const read = yield* Effect.orElseSucceed((yield* ArtifactFiles).read(target), () => undefined);
    if (source.layout === "named-hooks") {
      return collectNamedHooks(read?.content, target);
    }
    if (source.layout === "event-list") {
      return collectEventListHooks(read?.content, target);
    }
    const events = HookEvents.safeParse(read?.content);
    const found: Omit<FoundHook, "own">[] = [];
    if (!events.success) {
      return found;
    }
    for (const [event, entries] of Object.entries(events.data)) {
      const hooks =
        source.layout === "flat" ? entries : entries.flatMap((group) => HookGroup.safeParse(group).data?.hooks ?? []);
      for (const hook of hooks) {
        const registration = HookRegistration.safeParse(hook);
        if (registration.success) {
          const { command, timeout } = registration.data;
          const escaped = event.replaceAll("~", "~0").replaceAll("/", "~1");
          const memberIn = source.layout === "flat" ? "element" : "hook-group";
          found.push({
            event,
            command,
            hook: { timeout },
            locator: { kind, path, pointer: `${pointer}/${escaped}`, member: command, memberIn }
          });
        }
      }
    }
    return found;
  });
}

/** Whether the absolute program of a hook command is on disk, under any of the names a shell would run it as. */
function programExists(program: string, platform: Platform): Effect.Effect<boolean> {
  return Effect.promise(async () => {
    for (const candidate of programCandidates(program, platform.os)) {
      if ((await platform.fs.stat(candidate, { followSymlinks: true }).catch(() => undefined)) !== undefined) {
        return true;
      }
    }
    return false;
  });
}

/**
 * Every command hook `agent` runs: from its own files, and from the files of other agents it runs by default (Grok
 * and Cursor run Claude Code's settings file), renamed to its own event names.
 */
function agentHooks(
  agent: CodingAgentId,
  setup: PlanSetup
): Effect.Effect<readonly FoundHook[], never, ArtifactFiles | PlatformService> {
  return Effect.gen(function* () {
    const found: FoundHook[] = [];
    const read = Effect.fnUntraced(function* (
      source: HookSource,
      own: boolean,
      rename?: Readonly<Record<string, string>>
    ) {
      for (const path of yield* expandHookSourcePattern(source.path)) {
        const resolved = yield* Effect.orElseSucceed(resolvePath(path), () => path);
        for (const hook of yield* hooksInFile(source, resolved)) {
          const event = rename === undefined ? hook.event : rename[hook.event];
          if (event !== undefined) {
            found.push({ ...hook, event, own });
          }
        }
      }
    });
    const adapter = lookupService(agent, setup.adapters);
    for (const source of (adapter.ok ? adapter.value.hookSources?.(setup.context) : undefined) ?? []) {
      yield* read(source, true);
    }
    for (const file of foreignHookFiles(agent, setup.dialects, setup.adapters, setup.context)) {
      // The runner loads `file.path`; the owner's matched (or fallback) source only supplies the file's shape.
      yield* read({ ...file.source, path: file.path }, false, file.rename);
    }
    return found;
  });
}

/**
 * Every bridge file `agent` loads from its declared bridge directories, as one registration of its owner per event
 * each forwards: a bridge carries no configuration entry, so its owner shows in the file's content, which the
 * duplicate check matches the caller's markers against. A directory that does not exist or a file the agent's
 * suffixes do not cover loads nothing.
 */
function bridgeHooks(
  agent: CodingAgentId,
  setup: PlanSetup
): Effect.Effect<readonly CommandHook[], never, ArtifactFiles | PlatformService> {
  return Effect.gen(function* () {
    const adapter = lookupService(agent, setup.adapters);
    const sources = adapter.ok ? (adapter.value.bridgeSources?.(setup.context) ?? []) : [];
    const files = yield* ArtifactFiles;
    const found: CommandHook[] = [];
    for (const source of sources) {
      const dir = yield* Effect.orElseSucceed(resolvePath(source.dir, true), () => source.dir);
      // A directory that cannot be read loads nothing; doctor stays a report of what an agent runs.
      const scanned = yield* Effect.orElseSucceed(
        files.scan(definedFields({ kind: "files", dir, extensions: source.extensions } satisfies ArtifactSource)),
        () => []
      );
      for (const { locator, read } of scanned) {
        const content = read.content;
        const text = typeof content === "string" ? content : "";
        for (const event of source.events) {
          found.push({ event, command: locator.path, locator, markerText: text });
        }
      }
    }
    return found;
  });
}

function checkLedger(scope: LedgerScope, setup: PlanSetup, owner: OwnerSnapshot | undefined) {
  return Effect.gen(function* () {
    const checks: Check[] = [];
    const loaded = yield* Effect.result(
      loadLedger(scope, undefined, yield* memberKeysLookup(setup.adapters, setup.context))
    );
    if (loaded._tag === "Failure") {
      checks.push({
        name: "ledger",
        status: "error",
        message: `the ledger cannot be used: ${ledgerMessage(loaded.failure)}`
      });
      return checks;
    }
    const { ledger } = loaded.success;
    checks.push({
      name: "ledger",
      status: "ok",
      message: `revision ${ledger.revision}, ${ledger.entries().length} entries`
    });
    if (ledger.pending.length > 0) {
      checks.push({
        name: "pending",
        status: "warn",
        message: `${ledger.pending.length} operations of an interrupted change; the next change probes them`
      });
    }
    for (const entry of ledger.entries()) {
      if (owner !== undefined && !entry.heldBy(owner)) {
        continue;
      }
      const found = yield* Effect.result(observe(entry.locator, registrationLookup(setup.adapters, setup.context)));
      if (found._tag === "Failure") {
        checks.push({
          name: "drift",
          status: "error",
          message: `cannot read: ${found.failure._tag}`,
          locator: entry.locator
        });
        continue;
      }
      const seen = found.success;
      if (seen !== undefined && isBrokenSymlink(seen)) {
        checks.push({
          name: "broken-symlink",
          status: "warn",
          message: "the symlink points nowhere",
          locator: entry.locator
        });
      }
      const status = threeWayVerify(definedFields({ ledger: entry.contentHash, actual: seen?.hash }));
      if (status !== "in-sync") {
        checks.push({ name: "drift", status: "warn", message: status, locator: entry.locator });
      }
    }
    return checks;
  });
}

/**
 * Reports, without changing anything an agent reads: whether the ledger is readable and has unfinished operations,
 * whether the LedgerLock is free (and what its holder recorded), owned Artifacts that drifted from the ledger or are
 * broken symlinks, and the command hooks each agent loads (its settings files and every plugin's or extension's hooks
 * file, plus the other agents' files it runs) that never run (unknown events), use the wrong timeout unit, point at a
 * missing program whose first word `shell-quote` reads as a certain absolute path, or fire twice for one event: the
 * same command twice, or, given `markers`, two hooks of one application, such as an old hook in a settings file next
 * to the plugin that replaced it, or two bridges of one owner in a plugin directory. Taking the lock to test it
 * creates the lock files in the harness state directory and nothing else.
 */
export function doctor(options: DoctorOptions): Effect.Effect<readonly Check[], never, HarnessServices> {
  return Effect.gen(function* () {
    requireUserScope(options);
    const scope = yield* ledgerScope(options);
    const setup = yield* planSetup(options);
    const platform = yield* PlatformService;
    const checks: Check[] = [...(yield* checkLedger(scope, setup, options.owner))];

    const lock = yield* Effect.result(Effect.scoped((yield* LedgerLock).acquire(scope, { waitMs: 0 })));
    if (lock._tag === "Success") {
      checks.push({ name: "lock", status: "ok", message: "the LedgerLock is free" });
    } else if (lock.failure._tag === "LedgerBusy") {
      const holder = lock.failure.holder === undefined ? "" : ` by ${lock.failure.holder}`;
      checks.push({ name: "lock", status: "warn", message: `the LedgerLock is held${holder}` });
    } else {
      checks.push({ name: "lock", status: "error", message: lock.failure.message });
    }

    const exists = new Map<string, boolean>();
    for (const agent of options.agents ?? (Object.keys(setup.adapters) as CodingAgentId[])) {
      const dialect = lookupService(agent, setup.dialects);
      const hooks = yield* agentHooks(agent, setup);
      const findings: HookFinding[] = [];
      for (const hook of hooks.filter((found) => found.own)) {
        const program = hookProgram(hook.command, platform.os);
        if (program !== undefined && !exists.has(program)) {
          exists.set(program, yield* programExists(program, platform));
        }
        findings.push(
          ...hookHealth(
            dialect.ok ? dialect.value : undefined,
            hook.locator,
            hook.hook,
            (target) => exists.get(target) ?? true,
            program,
            hook.event
          )
        );
      }
      const bridges = yield* bridgeHooks(agent, setup);
      findings.push(...duplicateHooks(agent, [...hooks, ...bridges], options.markers ?? []));
      checks.push(...findings.map(hookCheck));
    }
    return checks;
  });
}
