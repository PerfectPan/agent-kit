# Cline CLI provider

Private implementation of the official [Cline CLI][cli-readme], bundled into `@rivus/agent-kit`.
The provider covers identity, discovery, native file hooks, hook/skill installation, ACP, local sessions
and token usage. Storage formats are verified below against the same stable CLI source. The VS Code
extension and JetBrains plugin are separate hosts; their storage and hook adapters are not evidence for
CLI behavior.

## Verified upstream baseline

Research checked the npm registry and official source on 2026-12-01:

| Artifact                  | Verified value                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Published CLI             | [`cline@3.0.76`][npm-cline], installed with `npm install -g cline`, executable `cline`                                    |
| Stable source             | [`cli-v3.0.76`, commit `2a0f0485807a95c181bf8077da5689101f8b3cb1`][stable]                                                |
| Repository HEAD inspected | `d92f9393acec3f7f6d8b2bdf59f2c7e1d23ccb87`; CLI source, SDK, docs and branding assets match the stable tag                |
| Other npm package         | [`@cline/cli@0.0.13`][npm-old-cli] exposes `clite` and points to `cline/sdk`; it is not the published `cline` entry point |
| Version probe             | `cline --version`, also `-V` and `cline version`                                                                          |
| Published platforms       | macOS, Linux and Windows, each with arm64 and x64 builds                                                                  |

The source workspace package happens to be named `@cline/cli`; its [build and publication scripts][publish]
publish the `cline` wrapper and platform-specific native packages. Registry metadata determines the
installation recipe, not that internal workspace name. [Version flags][program] and [platform targets][build]
are verified in the stable source. This research inspected source and package metadata; it did not perform
an authenticated model run or a native Windows/Linux execution.

## Homes, configuration and authentication

The [shared path resolver][paths] is used by the CLI:

| Location                            | Default                                   | Override                                                   |
| ----------------------------------- | ----------------------------------------- | ---------------------------------------------------------- |
| Cline configuration root            | `~/.cline`                                | `CLINE_DIR`, or the CLI's higher-priority `--config <dir>` |
| Runtime data                        | `<cline-root>/data`                       | `CLINE_DATA_DIR`                                           |
| Provider credentials and selections | `<data>/settings/providers.json`          | `CLINE_PROVIDER_SETTINGS_PATH`                             |
| General settings                    | `<data>/settings/global-settings.json`    | `CLINE_GLOBAL_SETTINGS_PATH`                               |
| MCP settings                        | `<data>/settings/cline_mcp_settings.json` | `CLINE_MCP_SETTINGS_PATH`                                  |
| Session artifacts                   | `<data>/sessions`                         | `CLINE_SESSION_DATA_DIR`                                   |
| SQLite directory                    | `<data>/db`                               | `CLINE_DB_DATA_DIR`                                        |

[`--config` is resolved before provider settings are constructed][main]. `--data-dir <dir>` enables the
CLI's isolated-state mode and sets its data, database, session, team, provider-settings and hook-log
environment paths together for normal CLI execution; it does not relocate skills or file hooks.
The ACP branch returns before this isolation setup, so use the path environment variables rather than
`--data-dir` for ACP isolation. `CLINE_CONFIG_DIR` and `CLINE_HOME`
are not the CLI's configuration-root variables. The home defaults follow the host's home directory;
Windows is not redirected to an invented `%APPDATA%` location. [Isolation implementation][sandbox]

The [provider-settings schema][stored-auth] has `version: 1`, optional `lastUsedProvider`, `modes`, and
`providers`, keyed by provider ID. Each entry contains `settings`, `updatedAt`, and `tokenSource`.
Credential-bearing fields in [settings][auth-settings] include `apiKey` and
`auth.{apiKey,accessToken,refreshToken,expiresAt}`. A file can contain no configured providers, so its
existence is not proof of authentication. This provider requires the CLI executable for discovery,
so shared SDK credential files are not installation evidence either. No credential values belong in
provider metadata or diagnostics.

ACP accepts `CLINE_API_KEY` directly. Otherwise its [restoration code][acp-agent] checks the `cline`,
`cline-pass` and `openai-codex` authentication methods for a persisted API key or access token. A generic
BYOK provider entry alone does not prove ACP readiness. Login can require refreshing stored OAuth
credentials; metadata discovery does not verify token validity. [Authentication methods][acp-auth]

