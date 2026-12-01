import type { SqliteDatabase } from "@rivus/agent-kit-sessions/spi";

/** Synthetic schema-18 subset; no real credentials or user conversations. */
export function createGooseFixture(db: SqliteDatabase): void {
  db.exec(`
    CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
    INSERT INTO schema_version VALUES (18);
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, working_dir TEXT NOT NULL,
      session_type TEXT NOT NULL, parent_session_id TEXT, created_at TEXT, updated_at TEXT,
      provider_name TEXT, model_config_json TEXT, input_tokens INTEGER, accumulated_input_tokens INTEGER
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT, session_id TEXT NOT NULL,
      role TEXT NOT NULL, content_json TEXT NOT NULL, created_timestamp INTEGER NOT NULL, metadata_json TEXT
    );
    CREATE TABLE usage_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, created_timestamp INTEGER NOT NULL,
      model TEXT, input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER,
      cache_read_tokens INTEGER, cache_write_tokens INTEGER, cost REAL, cost_source TEXT, is_compaction INTEGER DEFAULT 0
    );
  `);
  const session = db.prepare("INSERT INTO sessions VALUES (?, ?, '/work/project', ?, ?, '2026-11-26 00:00:00', '2026-11-26 00:01:00', 'latest-provider', '{\"model\":\"latest-model\"}', 999, 9999)");
  session.run("s1", "Inspect the repository", "user", null);
  session.run("child", "Explore", "sub_agent", "s1");
  session.run("fork", "Independent copy", "user", null);
  const message = db.prepare("INSERT INTO messages (message_id, session_id, role, content_json, created_timestamp, metadata_json) VALUES (?, ?, ?, ?, ?, ?)");
  const add = (id: string, sid: string, role: string, content: unknown, ts: number, metadata: unknown = { userVisible: true, agentVisible: true }) => message.run(id, sid, role, JSON.stringify(content), ts, JSON.stringify(metadata));
  add("m1", "s1", "user", [{ type: "text", text: "Inspect the repository" }, { type: "text", text: "  Report findings.  " }], 1795651200, { userVisible: true, agentVisible: false });
  add("m2", "s1", "assistant", [
    { type: "thinking", thinking: "Read the files first", signature: "" },
    { type: "toolRequest", id: "call-1", toolCall: { status: "success", value: { name: "shell", arguments: { command: "pwd" } } } }
  ], 1795651201, { userVisible: true, agentVisible: false, usage: { inputTokens: 100, outputTokens: 20 }, inference: { provider: "anthropic", requestedModel: "first-model" } });
  add("m3", "s1", "user", [{ type: "toolResponse", id: "call-1", toolResult: { status: "success", value: { content: [{ type: "text", text: "permission denied" }], isError: true } } }], 1795651201, { userVisible: true, agentVisible: false });
  add("summary", "s1", "user", [{ type: "text", text: "Earlier messages summarized" }], 1795651202, { userVisible: false, agentVisible: true, compactionSummary: true });
  add("internal", "s1", "user", [{ type: "text", text: "Continue after policy denial" }], 1795651203, { userVisible: false, agentVisible: true });
  add("unknown", "s1", "assistant", [{ type: "futureContent", data: "ignored" }], 1795651204);
  add("c1", "child", "user", [{ type: "text", text: "Explore the files" }], 1795651204);
  add("c2", "child", "assistant", [{ type: "text", text: "Found the entry point" }], 1795651205);
  add("m1", "fork", "user", [{ type: "text", text: "Inspect the repository" }], 1795651200);
  add("m2", "fork", "assistant", [{ type: "text", text: "Copied answer" }], 1795651201, { userVisible: true, agentVisible: true, usage: { inputTokens: 100, outputTokens: 20 } });
  const ledger = db.prepare("INSERT INTO usage_ledger (session_id, created_timestamp, model, input_tokens, output_tokens, total_tokens, cache_read_tokens, cache_write_tokens, cost, cost_source, is_compaction) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  ledger.run("s1", 1795651201, "first-model", 100, 20, 120, 30, 10, 0.01, "provider_reported", 0);
  ledger.run("s1", 1795651202, "compact-model", 40, 5, 45, 0, 0, 0.002, "estimated", 1);
  ledger.run("s1", 1795651203, null, 7, 3, 10, null, null, null, "carried_forward", 0);
  ledger.run("child", 1795651205, "child-model", 10, 2, 12, 0, 0, 0.001, "provider_reported", 0);
}
