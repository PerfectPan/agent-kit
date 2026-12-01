import { homeFromRule } from "@rivus/agent-kit-catalog/spi";
import { type InstallAdapter, type InstallContext, renderGroupedJsonHooks } from "@rivus/agent-kit-harness/spi";
import { DROID_HOME, DROID_ID } from "./facts.js";

function droidHome(context: InstallContext): string {
  return homeFromRule(DROID_ID, DROID_HOME, context).path;
}

function localSettings(context: InstallContext): string {
  return `${droidHome(context)}/settings.local.json`;
}

// Why: hooks.json replaces settings.json's same-event hooks. The documented user settings.local.json instead
// concatenates with those sources, so owned /hooks entries preserve existing hooks and stay out of config sync.
export const droidInstallAdapter: InstallAdapter = {
  specificationVersion: "harness-v1",
  agent: DROID_ID,
  hookStrategies: ["shared-config"],
  skillStrategies: ["scan-directory"],
  roots: (context) => [droidHome(context)],
  hookFile: () => localSettings({ home: "~", env: {} }),
  renderHooks: (strategy, registrations, _bundle, context) =>
    renderGroupedJsonHooks(strategy, registrations, localSettings(context), "/hooks"),
  renderSkill: (strategy, skill, context) => [
    {
      locator: { kind: "dir", path: `${droidHome(context)}/skills/${skill.name}` },
      content: skill.files,
      strategy
    }
  ],
  hookSources: (context) => [
    { path: localSettings(context), format: "json", layout: "grouped" },
    { path: `${droidHome(context)}/settings.json`, format: "json", layout: "grouped" },
    { path: `${droidHome(context)}/hooks.json`, format: "json", layout: "event-map" },
    { path: `${droidHome(context)}/hooks/hooks.json`, format: "json", layout: "event-map" }
  ]
};
