import type { HomeRule } from "@rivus/agent-kit-catalog/spi";

export const QWEN_CODE_ID = "qwen-code";
export const QWEN_CODE_DISPLAY_NAME = "Qwen Code";
export const QWEN_CODE_COMMAND = "qwen";
/** @public */
export const HOME_DIR = ".qwen";
/** @public */
export const HOME_ENV = "QWEN_HOME";
export const QWEN_CODE_HOME: HomeRule = { envVar: HOME_ENV, expandsTilde: true, defaultPath: [HOME_DIR] };
export const QWEN_CODE_SETTINGS_FILE = "settings.json";
export const QWEN_CODE_OAUTH_FILE = "oauth_creds.json";
export const QWEN_CODE_PROJECTS_DIR = "projects";
export const QWEN_CODE_CHATS_DIR = "chats";
export const QWEN_CODE_SKILLS_DIR = "skills";
export const QWEN_CODE_HOOKS_POINTER = "/hooks";
export const QWEN_CODE_ACP_ARGS: readonly string[] = ["--acp"];
export const QWEN_CODE_ACP_ENV: readonly string[] = [
  "QWEN_*",
  "OPENAI_*",
  "DASHSCOPE_API_KEY",
  "ANTHROPIC_*",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY"
];

/** @public */
export const agentMarkers: readonly string[] = [QWEN_CODE_ID, QWEN_CODE_COMMAND, HOME_DIR, HOME_ENV];
