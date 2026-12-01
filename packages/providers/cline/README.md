# Cline CLI provider

Private implementation of the official [Cline CLI][cli-readme], bundled into `@rivus/agent-kit`.
The provider covers identity, discovery, native file hooks, hook/skill installation and ACP. Local transcript
and token-usage readers are omitted pending the compatibility checks described below. The VS Code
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

## Sessions and usage intentionally omitted

The CLI does persist sessions and usage. Stable source identifies:

- `<data>/db/sessions.db` with a `sessions` index and legacy column migrations. If SQLite cannot initialize,
  the local backend falls back to `<session-root>/sessions.index.json`; runtime routing also supports hub
  and remote backends. [Backend selection][backend], [SQLite store][sqlite-store], [schema][sqlite-schema]
- `<session-root>/<session-id>/<session-id>.json`, a version-1 session manifest, and
  `<session-id>.messages.json`, a rewritten version-1 message snapshot. There are separate compaction
  sidecars and different child-message filenames for subagents and team tasks.
  [Artifact paths][session-artifacts], [manifest schema][session-manifest]
- Message `metrics` with `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens` and `cost`.
  Persistence keeps per-turn metrics when available; otherwise it puts aggregate run usage on the last
  assistant message. Message files also contain model metadata, timestamps, origin and optional
  `system_prompt`. [Message persistence][session-data]

These are verified implementation formats, not a verified cross-version interchange interface. This
provider does not yet have published-CLI fixtures covering older migrations, SQLite/file fallback,
rewritten snapshots, imported/forked history, compaction and child lanes, or deduplication of per-turn
versus aggregate usage. Sessions and usage remain absent from its capabilities until that behavior is
validated. Reusing a VS Code `taskHistory`/`api_conversation_history.json` reader would not establish
compatibility with this CLI format.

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
