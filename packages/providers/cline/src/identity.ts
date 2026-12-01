import type { CodingAgentWithHome } from "@rivus/agent-kit-catalog/spi";
import { CLINE_DISPLAY_NAME, CLINE_HOME, CLINE_ID } from "./facts.js";

export const cline: CodingAgentWithHome = {
  id: CLINE_ID,
  displayName: CLINE_DISPLAY_NAME,
  aliases: [],
  home: CLINE_HOME
};
