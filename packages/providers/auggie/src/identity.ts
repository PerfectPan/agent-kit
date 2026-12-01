import type { CodingAgentWithHome } from "@rivus/agent-kit-catalog/spi";
import { AUGGIE_DISPLAY_NAME, AUGGIE_HOME, AUGGIE_ID } from "./facts.js";

export const auggie: CodingAgentWithHome = {
  id: AUGGIE_ID,
  displayName: AUGGIE_DISPLAY_NAME,
  aliases: [],
  home: AUGGIE_HOME
};
