---
"@rivus/agent-kit": minor
---

Add output tokens per second (Beta): `UsageRecord.durationMs` for the agents that log a request's own model time (opencode, ZCode, Kilo CLI, Copilot CLI, dsh), `tokensPerSecond` and `pairedTokensPerSecond` in `/transcript/usage`, `SessionSummary.tokensPerSecond` with each request's `durationMs` in `requestUsage` (summary version 5), and `UsageTotals.tokensPerSecond` in `/cost` summaries, over request-level pairs only and never from a turn's or session's wall clock. Qwen Code's session summaries rate its requests too, since its log records each response's duration, while its usage records, read from the billing table, carry none.
