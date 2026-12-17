import { type SessionAdapter, createSqliteSessionAdapter } from "@rivus/agent-kit-sessions/spi";

import { OPENCODE_ID } from "./facts.js";
import { opencodeDatabaseFile } from "./layout.js";
import { opencodeMessageOf } from "./sessions/records.js";

/**
 * OpenCode keeps sessions in `opencode.db`: v2 stores them in `session_v2`, `session_message` and `session_part`
 * (with v1-migrated assistant parts inline in `data.content`), while v1 uses `session`, `message` and `part`.
 * A session id selects the rows; the database path is the ref's path for every session in it.
 */
export const opencodeSessionAdapter: SessionAdapter = createSqliteSessionAdapter({
  agent: OPENCODE_ID,
  databaseFile: opencodeDatabaseFile,
  sessionNoun: "an OpenCode session",
  softDeletes: false,
  messageSequence: false,
  v2Tables: true,
  message: opencodeMessageOf
});
