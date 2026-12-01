import type { HomeRule } from "@rivus/agent-kit-catalog/spi";

export const KILO_ID = "kilo";
export const KILO_DISPLAY_NAME = "Kilo CLI";
export const KILO_ALIAS = "kilocode";
export const KILO_HOME: HomeRule = {
  envVar: "XDG_DATA_HOME",
  envSubpath: [KILO_ID],
  defaultPath: [".local", "share", KILO_ID]
};
export const KILO_AUTH_FILE = "auth.json";
export const KILO_DATABASE = "kilo.db";
export const KILO_AUTH_ENV = "KILO_AUTH_CONTENT";
export const KILO_API_KEY_ENV = "KILO_API_KEY";
export const KILO_PLUGINS_DIR = "plugins";
export const KILO_PLUGIN_SUFFIXES: readonly string[] = [".js", ".ts"];
export const KILO_CURRENT_SESSION_FIELD = "currentSessionId";
export const KILO_ACP_ENV: readonly string[] = [
  "KILO_*",
  "*_API_KEY",
  "ANTHROPIC_*",
  "OPENAI_*",
  "AWS_*",
  "AZURE_*",
  "GOOGLE_*",
  "VERTEX_*"
];

/** @public */
export const agentMarkers: readonly string[] = [KILO_ID, KILO_ALIAS, KILO_AUTH_ENV, KILO_API_KEY_ENV];