Discovery runs only `cline --version` and observes nonblank `CLINE_API_KEY` presence; it does not read
saved credentials or run login commands. The npm launcher can cache an OS certificate bundle before
starting the binary. Installer-created skills, hook files and empty configuration directories are not
evidence that the CLI executable is installed.

## Native file hooks

CLI hooks are scripts discovered from fixed filenames, not a `settings.json` hooks array. Search roots
are `~/Documents/Cline/Hooks`, `<cline-root>/hooks`, `<workspace>/.clinerules/hooks` and
`<workspace>/.cline/hooks`. The first root preserves the uppercase `Hooks`; the other roots use lowercase
`hooks`. All matching files run, including files for the same event in different roots. [Paths][paths],
[file discovery][hook-files]

The basename is matched case-insensitively after removing one supported extension. Only regular files
directly inside those roots are discovered: symlinks, nested owner directories and names such as
`owner-TaskStart.cjs` are not hook registration mechanisms. Supported extensions are no extension,
`.sh`, `.bash`, `.zsh`, `.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`, `.py` and `.ps1`.
Fixed `<Event>.cjs` installation therefore must preserve a pre-existing file owned by another installer
or the user. Other extensions can coexist, but still execute independently. [File discovery][hook-files]

| Filename stem      | Payload `hookName` | Native execution semantics                                                |
| ------------------ | ------------------ | ------------------------------------------------------------------------- |
| `TaskStart`        | `agent_start`      | Detached before a runtime run                                             |
| `TaskResume`       | `agent_resume`     | Replaces start when `CLINE_HOOK_AGENT_RESUME=1`                           |
| `TaskComplete`     | `agent_end`        | Detached after a successful runtime run                                   |
| `TaskCancel`       | `agent_abort`      | Detached for an abort reason containing cancel, abort or interrupt        |
| `TaskError`        | `agent_error`      | Detached after a failed run carrying an error                             |
| `PreToolUse`       | `tool_call`        | Blocking before the tool, with response control                           |
| `PostToolUse`      | `tool_result`      | Blocking after the tool, with response control                            |
| `UserPromptSubmit` | `prompt_submit`    | Detached on a user `message-added` event                                  |
| `SessionShutdown`  | `session_shutdown` | Dispatched on an aborted run; not a general normal-process-exit guarantee |

`PreCompact` is recognized as a filename but maps to no executable hook event, so it must not be
advertised as supported. The runtime [constructs a fresh run for each conversation turn][orchestrator];
`TaskStart` and `TaskComplete` are run boundaries, not durable session creation and deletion. Prompt
hooks have a further limitation: orchestrated sessions may seed the user prompt into initial messages
without emitting the `message-added` event. [Hook execution and lifecycle mapping][hook-runtime]

[Input JSON][hook-events] arrives on stdin. Common fields are `clineVersion`, `timestamp`, `taskId`,
`sessionContext.rootSessionId`, `workspaceRoots`, `userId`, `agent_id` and nullable `parent_agent_id`,
with optional `workspaceInfo`. `taskId` comes from the runtime conversation ID, falling back to its run
ID and agent ID; it is distinct from the root session ID and agent ID. Tool payloads include
`iteration`, `tool_call: { id, name, input }` or
`tool_result: { id, name, input, output, error?, durationMs, startedAt, endedAt }`. Compatibility fields
`preToolUse` and `postToolUse` carry stringified parameters; prompts use
`userPromptSubmit: { prompt, attachments }`. Child attribution uses `parent_agent_id`, while the root
session is available in `sessionContext`.

Blocking tool hooks have a 120-second default timeout. Their stdout JSON may return `cancel`,
`errorMessage`, `context` or `contextModification`, and `overrideInput`. Cancellation stops the run;
non-cancelling context is injected, and only a before-tool response can replace tool input. A final
`HOOK_CONTROL` line separated from its JSON by a tab is also accepted. A nonzero exit code by itself is
not a blocking decision; spawn failures, timeouts and malformed JSON are logged and continue. Detached
lifecycle hooks ignore stdout control. [Hook runtime][hook-runtime], [subprocess runner][hook-runner]

