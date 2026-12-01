# Goose provider

Private implementation of [Goose][repository], bundled into `@rivus/agent-kit`. Goose is the local
agent and session owner; an LLM provider or another agent selected inside Goose is a separate identity.

## Verified upstream baseline

Research checked the official release, documentation and Rust source on 2026-12-01. The latest stable
release is [`v1.61.1`][release], commit [`66a0e6ce7c1cbe7da735779adcbf2035144f2906`][stable].
Source links below pin that commit. The canonical repository is `aaif-goose/goose`; `block/goose`
redirects there. The canonical documentation is [goose-docs.ai][website]; the old
`block.github.io/goose` site redirects there.

The executable is `goose`; the version probe is `goose --version`. The official release supplies
macOS and Linux arm64/x64 builds and Windows x64 builds. The [CLI parser][cli] defines native
`goose acp`, so no npm ACP adapter is required. These are source and release-metadata checks, not an
authenticated model run or native cross-platform execution.

## Paths and authentication

Goose uses [`Paths`][paths] with [`etcetera` 0.11.0][lockfile]. Its `choose_app_strategy` selects XDG
on both macOS and Linux, and the Windows strategy on Windows. It does not select Apple's native
Application Support convention. [Strategy selection][etcetera-strategy]

| Root          | macOS and Linux                           | Windows                        | Absolute `GOOSE_PATH_ROOT` override |
| ------------- | ----------------------------------------- | ------------------------------ | ----------------------------------- |
| Configuration | `${XDG_CONFIG_HOME:-~/.config}/goose`     | `%APPDATA%/Block/goose/config` | `<root>/config`                     |
| Data          | `${XDG_DATA_HOME:-~/.local/share}/goose`  | `%APPDATA%/Block/goose/data`   | `<root>/data`                       |
| State         | `${XDG_STATE_HOME:-~/.local/state}/goose` | Same as data                   | `<root>/state`                      |
| User plugins  | `~/.agents/plugins`                       | `~/.agents/plugins`            | `<root>/.agents/plugins`            |

The table's XDG notation is schematic: empty or relative XDG values are ignored. Empty or relative
`GOOSE_PATH_ROOT` is also ignored. Windows falls back from `APPDATA` to the roaming known-folder
location, then the conventional home-relative location. `Block` remains part of the Windows path
for compatibility. [Path validation][paths], [XDG implementation][etcetera-xdg],
[Windows application paths][etcetera-windows], [Windows base paths][etcetera-windows-base]

The configuration file is `<config>/config.yaml`. Normal settings are merged from system config,
`GOOSE_ADDITIONAL_CONFIG_FILES`, and user config; environment variables take precedence.
`GOOSE_PROVIDER` and `GOOSE_MODEL` select the backend and model. Secrets are read from the environment
first, then the system keyring; setting `GOOSE_DISABLE_KEYRING` to any value switches to
`<config>/secrets.yaml`. Builds without system-keyring support use that file as well. Keys are
provider-specific, for example `ANTHROPIC_API_KEY` and `OPENAI_API_KEY`. A settings or secrets file's
existence is not proof that the selected backend can authenticate. [Configuration][config],
[Anthropic credentials][anthropic], [OpenAI credentials][openai]

## Native command hooks

Goose reads `<plugin>/hooks/hooks.json` from immediate plugin directories under the user plugin root
and `<project>/.agents/plugins`. The file uses the Open Plugins shape:
`{"hooks":{"PreToolUse":[{"matcher":"...","hooks":[{"type":"command","command":"...","timeout":30}]}]}}`.
`matcher` is a regular expression, `timeout` is seconds, and the default timeout is 30 seconds.
An omitted matcher matches all events; `*` is an invalid regular expression. [Hook loader][hooks]

Discovery adds new plugin paths to `config.yaml` under `plugins.<absolute-path>.enabled: true` and
preserves an existing `false`. Name-based `enabledPlugins` and `disabledPlugins` also apply through
`~/.config/goose/settings.json` and project `.config/goose/{settings.json,settings.local.json}`.
Matching local settings take precedence over project settings, then user settings; a matching disable
wins within one scope. With `GOOSE_PATH_ROOT`, the user settings file is
`<root>/.config/goose/settings.json`, distinct from `<root>/config/config.yaml`. An enabled project
plugin shadows a user plugin with the same directory name. The hook loader does not require a
manifest, although the documented plugin layout includes `plugin.json`. [Plugin discovery][plugins],
[official hook guide][hook-guide]

