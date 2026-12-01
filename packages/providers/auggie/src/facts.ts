import type { HomeRule } from "@rivus/agent-kit-catalog/spi";

export const AUGGIE_ID = "auggie";
export const AUGGIE_DISPLAY_NAME = "Auggie CLI";
export const AUGGIE_CACHE_HOME: HomeRule = {
  envVar: "AUGMENT_CACHE_DIR",
  expandsTilde: true,
  defaultPath: [".augment"]
};
export const AUGGIE_HOME: HomeRule = {
  ...AUGGIE_CACHE_HOME,
  envVar: "AUGGIE_CODING_AGENT_DIR",
  fallbackEnvVars: ["AUGMENT_CACHE_DIR"]
};
export const AUGGIE_AUTH_FILE = "session.json";
export const AUGGIE_AUTH_ENV = "AUGMENT_SESSION_AUTH";
export const AUGGIE_SESSIONS_DIR = "sessions-v2";
export const AUGGIE_SETTINGS_FILE = "settings.json";
export const AUGGIE_SKILLS_DIR = "skills";
export const AUGGIE_HOOKS_POINTER = "/hooks";
export const AUGGIE_ACP_ENV: readonly string[] = [
  "AUGMENT_*",
  "AUGGIE_*",
  "ANTHROPIC_*",
  "OPENAI_*",
  "GOOGLE_*",
  "GEMINI_*",
  "AWS_*",
  "AZURE_*",
  "*_API_KEY"
];

/** @public */
export const agentMarkers: readonly string[] = [
  AUGGIE_ID,
  ".augment",
  "AUGMENT_CACHE_DIR",
  "AUGGIE_CODING_AGENT_DIR",
  AUGGIE_AUTH_ENV
];