No executable permission bit is required: the runtime chooses an interpreter. `.cjs`, `.js` and `.mjs`
run as `node <file>`, so Node must be on `PATH`; shell scripts use bash, TypeScript uses `bun run`,
and Python uses `python3` or Windows `py -3` with a `python` fallback. `.ps1` uses Windows PowerShell
on Windows and `pwsh` elsewhere. The implementation supports all three published OS families, but
the interpreter must be installed. `--hooks-dir` currently only assigns `CLINE_HOOKS_DIR`; the stable
file-hook resolver does not consume it, so it is not a verified alternate installation root.
[Interpreter selection][hook-runtime], [CLI flag handling][main]

## Installation behavior

The installer writes one `<Event>.cjs` file per registered wire event under `<cline-root>/hooks` and
skills under `~/.agents/skills/<name>`. Existing files at the same path go through the harness's
conflict checks; no user settings, credentials or other hook extensions are edited. A second owner
requesting different content at the same event file conflicts rather than silently replacing the first owner. Start a new
Cline run after installation.

The generated Node scripts relay JSON stdin, stdout and exit status to the registered shell command.
They stop the child process tree at the requested timeout, capped at 114 seconds to allow cleanup before Cline's native 120-second tool-hook deadline; the default is also 114 seconds. Windows tree
cleanup uses `taskkill` with a further five-second bound. The upstream detached lifecycle hooks still
ignore the response. File verification confirms owned artifacts, not that a live CLI loaded them.
The harness does not yet inspect Cline's file-hook roots for duplicate registrations; hooks in another
extension or workspace root may also run.

## Skills

Cline scans `~/.agents/skills` independently of `CLINE_DIR`, making it suitable for shared
`scan-directory` installation. It also scans `<cline-root>/skills` and workspace `.clinerules/skills`,
`.cline/skills`, `.claude/skills` and `.agents/skills`. A skill directory contains `SKILL.md`; directory
symlinks are supported here even though file-hook symlinks are not. Later roots override earlier roots
for the same normalized skill name, so the shared user root has precedence over the earlier roots.
[Search order][paths], [skill loading][skill-loader], [duplicate resolution][instruction-loader]

The [official skills guide][skills-doc] describes the `SKILL.md` format, but its UI instructions are
extension-oriented and its path list omits some roots that the CLI source scans. Installation follows
the stable CLI loader rather than inferring behavior from that UI.

## ACP

The documented stdio command is `cline --acp`, with no required environment variables or adapter
package. `CLINE_API_KEY` supplies credentials, `CLINE_PROVIDER` pins the provider and disables provider
switching, and `CLINE_MODEL` selects the initial model. `--auto-approve true` is optional; default ACP
sessions ask the client for tool permissions. [Official ACP guide][acp-doc]

The [implementation][acp-agent] keeps a map of independent sessions, supports `session/new` and
`session/load`, and preserves a session manager across prompts. Initialization does not require login;
session creation or loading returns authentication-required when neither an environment key nor
restorable credentials exist. On restart, the loaded conversation uses the current default provider
and model because those selections are not restored per ACP session.

Prompt text blocks are joined with a newline. There is no dedicated `_meta` system-prompt channel;
a first text block can carry caller instructions. Initialization advertises image support, but the
stable prompt implementation filters out non-text blocks. Do not infer working image delivery from
that advertisement alone. The normal CLI's `--system`, `--provider`, `--model` and `--data-dir` flags
are not forwarded or applied by its ACP launch path; `--config` works through the early pre-pass.
[ACP agent][acp-agent], [launch routing][main]

## Local sessions and usage

The following formats were traced through the writer and reader paths at the stable commit above.
They belong to the shared SDK used by the CLI; the VS Code extension's legacy `taskHistory`,
`api_conversation_history.json` and `ui_messages.json` are not this storage format.

### Storage and discovery

`CLINE_SESSION_DATA_DIR` directly selects the session artifact root. Otherwise the root is
`<CLINE_DATA_DIR>/sessions`, or `<CLINE_DIR>/data/sessions`, finally `~/.cline/data/sessions`.
The database has its own `CLINE_DB_DATA_DIR` override. All environment overrides are trimmed; empty
values are ignored. `--config` changes the configuration root, while `--data-dir` sets the runtime
paths together as described above. [Path resolution][paths], [CLI isolation][sandbox]

