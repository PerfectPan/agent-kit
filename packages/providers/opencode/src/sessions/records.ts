import {
  type SqliteMessageTokens,
  type SqliteSessionMessage,
  sqliteSessionMessageOf,
  type Usage,
  compactUsage
} from "@rivus/agent-kit-sessions/spi";

/** OpenCode counts the cache beside `input`; the kit counts cache reads and writes inside `inputTokens`. */
function opencodeUsageOf(tokens: SqliteMessageTokens | undefined): Usage | undefined {
  if (!tokens) {
    return undefined;
  }
  const read = tokens.cache?.read ?? 0;
  const write = tokens.cache?.write ?? 0;
  const hasInput = tokens.input !== undefined || read > 0 || write > 0;
  return compactUsage({
    ...(hasInput ? { inputTokens: (tokens.input ?? 0) + read + write } : {}),
    ...(tokens.output === undefined ? {} : { outputTokens: tokens.output + (tokens.reasoning ?? 0) }),
    ...(tokens.reasoning === undefined ? {} : { reasoningTokens: tokens.reasoning }),
    ...(tokens.cache?.read === undefined ? {} : { cacheReadTokens: tokens.cache.read }),
    ...(tokens.cache?.write === undefined ? {} : { cacheWriteTokens: tokens.cache.write }),
    ...(tokens.total === undefined ? {} : { totalTokens: tokens.total })
  });
}

/** A stored message's JSON (v1 `message` or v2 `session_message`) as the shared SQLite session reader reads it. */
export function opencodeMessageOf(value: unknown, type?: string): SqliteSessionMessage | undefined {
  return sqliteSessionMessageOf(value, opencodeUsageOf, type);
}
