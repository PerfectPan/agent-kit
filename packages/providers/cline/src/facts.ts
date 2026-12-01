import type { HomeRule } from "@rivus/agent-kit-catalog/spi";

export const CLINE_ID = "cline";
export const CLINE_DISPLAY_NAME = "Cline CLI";
export const CLINE_COMMAND = "cline";
export const CLINE_API_KEY_ENV = "CLINE_API_KEY";
export const CLINE_HOME: HomeRule = { envVar: "CLINE_DIR", defaultPath: [".cline"] };
export const CLINE_HOOKS_DIR = "hooks";
export const CLINE_HOOK_SUFFIX = ".cjs";
export const CLINE_VERSION_FIELD = "clineVersion";
export const CLINE_HOOK_TIMEOUT_SECONDS = 120;
export const CLINE_HOOK_FILES: Readonly<Record<string, string>> = {
  agent_start: "TaskStart",
  agent_resume: "TaskResume",
  agent_abort: "TaskCancel",
  agent_end: "TaskComplete",
  agent_error: "TaskError",
  tool_call: "PreToolUse",
  tool_result: "PostToolUse",
  prompt_submit: "UserPromptSubmit",
  session_shutdown: "SessionShutdown"
};
export const CLINE_ACP_ENV: readonly string[] = [
  "CLINE_DIR",
  "CLINE_DATA_DIR",
  "CLINE_SESSION_DATA_DIR",
  "CLINE_DB_DATA_DIR",
  "CLINE_PROVIDER_SETTINGS_PATH",
  CLINE_API_KEY_ENV,
  "CLINE_PROVIDER",
  "CLINE_MODEL"
];

/** @public */
export const agentMarkers: readonly string[] = [CLINE_ID, ".cline", "CLINE_DIR", CLINE_API_KEY_ENV];