| Events                                                                           | Execution behavior                                                                                       |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `PreToolUse`                                                                     | Can deny the pending tool call.                                                                          |
| `Stop`                                                                           | Can deny ending the turn and request another model response; the default consecutive-block cap is eight. |
| `PreToolUseResult`                                                               | Observes the pre-tool decision, including denied calls.                                                  |
| `PostToolUse`, `PostToolUseFailure`                                              | Observe successful and failed tool calls respectively.                                                   |
| `SessionStart`, `SessionEnd`, `UserPromptSubmit`                                 | Observe lifecycle events; `SessionStart` may return a banner.                                            |
| `BeforeReadFile`, `AfterFileEdit`, `BeforeShellExecution`, `AfterShellExecution` | Observe recognized file and shell tools; after-events require success.                                   |

Commands receive JSON on stdin and run through `sh -c`, including on Windows, where `sh` must be
available. Goose sets `PLUGIN_ROOT` and replaces literal `${PLUGIN_ROOT}` in commands. Common payload
fields are `event`, `session_id` and nullable `matcher_context`; optional fields include `working_dir`,
`tool_call_id`, `tool_name`, `tool_input`, `tool_output`, `message` and `last_assistant_message`.
Lifecycle payloads do not always include a working directory. Although the payload type defines
`tool_output`, the inspected post-tool emission does not populate it; the event identifies success or
failure without supplying result text. [Payload and runner][hooks], [post-tool emission][tool-hooks]

For blocking events, exit status 2 with stderr or stdout JSON `{"decision":"block","reason":"..."}`
denies the action. Empty successful stdout or `{"decision":"allow"}` allows it. Operational failures
normally allow continuation; `on_failure: "block"` changes that only for `PreToolUse`. Other events
ignore control responses. Stop denials become hidden user messages, with an override after the block
cap. [Decision handling][hooks], [Stop operation][stop-hook]

Lifecycle names do not imply universal delivery: CLI interactive exit, headless completion and session
switching explicitly emit `SessionEnd`; Goose subagent teardown emits it too. The inspected ACP server
does not have an equivalent general shutdown emission. Tool hooks skip already externally executed
calls and the internal final-output tool. Native hooks describe Goose's own execution, not hooks of a
delegated Claude Code or Codex process. [CLI lifecycle][cli-session], [subagent lifecycle][subagent],
[tool dispatch][tool-hooks], [ACP server][acp-server]

## Skills

The canonical writable user root is `~/.agents/skills`, independent of `GOOSE_PATH_ROOT`; the project
root is `<project>/.agents/skills`. Search order is project `.agents/skills`, `.goose/skills`,
`.claude/skills`, enabled project-plugin skills, user `~/.agents/skills`, `<config>/skills`,
`~/.claude/skills`, `~/.config/agents/skills`, enabled user-plugin skills, then built-ins.
The first occurrence of a skill name wins. [Goose roots][skills]

Discovery recursively reads `SKILL.md`, follows directory symlinks with canonical-path cycle
protection, and skips version-control metadata directories. The frontmatter must contain a nonempty
`name` without `/`. A shared `scan-directory` installation under `~/.agents/skills` therefore works
without altering Goose configuration. [Filesystem loader][skill-loader]

## ACP

The stdio command is `goose acp`. Its optional arguments are `--with-builtin <names>` with comma-separated
names and `--enable-scheduler`. Normal Goose configuration and credentials apply; the transport itself
requires no special environment variable. Initialization advertises protocol version 1, session load,
list, delete and close, image and embedded-context prompts, and HTTP MCP servers; audio prompts are
not advertised. Its authentication method is `goose-provider`, which directs users to `goose configure`.
`GOOSE_PROVIDER` and `GOOSE_MODEL` may supply the defaults through the normal settings resolver.
[CLI arguments][cli], [initialization and stdio transport][acp-server]

Goose can also act as an ACP client to another agent. That provider's remote session ID is recorded in
message inference metadata as `providerSessionId`; it is not a Goose child-session ID. The ACP-provider
adapter emits usage only when the final prompt response includes it, and maps input, output and total
tokens. Context-size updates alone do not supply billable usage. [ACP provider][acp-provider]

## Sessions and accounting

The database is `<data>/sessions/sessions.db`, with schema version 18 in the verified release. The
authoritative schema and migrations are in [`session_manager.rs`][sessions]. Important boundaries are:

