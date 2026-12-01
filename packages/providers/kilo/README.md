# Kilo CLI provider

Supports discovery, native plugin hooks, skill installation and ACP for **Kilo CLI** (`kilo`, alias `kilocode`).
This provider targets the CLI, not the VS Code extension or the older CLI's `.kilocode/cli` storage.

## Upstream evidence

Verified against npm [`@kilocode/cli` 7.8.40](https://www.npmjs.com/package/@kilocode/cli/v/7.8.40),
the [CLI documentation](https://kilo.ai/docs/code-with-ai/platforms/cli), and
[`Kilo-Org/kilocode` at `bcf6434662812448162c28b12c63233d048f45aa`](https://github.com/Kilo-Org/kilocode/tree/bcf6434662812448162c28b12c63233d048f45aa).
The repository's CLI package reports that same version. Kilo is an OpenCode fork, but its paths, environment
variables, additional status values and evolving session storage are checked independently.

| Surface                                   | Verified source                                                                                                                                                                                                                                                                                                |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Both executable names                     | [`packages/opencode/package.json`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/package.json)                                                                                                                                                          |
| `--version` / `-v`                        | [`packages/opencode/src/index.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/index.ts)                                                                                                                                                          |
| XDG directories                           | [`packages/core/src/global.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/global.ts)                                                                                                                                                                |
| Credential schema and `KILO_AUTH_CONTENT` | [`packages/opencode/src/auth/index.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/auth/index.ts)                                                                                                                                                |
| `KILO_API_KEY`                            | [`packages/opencode/src/kilocode/provider/provider.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/kilocode/provider/provider.ts)                                                                                                                |
| Plugin search roots and file loading      | [`config/paths.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/config/paths.ts), [`config/plugin.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/config/plugin.ts)                 |
| Plugin callbacks and event forwarding     | [`packages/plugin/src/index.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/plugin/src/index.ts), [`plugin/index.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/plugin/index.ts)               |
| Status payloads and publication           | [`session-status-event.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/schema/src/session-status-event.ts), [`session/status.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/session/status.ts) |
| Shared skills scan                        | [`skill/index.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/skill/index.ts)                                                                                                                                                                    |
| ACP launch and protocol                   | [`cli/cmd/acp.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/cli/cmd/acp.ts), [`acp/service.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/acp/service.ts)                       |
| Database location and session schema      | [`database/database.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/database/database.ts), [`session/sql.ts`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/session/sql.ts)                   |
| Website icon                              | Official [`favicon.svg`](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/kilo-docs/public/favicon/favicon.svg), from the MIT-licensed upstream repository; XML declaration and editor identifiers removed                                                          |

## Discovery and authentication

The data home is `$XDG_DATA_HOME/kilo`, defaulting to `~/.local/share/kilo`. Discovery uses `kilo.db` and
`auth.json` as agent-owned evidence. Configuration, plugin and skill files written by an installer do not establish
an installation. Preview channels can use `kilo-<channel>.db`; without a command or auth file those databases alone
are not discovery evidence.

Global configuration is under `$XDG_CONFIG_HOME/kilo`, defaulting to `~/.config/kilo`, using `kilo.json[c]` or
legacy `opencode.json[c]` names. Project `.kilo` and legacy `.kilocode` directories are also searched. Kilo does
not inherit OpenCode's `.opencode` or XDG `opencode` directories. Cache and state normally use `$XDG_CACHE_HOME/kilo`
(`~/.cache/kilo`) and `$XDG_STATE_HOME/kilo` (`~/.local/state/kilo`); upstream can fall back to a state directory
under its data home. These are not additional kit installation roots.

The auth file maps providers to `api`, `oauth` or `wellknown` credentials. Discovery parses the required fields but
returns only whether a recognized entry is present. It does not validate credentials remotely or infer expiry.
Nonblank `KILO_API_KEY` and `KILO_AUTH_CONTENT` report configured authentication. The latter overrides the auth file
upstream; the discovery interface observes presence only, so an invalid or empty JSON override can still report
configured authentication. No login command is executed. Version probing can initialize upstream XDG directories.

## Hooks and installation

Kilo loads `{plugin,plugins}/*.{js,ts}` from its configuration search roots. The installer writes one owner-specific
bridge to `$XDG_CONFIG_HOME/kilo/plugins/<owner>.js`, or `~/.config/kilo/plugins/<owner>.js`, without editing shared
configuration. `KILO_CONFIG_DIR` adds a search directory; the normal global directory is still searched. `KILO_CONFIG`
and `KILO_CONFIG_CONTENT` supply configuration but do not relocate this global plugin directory.

The dialect covers `session.status`, `session.idle`, `tool.execute.before` and `tool.execute.after`. Busy means turn
start; idle means turn finish; retry is activity; Kilo's offline question state is blocked. Scheduled and unknown
statuses remain unknown, never completed. Both idle signals can occur for one transition. Tool callbacks carry
`sessionID`, `tool` and `callID`; bus events retain their native properties and receive the plugin's directory.
Only these verified events are exposed. No shell-hook configuration or complete session lifecycle is claimed.

The bridge shares the tested event-plugin renderer with OpenCode. Delivery failures do not fail the agent.
Finish commands have a five-second process-tree cutoff and delay subsequent sends; tool callbacks only enqueue
delivery. Kilo does not await bus callbacks, so finish hooks cannot pause the model's next turn. Unlike the OpenCode
dialect, Kilo reads only the native `properties.sessionID`, never an inferred current session.

Skills install under `~/.agents/skills/<name>`. `KILO_DISABLE_EXTERNAL_SKILLS` can disable that scan; `--pure` /
`KILO_PURE` disables external plugins. Installation verification checks owned artifacts, not whether a running
Kilo instance has loaded them. User configuration and unrelated plugins remain untouched during uninstall.

## ACP

The launch is `kilo acp`, with newline-delimited JSON on stdin/stdout. Upstream advertises ACP protocol version 1,
session loading and image/embedded-context prompts. The kit forwards its base environment, `KILO_*`, `*_API_KEY`
and common model-provider environment families. There is no verified dedicated system-prompt channel; the kit
places a supplied system prompt in the first prompt block. Configure credentials before connecting. Upstream's
optional terminal-auth metadata still names `opencode`; this provider does not rely on that login launcher.

## Deliberately unsupported local readers

Kilo persists transcripts and token usage. The current schema includes legacy `message`/`part` records alongside
`session_message`, `session_input`, session-level token counters and durable `session.next.*` events. The
[event definitions](https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/schema/src/session-event.ts)
also have distinct settlement versions. Complete replay, fork inheritance, migration overlap and incremental token
deduplication have not been verified across these generations. Consequently this provider intentionally exports
neither `sessions` nor `usage`; sharing OpenCode ancestry is not sufficient to reuse its reader safely.

Provider conformance and synthetic fixtures test discovery, credential redaction and the supported hook payloads.
The rendered bridge is executed with a controlled process host, and installation is exercised through the harness
ledger. Shared renderer regressions remain covered by the existing OpenCode bridge tests. A real authenticated
Kilo run, native Windows execution and an end-to-end model prompt over ACP have not been tested.
