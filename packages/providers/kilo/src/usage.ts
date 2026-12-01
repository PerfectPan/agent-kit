import {
  createSqliteSettlement,
  drain,
  joinPath,
  sqliteHomeSources,
  sqliteUsageStream,
  unknownFormatGeneration,
  usageWindowKey,
  yieldUsageSources,
  type UsageDecoder
} from "@rivus/agent-kit-sessions/spi";
import { KILO_DATABASE, KILO_HOME, KILO_ID } from "./facts.js";
import { kiloStoredStep, kiloStepRow, kiloStepUsage, type KiloStoredStep } from "./records.js";
import { KILO_STEP_ROWS, unsupportedKiloSession } from "./records/storage.js";

export const kiloUsageDecoder: UsageDecoder = {
  specificationVersion: "usage-v1",
  agent: KILO_ID,
  home: KILO_HOME,
  usageKey(record) {
    const key = usageWindowKey(record);
    return key === undefined ? undefined : `${record.source.file}\0${key}`;
  },
  sources(platform, home, options = {}) {
    return yieldUsageSources(
      KILO_ID,
      home.path,
      () => sqliteHomeSources(platform, KILO_ID, home.path, joinPath(home.path, KILO_DATABASE), "-wal"),
      options
    );
  },
  decode(platform, target, options = {}) {
    return sqliteUsageStream(
      { agent: KILO_ID, platform, path: target.path, walSuffix: "-wal", options },
      async function* ({ queue, query, setSaveState }) {
        if (unsupportedKiloSession(query)) {
          yield {
            agent: KILO_ID,
            path: target.path,
            error: unknownFormatGeneration(KILO_ID, {
              file: target.path,
              offset: 0,
              length: 0,
              line: 1
            })
          };
        }
        const metadata = new Map<string, KiloStoredStep>();
        const settlement = createSqliteSettlement(
          (_value, row) => {
            const stored = row.id === undefined ? undefined : metadata.get(row.id);
            const step = stored === undefined ? undefined : kiloStepRow(stored, target.path);
            return step === undefined ? undefined : kiloStepUsage(step);
          },
          { path: target.path, state: options.from?.state, final: true }
        );
        setSaveState(() => settlement.save());
        yield* drain(queue);
        for (;;) {
          options.signal?.throwIfAborted();
          const at = settlement.position();
          const byRow = at.row !== undefined;
          const rows = query(
            `${KILO_STEP_ROWS} AND ${
              byRow
                ? "p.rowid > ? ORDER BY p.rowid"
                : "(p.time_updated > ? OR (p.time_updated = ? AND p.id > ?)) ORDER BY p.time_updated, p.id"
            } LIMIT 500`,
            ...(byRow ? [at.row!] : [at.updated, at.updated, at.id])
          );
          metadata.clear();
          const parsed = rows.flatMap((raw) => {
            const row = kiloStoredStep(raw);
            return row ? [row] : [];
          });
          for (const row of parsed) {
            metadata.set(row.id, row);
          }
          queue.push(
            ...settlement
              .push(
                parsed.map((row) => ({
                  id: row.id,
                  row: row.row,
                  updated: row.time_updated,
                  created: row.time_created,
                  sessionId: row.session_id,
                  data: row.data
                }))
              )
              .filter((record) => options.since === undefined || record.timestamp >= options.since)
          );
          yield* drain(queue);
          if (rows.length < 500) {
            if (!byRow) {
              break;
            }
            settlement.endByRow();
          }
        }
      }
    );
  }
};
