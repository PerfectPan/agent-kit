import type { HomeRule } from "@rivus/agent-kit-catalog/spi";

export const AMP_ID = "amp";
export const AMP_DISPLAY_NAME = "Amp";
export const AMP_COMMAND = "amp";
export const AMP_API_KEY_ENV = "AMP_API_KEY";
export const AMP_HOME: HomeRule = {
  envVar: "XDG_CONFIG_HOME",
  envSubpath: [AMP_ID],
  defaultPath: [".config", AMP_ID]
};
export const AMP_PLUGINS_DIR = "plugins";
export const AMP_PLUGIN_SUFFIX = ".js";
export const AMP_PLUGIN_SUFFIXES: readonly string[] = [".js", ".ts"];

/** @public */
export const agentMarkers: readonly string[] = [AMP_ID, ".amp", AMP_API_KEY_ENV];
