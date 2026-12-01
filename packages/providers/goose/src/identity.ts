import type { CodingAgentWithHome } from "@rivus/agent-kit-catalog/spi";
import { GOOSE_DISPLAY_NAME, GOOSE_HOME, GOOSE_ID } from "./facts.js";

export const goose: CodingAgentWithHome = {
  id: GOOSE_ID,
  displayName: GOOSE_DISPLAY_NAME,
  aliases: [],
  home: GOOSE_HOME
};
