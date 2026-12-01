import { homeFromRule } from "@rivus/agent-kit-catalog/spi";
import { renderGroupedJsonHooks, type InstallAdapter, type InstallContext } from "@rivus/agent-kit-harness/spi";
import {
  QWEN_CODE_HOME,
  QWEN_CODE_ID,
  QWEN_CODE_SETTINGS_FILE,
  QWEN_CODE_SKILLS_DIR,
  QWEN_CODE_HOOKS_POINTER
} from "./facts.js";

function qwenHome(context: InstallContext): string {
  return homeFromRule(QWEN_CODE_ID, QWEN_CODE_HOME, context).path;
}

function settingsFile(context: InstallContext): string {
  return `${qwenHome(context)}/${QWEN_CODE_SETTINGS_FILE}`;
}

export const qwenCodeInstallAdapter: InstallAdapter = {
  specificationVersion: "harness-v1",
  agent: QWEN_CODE_ID,
  hookStrategies: ["shared-config"],
  skillStrategies: ["scan-directory"],
  roots: (context) => [qwenHome(context)],
  hookFile: () => settingsFile({ home: "~", env: {} }),
  renderHooks(strategy, registrations, _bundle, context) {
    // Why: Qwen interprets values >= 1000 as legacy milliseconds, including values intended as long seconds.
    const encoded = registrations.map((registration) => ({
      ...registration,
      timeout:
        registration.timeout !== undefined && registration.timeout >= 1000
          ? registration.timeout * 1000
          : registration.timeout
    }));
    return renderGroupedJsonHooks(strategy, encoded, settingsFile(context), QWEN_CODE_HOOKS_POINTER);
  },
  renderSkill: (strategy, skill, context) => [
    {
      locator: { kind: "dir", path: `${qwenHome(context)}/${QWEN_CODE_SKILLS_DIR}/${skill.name}` },
      content: skill.files,
      strategy
    }
  ],
  hookSources: (context) => [{ path: settingsFile(context), format: "json", layout: "grouped" }],
  legacySources: (context) => [
    {
      kind: "entries",
      format: "json",
      path: settingsFile(context),
      pointer: QWEN_CODE_HOOKS_POINTER,
      memberIn: "hook-group"
    }
  ]
};
