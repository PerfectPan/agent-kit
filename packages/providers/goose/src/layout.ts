import type { AgentHome } from "@rivus/agent-kit-catalog/spi";
import { joinPath } from "@rivus/agent-kit-sessions/spi";
import { GOOSE_DATABASE, GOOSE_SESSIONS_DIR } from "./facts.js";

export function gooseSessionRoot(home: AgentHome): string {
  return joinPath(home.path, GOOSE_SESSIONS_DIR);
}

export function gooseDatabasePath(home: AgentHome): string {
  return joinPath(gooseSessionRoot(home), GOOSE_DATABASE);
}
