import type { CodingAgentWithHome } from "@rivus/agent-kit-catalog/spi";
import { QWEN_CODE_ID, QWEN_CODE_DISPLAY_NAME, QWEN_CODE_COMMAND, QWEN_CODE_HOME } from "./facts.js";

export const qwenCode: CodingAgentWithHome = {
  id: QWEN_CODE_ID,
  displayName: QWEN_CODE_DISPLAY_NAME,
  aliases: [QWEN_CODE_COMMAND],
  home: QWEN_CODE_HOME
};
