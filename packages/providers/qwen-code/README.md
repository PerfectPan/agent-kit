# @rivus/agent-kit-provider-qwen-code

Built-in [Qwen Code](https://github.com/QwenLM/qwen-code) provider, bundled into `@rivus/agent-kit`.
Verified against stable **v0.29.1**, commit `07d45cb769f552e7ed338208aa10860d8a7b65d2`.
The separately advertised 1.0 Preview has a different architecture and is not a persistence compatibility claim.

## Identity, discovery and ACP

The command is `qwen` (npm `@qwen-code/qwen-code`), version probe `qwen --version`, and ACP launch
`qwen --acp`. The older experimental flag is unnecessary. No session `_meta` system-prompt extension is verified;
the profile sends system instructions as the first prompt block. Configured custom credential variable names
outside its environment allowlist must be supplied explicitly.

`QWEN_HOME` relocates `~/.qwen` and expands a leading `~`. Use an absolute resolved override when calling read-side
services: catalog has no process working directory with which to resolve relative values. Discovery checks
`oauth_creds.json`, `projects/`, and the executable, excluding installer-written settings and skills. Environment
credentials and an OAuth file indicate credential presence, not a valid login; discovery never authenticates or
sources `.env` files.

Sources: [CLI options](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/cli/src/config/top-level-options.ts),
[ACP host](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/cli/src/acp-integration/acpAgent.ts),
[storage](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/config/storage.ts),
[authentication](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/cli/src/config/auth.ts).

## Runtime roots

Runtime data defaults to the config home, but `QWEN_RUNTIME_DIR` and `advanced.runtimeOutputDir` can move it
independently. The existing `HomeRule` supports one environment override; the provider does not evaluate Qwen's
settings or managed runtime context. Supply the resolved runtime root through `homes` when listing sessions or
usage, or use explicit file targets when loading/decoding. Hooks and skills always use the config home.

## Sessions

Normal transcripts are `projects/<sanitized-cwd>/chats/<sessionId>.jsonl`, containing Qwen `ChatRecord` objects.
The reader uses the last physical conversation record and its `parentUuid` chain, preserving rewind selection,
UUID fragments, malformed/inactive-record evidence and source pointers. CLI `version` is not a schema generation.
Prompt ledgers, transient stream files and runtime sidecars are excluded from session discovery.

The adapter exposes requests, usage, API durations, reasoning, successful compactions and their context token
counts, recorded hooks, and subagent lanes. Parent API telemetry takes precedence over assistant token snapshots,
including child snapshots already represented in the parent. Older recordings without API telemetry use assistant
metadata. Inherited fork messages remain visible but do not contribute new request usage. The independent usage
ledger includes historical spend that an active conversation branch or hidden/internal calls may omit.

Subagents are read from the sibling `subagents/<parentSessionId>/agent-<id>.jsonl` files. A child without a model
field remains without one. Successful compaction means `compressionStatus: 1`; failure/NOOP records do not count.
Compaction retains some history, so the reader preserves recorded boundaries without guessing which earlier
events were removed from model context.

**Unsupported:** full system-prompt snapshots and tool schemas are not verified in these records. Private
`managed_session_*` transactional storage is rejected with `UnknownFormatGeneration`; it needs its own committed
event reader. This implementation does not restore Qwen UI artifacts or generated UI state.

Sources: [ChatRecord and writers](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/services/chatRecordingService.ts),
[active chains and fragments](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/utils/transcript-records.ts),
[subagent storage](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/agents/agent-transcript.ts),
[telemetry persistence](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/telemetry/loggers.ts).

## Usage

Usage reads only `usage/token-usage-YYYY-MM.jsonl`, schema version 1. Each persisted row ID identifies one response;
cursor reads resume without replay. Transcript snapshots and cumulative `usage_record.jsonl` are not additional
usage sources. A missing file or missing usage remains unavailable, and future schema versions fail explicitly.
Ledger generation requires Qwen's `privacy.usageStatisticsEnabled` setting.

Input already includes cache reads. OpenAI, OpenAI Responses, Qwen OAuth and Qwen subscription output includes
reasoning; Gemini/Vertex output requires adding its separate thoughts count. Cache creation and monetary cost are
not serialized. Older assistant records lack authentication type; an internally consistent total can disambiguate
their output convention, otherwise ambiguous output remains absent.

The values are **Qwen's persisted accounting**: upstream can fill missing details with zero, use cached input as
a lower bound, or estimate reasoning tokens from text. That provenance is lost on disk. An explicitly persisted
zero is retained, without claiming the model reported it. Missing counters are never invented by this adapter.

Sources: [ledger schema and normalization](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/services/tokenUsageService.ts),
[reasoning convention](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/telemetry/gen-ai-usage.ts),
[telemetry defaults](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/telemetry/types.ts),
[OpenAI conversion](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/core/openaiContentGenerator/converter.ts).

## Hooks and installation

Command hooks use snake_case stdin fields and grouped entries under `/hooks/<Event>` in `settings.json`.
Installation uses owner-tracked individual entries, preserving other hooks and settings. Skills install under
`<config-home>/skills/<name>/SKILL.md`; the bundle supplies Qwen's required name/description frontmatter.
No enablement or trust switches are changed. User hooks do not require project trust; project hooks do.

Command timeout defaults to 60 seconds. Qwen interprets configured numbers at least 1000 as legacy milliseconds,
so the installer converts long durations accordingly. Exit 2 blocks, other nonzero exits fail open, and malformed
object-like stdout is ignored. Plain stdout becomes context only for session start and prompt submission/expansion.
Neutral observer callbacks use the dialect's pass-through output.

Sources: [hook types](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/hooks/types.ts),
[runner](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/hooks/hookRunner.ts),
[timeout compatibility](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/hooks/hook-timeout.ts),
[skill discovery](https://github.com/QwenLM/qwen-code/blob/07d45cb769f552e7ed338208aa10860d8a7b65d2/packages/core/src/skills/skill-manager.ts).

## Verification boundary

Fixtures are synthetic, sanitized examples derived from the cited interfaces. Provider and cross-provider suites
exercise decoding, cursor continuation, filesystem errors, source provenance and hook/discovery conformance.
An authenticated live CLI/ACP exchange, actual callback execution and native Windows execution are not verified.
The website icon is the Qwen mark from [Lobe Icons](https://github.com/lobehub/lobe-icons/blob/master/packages/static-svg/icons/qwen-color.svg).