| Storage                          | Interpretation                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `sessions`                       | Identity, name, working directory, type, UTC timestamps, current provider/model and session settings.                     |
| `messages`                       | `content_json` stores an array of tagged content blocks; `metadata_json` stores visibility, inference and optional usage. |
| `usage_ledger`                   | Per-observation usage with an autoincrement ID, epoch-second timestamp, model, tokens, cost/source and compaction flag.   |
| Unprefixed session token columns | The latest recorded usage/context observation, not lifetime totals.                                                       |
| `accumulated_*` session columns  | Historical accumulated totals; do not add them to ledger totals.                                                          |

`created_timestamp` on messages and ledger rows is epoch seconds. Messages are read in
`(created_timestamp, id)` order; normal appends clamp an older timestamp to the stored maximum. Session
timestamps are SQLite UTC text. Goose also contains normalization for historical millisecond timestamps
in session-list activity calculations. The schema's session types are `user`, `scheduled`, `sub_agent`,
`hidden`, `terminal`, `gateway` and `acp`. Archiving is recorded separately in `archived_at`.
[Storage and ordering][sessions]

The ledger and `parent_session_id` were added at migration 15; cache columns at 14; message metadata at
3; provider/model fields at 6; stable message IDs at 7. Older schemas must be inspected before selecting
optional columns. Legacy JSONL migration is an upstream responsibility; source verification of version
18 does not establish compatibility with every historical format. [Migrations][sessions]

Content tags include `text`, `image`, `document`, `toolRequest`, `toolResponse`, `thinking`,
`redactedThinking`, `systemNotification`, `actionRequired` and `error`. Tool requests use
`toolCall: {status: "success", value: {name, arguments}}`; tool responses use
`toolResult: {status: "success", value: {content, isError?}}`. Both may instead carry
`{status: "error", error: "..."}`. Legacy successful tool results can contain a bare content array.
Tool replies are stored on user-role messages, so user role alone is not evidence of a human prompt.
[Message types][messages], [result serialization][tool-serde]

Message metadata uses camelCase: `userVisible` and `agentVisible` are independent; `inference` records
`provider`, `requestedModel`, optional `resolvedModel` and optional `providerSessionId`. A user-visible
transcript must also respect content-level MCP audience annotations. Hidden context, compaction summaries
and hook markers must not become human prompt previews. The session's current model is not reliable
historical attribution after model switching. [Visibility and inference][messages]

Normal inference usage is attached to the last appended assistant message and also written to the
ledger. Compaction usage is written only to the ledger. Summing message usage and ledger usage therefore
duplicates ordinary requests; summing messages alone misses compaction. On the next usage write after
an upgrade or import, Goose adds any accumulated amount missing from the ledger as a `carried_forward`
row with no model. Its timestamp is the reconciliation time, not the original request time, and its
granularity is session-level. The ledger does not retain historical provider attribution or durations.
Input tokens already include cache reads and writes; the cache fields are subsets and must not be added
again. [Usage attachment][usage], [ledger reconciliation][sessions], [token convention][token-usage]

Goose's `summon` delegates create independent `sub_agent` sessions, link `parent_session_id`, and seed
a new task message. They do not copy the parent's message history. A copied or forked session instead
copies the conversation and settings without a parent link or copied ledger/accumulated totals; copied
message usage must not be counted as new spend. [Delegation][summon], [copy implementation][sessions],
[ACP fork][fork]

## Provider behavior

The kit exposes all six service capabilities plus identity. Hooks install as an owner-specific
`goose-<owner>` directory under the user plugin root, with `plugin.json` and `hooks/hooks.json`.
Skills install under the shared user skills root. Planning, applying, verifying and uninstalling these
artifacts uses the harness ledger; existing configuration and other plugins remain owned by their authors.
Installation verifies files, not plugin enablement or delivery by an already running Goose process.

The session and usage readers target the verified schema-18 tables. They read the database without
writing or migrating it and include archived sessions. Linked `sub_agent` rows become child lanes;
standalone copies remain separate sessions. Unsupported content blocks become skipped records.
Hidden messages and assistant-only content cannot become human prompts. Completed compaction-summary
markers identify compaction boundaries; a ledger row marked as a compaction inference alone is not
proof that compaction completed. No `shadowedBy` relation is inferred: stored visibility is a snapshot,
and banners and tool-pair summaries can already be hidden before a full compaction. The source stores
no summary-to-message IDs. [Compaction layout][compaction-layout], [summary marker][summary-marker],
[tool-pair compaction][tool-pair-compaction]. Transcript summaries use a bounded pass and agree with
folding the full transcript.

