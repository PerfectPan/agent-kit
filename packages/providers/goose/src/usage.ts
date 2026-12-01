import {
  decodeSqliteAppendLog,
  sqliteHomeSources,
  usageWindowKey,
  yieldUsageSources,
  type UsageDecoder
} from "@rivus/agent-kit-sessions/spi";
import { GOOSE_HOME, GOOSE_ID } from "./facts.js";
import { gooseDatabasePath, gooseSessionRoot } from "./layout.js";
import { GOOSE_LEDGER_COLUMNS, gooseLedgerRecord } from "./records.js";

export const gooseUsageDecoder: UsageDecoder = {
  specificationVersion: "usage-v1",
  agent: GOOSE_ID,
  home: GOOSE_HOME,
  usageKey: usageWindowKey,
  sources(platform, home, options = {}) {
    return yieldUsageSources(
      GOOSE_ID,
      gooseSessionRoot(home),
      () => sqliteHomeSources(platform, GOOSE_ID, gooseSessionRoot(home), gooseDatabasePath(home), "-wal"),
      options
    );
  },
  decode(platform, target, options = {}) {
    return decodeSqliteAppendLog((value) => gooseLedgerRecord(value, target.path), {
      agent: GOOSE_ID,
      platform,
      path: target.path,
      walSuffix: "-wal",
      columns: { table: "usage_ledger", id: "id", sessionId: "session_id", extras: GOOSE_LEDGER_COLUMNS },
      options
    });
  }
};
