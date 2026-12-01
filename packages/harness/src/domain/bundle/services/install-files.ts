import type { CodingAgentId } from "@rivus/agent-kit-catalog/public";

import type { HookRegistration } from "./hook-registrations.js";
import type { InstallAdapter, InstallContext, RenderedArtifact } from "../spi/install-adapter.js";
import type { Strategy } from "../spi/strategy.js";
import type { SkillSpec } from "../value-objects/artifact-spec.js";
import type { PlacedRegistration } from "./hook-placement.js";
import type { JsonValue } from "../../../lib/json.js";

/** One hook as Claude Code's settings files and the agents that copy their format (Codex, Gemini CLI, Grok) list it. */
export function commandHook(registration: HookRegistration): JsonValue {
  return registration.timeout === undefined
    ? { type: "command", command: registration.command }
    : { type: "command", command: registration.command, timeout: registration.timeout };
}

/**
 * A hooks file in Claude Code's format, `{ "hooks": { "<Event>": [{ "hooks": [...] }] } }`, with one group per event
 * and no matcher, so every hook observes every occurrence of its event.
 */
export function groupedHooksFile(registrations: readonly HookRegistration[]): JsonValue {
  const hooks: Record<string, JsonValue[]> = {};
  for (const registration of registrations) {
    hooks[registration.event] = [...(hooks[registration.event] ?? []), { hooks: [commandHook(registration)] }];
  }
  return { hooks };
}

/** The shared agent configuration root. */
export function sharedAgentsDir(context: InstallContext): string {
  return `${context.home}/.agents`;
}

/** The `~/.agents/skills` directory that every agent but Claude Code reads. */
export function sharedSkillsDir(context: InstallContext): string {
  return `${sharedAgentsDir(context)}/skills`;
}

/** `$XDG_CONFIG_HOME`, or `~/.config` when it is unset or not absolute. */
export function configHome(context: InstallContext): string {
  const xdg = context.env.XDG_CONFIG_HOME;
  return xdg !== undefined && xdg.startsWith("/") ? xdg.replace(/\/+$/, "") : `${context.home}/.config`;
}

/** Every agent that relies on one of the registrations, for an Artifact that holds them all. */
export function agentsOf(registrations: readonly PlacedRegistration[]): readonly CodingAgentId[] {
  return [...new Set(registrations.flatMap((registration) => registration.agents))].toSorted();
}

/** Renders command hooks as grouped JSON entries under `<pointer>/<event>` in `path`. */
export function renderGroupedJsonHooks(
  strategy: Strategy,
  registrations: readonly PlacedRegistration[],
  path: string,
  pointer: string
): readonly RenderedArtifact[] {
  return registrations.map((registration) => ({
    locator: {
      kind: "json-entry",
      path,
      pointer: `${pointer}/${registration.event}`,
      member: registration.command,
      memberIn: "hook-group"
    },
    content: commandHook(registration),
    strategy,
    agents: registration.agents
  }));
}

/** Shares the document location between grouped hook discovery and legacy entry migration. */
export function groupedJsonHookSources(
  pathFor: (context: InstallContext) => string,
  pointer: string
): Pick<InstallAdapter, "hookSources" | "legacySources"> {
  return {
    hookSources: (context) => [{ path: pathFor(context), format: "json", layout: "grouped" }],
    legacySources: (context) => [
      {
        kind: "entries",
        format: "json",
        path: pathFor(context),
        pointer,
        memberIn: "hook-group"
      }
    ]
  };
}

/** Renders a skill below the directory an agent scans. */
export function renderSkillDirectory(
  strategy: Strategy,
  skill: SkillSpec,
  directory: string
): readonly RenderedArtifact[] {
  return [{ locator: { kind: "dir", path: `${directory}/${skill.name}` }, content: skill.files, strategy }];
}

/** Renders a skill directory into the shared `~/.agents/skills/<name>` location. */
export function renderSharedSkill(
  strategy: Strategy,
  skill: SkillSpec,
  context: InstallContext
): readonly RenderedArtifact[] {
  return renderSkillDirectory(strategy, skill, sharedSkillsDir(context));
}

/** Renders a single bridge plugin/extension file when at least one hook registration is present. */
export function renderBridgeHook(
  strategy: Strategy,
  registrations: readonly PlacedRegistration[],
  path: string,
  content: (command: string) => string
): readonly RenderedArtifact[] {
  const [first] = registrations;
  return first === undefined
    ? []
    : [{ locator: { kind: "file", path }, content: content(first.command), strategy, agents: agentsOf(registrations) }];
}
