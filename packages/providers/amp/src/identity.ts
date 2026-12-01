import type { CodingAgentWithHome } from "@rivus/agent-kit-catalog/spi";
import { AMP_DISPLAY_NAME, AMP_HOME, AMP_ID } from "./facts.js";

export const amp: CodingAgentWithHome = {
  id: AMP_ID,
  displayName: AMP_DISPLAY_NAME,
  aliases: [],
  home: AMP_HOME
};
