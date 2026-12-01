import * as z from "zod/mini";

export const KILO_STEP_ROWS = `SELECT p.rowid AS row, p.id, p.session_id, p.time_created, p.time_updated, p.data,
  m.data AS message_data, s.time_created AS session_created
  FROM part p JOIN message m ON m.id = p.message_id AND m.session_id = p.session_id
  JOIN session s ON s.id = p.session_id
  WHERE json_valid(p.data) AND json_extract(p.data, '$.type') = 'step-finish'`;

const TableName = z.object({ name: z.string() });

/** Why: the CLI mirrors shell/compaction events into next tables; other next histories require a different reader. */
export function unsupportedKiloSession(
  query: (sql: string, ...params: string[]) => readonly unknown[],
  sessionId?: string
): boolean {
  const tables = new Set(
    query("SELECT name FROM sqlite_master WHERE type = 'table'").flatMap(
      (row) => z.safeParse(TableName, row).data?.name ?? []
    )
  );
  const scope = sessionId === undefined ? "" : " AND n.session_id = ?";
  const params = sessionId === undefined ? [] : [sessionId];
  if (
    tables.has("session_message") &&
    query(
      `SELECT 1 FROM session_message n
    WHERE n.seq IS NOT NULL AND (n.type NOT IN ('shell', 'compaction') OR
      NOT EXISTS (SELECT 1 FROM message m WHERE m.session_id = n.session_id))${scope} LIMIT 1`,
      ...params
    )[0]
  ) {
    return true;
  }
  return (
    tables.has("session_input") &&
    query(
      `SELECT 1 FROM session_input n
    WHERE NOT EXISTS (SELECT 1 FROM message m WHERE m.session_id = n.session_id)${scope} LIMIT 1`,
      ...params
    )[0] !== undefined
  );
}
