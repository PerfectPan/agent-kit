import type { HomeRule } from "@rivus/agent-kit-catalog/spi";

export const DROID_ID = "droid";
export const DROID_DISPLAY_NAME = "Factory Droid";
export const DROID_COMMAND = "droid";
export const DROID_HOME_ENV = "FACTORY_HOME_OVERRIDE";
// Why: the override replaces the user-home parent; Droid still appends .factory.
export const DROID_HOME: HomeRule = { envVar: DROID_HOME_ENV, envSubpath: [".factory"], defaultPath: [".factory"] };
export const DROID_SETTINGS_FILE = "settings.json";
export const DROID_API_KEY_ENV = "FACTORY_API_KEY";
export const DROID_ACP_ARGS: readonly string[] = ["exec", "--output-format", "acp"];

/** @public */
export const agentMarkers: readonly string[] = [DROID_ID, ".factory", DROID_HOME_ENV, DROID_API_KEY_ENV];
