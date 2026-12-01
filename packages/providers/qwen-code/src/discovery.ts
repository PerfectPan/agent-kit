import { VERSION_FLAG, type ProbeRecipe } from "@rivus/agent-kit-discovery/spi";
import {
  QWEN_CODE_ID,
  QWEN_CODE_DISPLAY_NAME,
  QWEN_CODE_COMMAND,
  QWEN_CODE_HOME,
  QWEN_CODE_PROJECTS_DIR,
  QWEN_CODE_OAUTH_FILE
} from "./facts.js";

export const qwenCodeProbe: ProbeRecipe = {
  specificationVersion: "discovery-v1",
  agent: QWEN_CODE_ID,
  displayName: QWEN_CODE_DISPLAY_NAME,
  kind: "cli",
  commands: [QWEN_CODE_COMMAND],
  appPaths: [],
  home: QWEN_CODE_HOME,
  configPaths: [
    { agentHome: QWEN_CODE_ID, path: QWEN_CODE_OAUTH_FILE },
    { agentHome: QWEN_CODE_ID, path: QWEN_CODE_PROJECTS_DIR }
  ],
  mcpConfigPaths: [],
  version: VERSION_FLAG,
  auth: {
    credentialFiles: [{ path: { agentHome: QWEN_CODE_ID, path: QWEN_CODE_OAUTH_FILE } }],
    env: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"].map((name) => ({
      name,
      method: "api-key"
    }))
  },
  warnings: []
};
