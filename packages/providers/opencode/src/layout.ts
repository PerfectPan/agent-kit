import type { AgentHome } from "@rivus/agent-kit-catalog/spi";

import { joinPath } from "@rivus/agent-kit-sessions/spi";
import { OPENCODE_DATABASE, OPENCODE_MESSAGE_DIR } from "./facts.js";

export const opencodeDatabaseFile: string = OPENCODE_DATABASE;
export const opencodeMessageDirectory: string = OPENCODE_MESSAGE_DIR;

// opencode keeps its data in its home (`$XDG_DATA_HOME/opencode`). Since 1.2 data lives in the SQLite database
// `opencode.db` running in WAL mode (so recent writes may sit in `opencode.db-wal`): v1 stores rows in `session`,
// `message` and `part`, while v2 migrates history into `session_v2`, `session_message` and `session_part` (leaving the
// legacy tables behind). Older versions wrote one JSON file per message under `storage/message/<session id>/`, and
// opencode reads those only when it has no database.

export function opencodeDatabasePath(home: AgentHome): string {
  return joinPath(home.path, opencodeDatabaseFile);
}

export function opencodeLegacyMessageRoot(home: AgentHome): string {
  return joinPath(home.path, opencodeMessageDirectory);
}