Usage comes only from `usage_ledger`, including compaction billing and session-level `carried_forward`
entries. Historical `accumulated_*` amounts not yet reconciled into the ledger are not returned;
pre-ledger databases require an upstream migration. Message usage and current session model/provider
settings are not substitutes. Historical provider attribution, request durations and complete system
prompt snapshots are not exposed. Ledger source pointers anchor the row's `id` column because the
usage is stored in separate scalar columns. The cursor follows autoincrement ledger rows and survives
partial consumption without replaying them.

The data-home resolver follows the supplied host OS and environment; without an OS it assumes POSIX
unless the supplied home has a Windows drive prefix. On Windows with `APPDATA` absent it uses the
conventional `AppData/Roaming` fallback; the platform interface cannot query a redirected Windows
known folder, so such hosts should provide `APPDATA` or an explicit session home. Discovery reads
neither keyring nor YAML secrets. The ACP profile forwards base host variables, `GOOSE_*`,
`ANTHROPIC_*` and `OPENAI_*`; additional provider credentials must be passed explicitly.

## Validation boundaries and icon provenance

The upstream findings above were checked against pinned Rust sources and release metadata. No native
authenticated model turn, live hook delivery, keyring operation, or Windows/Linux execution was performed
for this research. Missing provider-reported usage remains unknown; it must not be presented as zero
actual consumption. Cross-version fixtures and provider tests establish only the scenarios they cover.

The official [`documentation/static/img/goose.svg`][icon] is a standalone 45×45 SVG with a path and
local clipping definition, without scripts, external resources or embedded raster data. The repository
uses [Apache-2.0][license]; no separate asset license accompanies this file. Preserve attribution and the
license copy when using the asset in the website.

[repository]: https://github.com/aaif-goose/goose
[website]: https://goose-docs.ai
[release]: https://github.com/aaif-goose/goose/releases/tag/v1.61.1
[stable]: https://github.com/aaif-goose/goose/tree/66a0e6ce7c1cbe7da735779adcbf2035144f2906
[cli]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose-cli/src/cli.rs
[paths]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/config/paths.rs
[lockfile]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/Cargo.lock
[etcetera-strategy]: https://docs.rs/etcetera/0.11.0/src/etcetera/app_strategy.rs.html
[etcetera-xdg]: https://docs.rs/etcetera/0.11.0/src/etcetera/base_strategy/xdg.rs.html
[etcetera-windows]: https://docs.rs/etcetera/0.11.0/src/etcetera/app_strategy/windows.rs.html
[etcetera-windows-base]: https://docs.rs/etcetera/0.11.0/src/etcetera/base_strategy/windows.rs.html
[config]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/config/base.rs
[anthropic]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/providers/anthropic_def.rs
[openai]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/providers/openai_def.rs
[hooks]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/hooks/mod.rs
[plugins]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/plugins/discovery.rs
[hook-guide]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/documentation/docs/guides/context-engineering/hooks.md
[stop-hook]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/agents/state_machine/ops_stop_hook.rs
[cli-session]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose-cli/src/session/mod.rs
[subagent]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/agents/subagent_handler.rs
[tool-hooks]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/agents/state_machine/tool_hooks.rs
[skills]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/skills/mod.rs
[skill-loader]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/oi-kit-agent/src/skills/discovery.rs
[acp-server]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/acp/server.rs
[acp-provider]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/acp/provider.rs
[sessions]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/session/session_manager.rs
[messages]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/oi-kit-provider-types/src/conversation/message.rs
[tool-serde]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/oi-kit-provider-types/src/conversation/tool_result_serde.rs
[usage]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/agents/state_machine/usage.rs
[token-usage]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/oi-kit-provider-types/src/conversation/token_usage.rs
[summon]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/agents/platform_extensions/summon.rs
[fork]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/acp/server/fork_session.rs
[icon]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/documentation/static/img/goose.svg
[license]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/LICENSE
[compaction-layout]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/oi-kit-agent/src/compaction/layout.rs
[summary-marker]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/oi-kit-context-management/src/summarize.rs
[tool-pair-compaction]: https://github.com/aaif-goose/goose/blob/66a0e6ce7c1cbe7da735779adcbf2035144f2906/crates/goose/src/agents/state_machine/ops_tool_pair_compaction.rs
