import type { CodingAgentWithHome } from "@rivus/agent-kit-catalog/spi";
import { KILO_ALIAS, KILO_DISPLAY_NAME, KILO_HOME, KILO_ID } from "./facts.js";

export const kilo: CodingAgentWithHome = {
  id: KILO_ID,
  displayName: KILO_DISPLAY_NAME,
  aliases: [KILO_ALIAS],
  home: KILO_HOME
};
