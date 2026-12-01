import { homeFromRule } from "@rivus/agent-kit-catalog/spi";
import {
  groupedJsonHookSources,
  renderGroupedJsonHooks,
  renderSkillDirectory,
  type InstallAdapter,
  type InstallContext
} from "@rivus/agent-kit-harness/spi";
import { AUGGIE_HOME, AUGGIE_HOOKS_POINTER, AUGGIE_ID, AUGGIE_SETTINGS_FILE, AUGGIE_SKILLS_DIR } from "./facts.js";

function agentHome(context: InstallContext): string {
  return homeFromRule(AUGGIE_ID, AUGGIE_HOME, context).path;
}
function settingsFile(context: InstallContext): string {
  return `${agentHome(context)}/${AUGGIE_SETTINGS_FILE}`;
}

export const auggieInstallAdapter: InstallAdapter = {
  specificationVersion: "harness-v1",
  agent: AUGGIE_ID,
  hookStrategies: ["shared-config"],
  skillStrategies: ["scan-directory"],
  roots: (context) => [agentHome(context)],
  hookFile: () => settingsFile({ home: "~", env: {} }),
  renderHooks: (strategy, registrations, _bundle, context) =>
    renderGroupedJsonHooks(strategy, registrations, settingsFile(context), AUGGIE_HOOKS_POINTER),
  renderSkill: (strategy, skill, context) =>
    renderSkillDirectory(strategy, skill, `${agentHome(context)}/${AUGGIE_SKILLS_DIR}`),
  ...groupedJsonHookSources(settingsFile, AUGGIE_HOOKS_POINTER)
};
