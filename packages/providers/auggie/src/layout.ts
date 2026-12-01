import type { AgentHome } from "@rivus/agent-kit-catalog/spi";
import type { WalkSpec } from "@rivus/agent-kit-sessions/spi";
import { AUGGIE_SESSIONS_DIR } from "./facts.js";

export function auggieRoots(home: AgentHome): string[] {
  return [`${home.path}/${AUGGIE_SESSIONS_DIR}`];
}
export function isAuggieSession(path: string): boolean {
  return path.replaceAll("\\", "/").includes(`/${AUGGIE_SESSIONS_DIR}/`) && path.endsWith(".jsonl");
}
export const AUGGIE_SESSION_FILES: WalkSpec = { match: (name) => name.endsWith(".jsonl"), maxDepth: 1 };