| Artifact                                                       | Stable format and purpose                                                                                                                                                                                      |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<data>/db/sessions.db`                                        | SQLite `sessions` index; metadata JSON, model/provider, workspace, lifecycle timestamps, child relationships and message-file path                                                                             |
| `<session-root>/sessions.index.json`                           | File-backend index: `{ version: 1, sessions: { [sessionId]: SessionRow } }`, using camelCase row fields                                                                                                        |
| `<session-root>/<root-id>/<root-id>.json`                      | Root manifest: version 1, snake_case fields including `session_id`, `started_at`, `ended_at?`, `cwd`, `workspace_root`, `messages_path?`, `compaction_path?`, plus `provider`, `model`, `prompt?`, `metadata?` |
| `<session-root>/<root-id>/<root-id>.messages.json`             | Canonical root conversation snapshot, rewritten as a complete JSON document                                                                                                                                    |
| `<session-root>/<root-id>/<agent-id>.messages.json`            | Subagent snapshot; session ID is `<root-id>__<agent-id>`                                                                                                                                                       |
| `<session-root>/<root-id>/<agent-id>__<task-id>.messages.json` | Teammate task snapshot; session ID is `<root-id>__teamtask__<agent-id>__<task-id>`                                                                                                                             |
| `<session-root>/<root-id>/<root-id>.compaction.json`           | Optional compacted working context, separate from canonical conversation history                                                                                                                               |

SQLite initialization failure selects the file backend; it does not change the session artifact
layout. Legacy SQLite migrations add missing index columns. Child rows have their own index records
and message snapshots, but the child writer does not create root-style manifests. Consequently,
artifact readers must inspect the root's sibling message files to discover child lanes without an
index. Remote/hub-only sessions need not have locally readable artifacts. [Backend selection][backend],
[SQLite schema][sqlite-schema], [file index][file-session-service], [artifact paths][session-artifacts],
[root writer][session-persistence], [child writer][team-children]

Ordinary spawned/configured subagents start with fresh conversations; they do not inherit the parent's
transcript. Teammate continuation reuses the teammate's conversation while allocating another task
snapshot, so the same earlier message IDs and metrics can occur in multiple teammate files. Deduplication
must span those task files rather than treating each filename as independent usage.
[Delegated-agent construction][delegated-agent], [teammate execution][team-runtime],
[child persistence][team-children]

Root display titles live in `metadata.title`, with an initial title derived from the first prompt
line and limited to 120 characters. Manifests and index timestamps use ISO strings; message `ts`
is epoch milliseconds, and snapshot `updated_at` is the write time, not each message's creation time.
A missing or malformed manifest/message snapshot can occur during a write: these files use direct
`writeFileSync`, whereas compaction sidecars use an atomic replacement. A reader must tolerate
incomplete JSON and must not interpret a failed parse as an empty successful scan.
[Metadata construction][session-data], [manifest and snapshot store][manifest-store]

### Transcript schema

A snapshot contains `version: 1`, `updated_at`, `sessionId`, `agent` (`lead`, `subagent` or `teammate`),
`messages`, optional `taskType` and `system_prompt`, and an `origin` object. Origin includes `source`,
`mode`, `sessionId`, optional `parentThreadId`, `subagent`, `version` and `trigger`. The parent thread
and subagent fields identify child ownership; they are not message request IDs. [Snapshot writer][session-data]

Stored messages have `role: "user" | "assistant"`; `content` can be a string or an array of blocks.
Optional fields include `id`, `ts`, `metadata`, `modelInfo: { id, provider, family? }`, and `metrics`.
The writer supplies a new ID when one is missing and preserves existing IDs. Legacy top-level
`modelId`/`providerId` are normalized into `modelInfo`. [Message types][message-types],
[normalization][session-data]

| Block                    | Relevant persisted fields                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| `text`                   | `text`                                                                                           |
| `thinking`               | `thinking`; optional provider signature, `call_id`, `details`, `summary`                         |
| `redacted_thinking`      | Opaque `data`; it is not readable reasoning text                                                 |
| `tool_use`               | `id`, `name`, `input`; optional provider `call_id`                                               |
| `tool_result`            | `tool_use_id`, `name`, `content`, optional `is_error`; content is text or text/image/file blocks |
| `image`, `file`, `media` | Image bytes/MIME type, file content/path, or generated-media payload                             |

Tool results are stored inside user messages and correlate through `tool_use_id` to `tool_use.id`;
there is no persisted `tool` role. Assistant `metadata.modelToolActivities` can additionally retain
provider/client tool observations. Upstream's display projector turns those into tool messages before
the owning assistant message, without metrics; their positions relative to text were not retained.
`metadata.displayOnly` marks presentation-only messages excluded from model replay and usage fallback.
[Message types][message-types], [message codec][message-codec], [display projection][display-messages]

The upstream messages-format document describes a narrower array-only shape and terminal-only
metrics. The actual types and writer accept string content and preserve per-model-turn metrics;
compatibility follows those implementations. [Upstream format document][messages-contract],
[metadata persistence][session-data]

### Usage, copies and compaction

`metrics` may contain `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens` and `cost`.
The runtime normally stamps the usage delta for a model turn onto its assistant message. At completion,
`withLatestAssistantTurnMetadata` preserves those metrics. Only when no new non-display-only assistant
has metrics does it attach the run's aggregate usage to the last assistant. There is no persisted flag
that distinguishes this fallback from model-turn usage, so these records do not prove individual API
request counts. Missing fields must remain missing rather than being replaced with zero by the reader.
[Runtime metric stamping][agent-runtime], [fallback logic][session-data]

Native gateway `inputTokens` includes cache reads and writes; adding cache counts again inflates the
input total. The gateway subtracts reasoning tokens from `outputTokens`, tracks reasoning separately,
and calculates cost using the original output count. The persistence codec then drops that separate
reasoning count. Stored output therefore cannot establish an inclusive output-token total, and an
absent thinking block does not prove zero reasoning tokens. Stored `cost` can be retained, but missing
reasoning/output totals cannot be reconstructed from these snapshots. [Usage normalization][usage-normalization],
[persistence codec][message-codec]

Root metadata also carries cumulative `usage` and `aggregateUsage`; the latter includes teammate
usage. Adding either to message metrics would count the same work again. Compaction sidecars contain
`source_message_count`, optional source hash/boundary, compacted `messages` and optional `system_prompt`.
The runtime preserves canonical history separately. Compacted messages may carry cumulative
`metadata.usageBefore`; these are not additional usage records. [Turn persistence][local-runtime-host],
[compaction state][session-compaction], [basic compaction][basic-compaction]

CLI fork copies canonical messages, including IDs, timestamps and metrics, then records
`metadata.fork.forkedFromSessionId` and `forkedAt`. Imported Claude Code, Codex and OpenCode histories
also retain foreign usage. Their manifests record `metadata.importedFrom` and
`metadata.sessionHistoryOrigin.mode: "import"`; snapshots expose the import origin. Those flags persist
when the user resumes the imported session. Importers do not preserve a durable original-message ID or
an imported-prefix count, and imported token semantics can differ from native Cline semantics.
Timestamp cutoffs and ID spelling alone are not general provenance guarantees. Readers must avoid
billing copied history as new Cline work and state any conservative exclusion of ambiguous records.
[Fork operation][cli-fork], [fork metadata][cli-fork-metadata], [import persistence][session-import],
[Claude import metrics][claude-import], [history origin][history-origin]

### Reader behavior and limits

The provider discovers root manifests and canonical main/child message snapshots directly, without
requiring a usable SQLite or file index. Compaction context and cumulative manifest totals do not add
usage records. Rewritten snapshots are read whole and deduplicated by message identity rather than a JSONL byte offset.
The cursor keeps billed IDs and accounting fingerprints; ordinary rewrites and late metrics do not replay
settled records. Changed settled metrics report `SourceChanged` and clear the cursor; incomplete JSON
reports `ReadFailed` without advancing it. Messages lacking an ID or timestamp are not billed.
Transcript source pointers cover the whole snapshot, with the message array position as their logical line.
Usage granularity is conservatively `turn`, since the persisted fallback has no distinguishing marker.
The public records expose known input, cache and cost values; inclusive `outputTokens`, `reasoningTokens`
and `totalTokens` remain `undefined` because the upstream codec loses the reasoning count.

Fork history is compared with the canonical parent's message IDs so copied usage is not billed again.
A missing/unreadable required parent is a read failure. Imported ancestry has no reliable per-message
native/foreign discriminator: usage reports `UnknownFormatGeneration` and preserves the previous cursor
instead of guessing from timestamps or ID prefixes. Imported transcript text remains readable. These
restrictions also apply when a fork descends from an imported session.

Authenticated model execution, provider billing reconciliation and formats from other CLI versions
remain unverified. The tests use sanitized synthetic fixtures shaped from the inspected stable source;
they are not captures of authenticated CLI runs.

## Validation boundaries

The official npm wrapper and macOS arm64 binary archives were checked against registry SHA-512
integrities. The native `--version` and `--help` commands ran with an isolated home; `cline --acp`
returned protocol version 1 and agent version 3.0.76 on `initialize`, then the expected
`-32000` authentication-required response to `session/new` without credentials. This did not invoke
a model. Provider and cross-provider tests use synthetic payloads; installation tests execute generated
Node hook files and exercise install/verify/uninstall and conflict preservation. Authenticated native
hook delivery and model turns, actual token accounting and native Windows/Linux execution remain
unverified.

## Icon provenance

The official [`assets/branding/logos/cline-icon-dark.svg`][icon] is a standalone 113×113 SVG containing
one path and two rounded rectangles, without scripts, external resources or embedded raster data.
The repository [license][license] is Apache-2.0; no separate license accompanies this asset. Preserve
the source attribution when adapting its fill to the icon system. The unchanged asset ships with
its [license copy](../../../apps/website/public/licenses/cline.txt).

[cli-readme]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/README.md
[npm-cline]: https://registry.npmjs.org/cline/3.0.76
[npm-old-cli]: https://registry.npmjs.org/@cline%2fcli/0.0.13
[stable]: https://github.com/cline/cline/tree/2a0f0485807a95c181bf8077da5689101f8b3cb1
[publish]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/apps/cli/script/publish-npm.ts
[build]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/apps/cli/script/build.ts
[program]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/apps/cli/src/commands/program.ts
[paths]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/shared/src/storage/paths.ts
[main]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/apps/cli/src/main.ts
[sandbox]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/apps/cli/src/utils/helpers.ts
[stored-auth]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/types/provider-settings.ts
[auth-settings]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/services/llms/provider-settings.ts
[acp-auth]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/apps/cli/src/acp/auth.ts
[hook-files]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/hooks/hook-file-config.ts
[hook-runtime]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/hooks/hook-file-hooks.ts
[hook-runner]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/hooks/subprocess-runner.ts
[hook-events]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/shared/src/hooks/events.ts
[orchestrator]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/runtime/orchestration/session-runtime-orchestrator.ts
[skill-loader]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/extensions/config/user-instruction-config-loader.ts
[instruction-loader]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/extensions/config/unified-config-file-watcher.ts
[skills-doc]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/docs/customization/skills.mdx
[acp-doc]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/docs/usage/acp.mdx
[acp-agent]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/apps/cli/src/acp/acpAgent.ts
[backend]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/runtime/host/host.ts
[sqlite-store]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/services/storage/sqlite-session-store.ts
[sqlite-schema]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/shared/src/db/sqlite-db.ts
[session-artifacts]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/services/session-artifacts.ts
[session-manifest]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/session/models/session-manifest.ts
[session-data]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/services/session-data.ts
[icon]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/assets/branding/logos/cline-icon-dark.svg
[license]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/LICENSE
[file-session-service]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/session/services/file-session-service.ts
[session-persistence]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/session/services/persistence-service.ts
[manifest-store]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/session/stores/session-manifest-store.ts
[message-types]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/shared/src/llms/messages.ts
[message-codec]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/runtime/config/agent-message-codec.ts
[display-messages]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/session/display-messages.ts
[messages-contract]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/docs/messages-contract-v1.md
[agent-runtime]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/agents/src/agent-runtime.ts
[usage-normalization]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/llms/src/providers/ai-sdk.ts
[local-runtime-host]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/runtime/host/local-runtime-host.ts
[session-compaction]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/session/models/session-compaction.ts
[basic-compaction]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/extensions/context/basic-compaction.ts
[cli-fork]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/apps/cli/src/runtime/interactive/session-runtime.ts
[cli-fork-metadata]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/apps/cli/src/runtime/interactive/fork/metadata.ts
[session-import]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/services/session-import/service.ts
[claude-import]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/services/session-import/claude-code.ts
[history-origin]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/session/history-origin.ts
[team-children]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/session/team/team-child-session-manager.ts
[delegated-agent]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/extensions/tools/team/delegated-agent.ts
[team-runtime]: https://github.com/cline/cline/blob/2a0f0485807a95c181bf8077da5689101f8b3cb1/sdk/packages/core/src/extensions/tools/team/multi-agent.ts
