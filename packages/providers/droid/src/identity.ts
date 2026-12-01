import type { CodingAgentWithHome } from "@rivus/agent-kit-catalog/spi";
import { DROID_DISPLAY_NAME, DROID_HOME, DROID_ID } from "./facts.js";

export const droid: CodingAgentWithHome = {
  id: DROID_ID,
  displayName: DROID_DISPLAY_NAME,
  aliases: [],
  home: DROID_HOME
};
