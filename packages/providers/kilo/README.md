# Kilo CLI provider

Supports discovery, native plugin hooks, skill installation, local sessions, token usage and ACP for **Kilo CLI** (`kilo`, alias `kilocode`).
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

## Local readers

The readers discover `$XDG_DATA_HOME/kilo/kilo.db` (default `~/.local/share/kilo/kilo.db`) read-only.
An explicit database path can be passed to loading/decoding; session references also need their session ID.
Automatic discovery does not follow `KILO_DB`, preview-channel databases, legacy JSON files or the older
`.kilocode/cli` layout. The inspected CLI migrates JSON history into its database; the kit never runs migrations.

Session bodies and step usage share one read transaction. Sessions include user/assistant text, reasoning, tool calls/results, compaction markers and nested `parent_id`
lanes. Missing parents stay discoverable; cycles retain a deterministic root. Synthetic and ignored user text
remains visible but does not count as a user prompt. Tool errors retain their text. The reader does not claim
system prompts, tool schemas, hook history or compaction token counts. Summaries use the transcript fallback.

Requests and usage come from `step-finish` parts, including per-step routed models, cost and active elapsed time
(or a valid start/end span). Assistant and session counters are never added; an assistant without step records
remains a request with unknown usage. Missing token fields stay absent, and only known input/output totals are
combined. SQLite row pointers allow every emitted event and usage record to be traced back to its stored JSON.

Usage discovery includes WAL modification time. Decoding pages first by row ID and then by `(time_updated, id)`,
retaining queued records when iteration stops early and suppressing recently reported step IDs through the shared
SQLite settlement cursor. Completed step parts count even while the assistant is still running. Public `scanUsage`
also deduplicates stable database-path/session/part keys across its time window. Like the shared SQLite decoder, a direct decoder
cursor remembers 256 reported IDs; a much older step edited again can reappear, while `scanUsage` keeps window-wide
request deduplication. Deleted records are not negative usage corrections.

Fork history is excluded from usage when a zero-cost step belongs to a message created before that session.
This retains new free-model calls and copied transcript text, but is a timestamp-based inference: imports and
backward clocks can be ambiguous because upstream stores no durable fork origin. The limitation applies to both
session request totals and usage scans.

The released CLI's legacy projection is authoritative. Empty V2 tables, null-sequence rows and shell/compaction
mirrors alongside legacy messages do not add usage. V2-only histories, queued-only inputs and non-mirror V2
messages return `UnknownFormatGeneration`; usage scans report that failure while still returning readable legacy
steps. Durable events are not replayed or charged again. A future V2 reader needs its own settlement/version logic.

## Local storage evidence

The fixed upstream commit has two storage generations. Their presence in one database is not a format selector:
Kilo's retained CLI prompt handler calls `SessionPrompt`, whose transcript reader uses `message` / `part`.
The core V2 runner uses `session_message` / `session_input`. With `KILO_EXPERIMENTAL_EVENT_SYSTEM`, the retained
CLI also writes V2 shell and compaction events, so V2 rows can accompany an otherwise legacy transcript.
See the [CLI handlers][kilo-handlers], [legacy reader][kilo-message-reader], [CLI prompt loop][kilo-prompt],
[compaction writer][kilo-compaction] and [V2 reader][kilo-v2-reader]. These observations describe upstream storage;
they do not imply complete compatibility with every generation.

### Database selection

[Database.path()][kilo-database] resolves `KILO_DB` first: an absolute path is used directly, a relative path is
under the Kilo data home, and `:memory:` has no readable file. Otherwise `latest`, `beta` and `prod` builds use
`kilo.db`; `KILO_DISABLE_CHANNEL_DB=1` or `true` also selects that name. Other build channels replace characters
outside `[a-zA-Z0-9._-]` with `-` and use `kilo-<channel>.db`. They fall back to an existing
`opencode-<channel>.db` only when the Kilo-named file does not exist. The channel is a
[build-time constant][kilo-version], not a runtime `KILO_CHANNEL` override. Separate databases must not share an
incremental usage identity accidentally.

### Legacy transcript and usage

The [SQL definitions][kilo-sql] store IDs and foreign keys in columns; JSON `message.data` omits `id` and
`sessionID`, and `part.data` omits `id`, `messageID` and `sessionID`. The
[projector][kilo-projector] upserts these records from durable V1 events. The CLI orders messages by
`(time_created, id)` and parts by ID. Timestamps are epoch milliseconds. The
[V1 schemas][kilo-v1-schema] define user/assistant messages and text, reasoning, tool, compaction and step parts;
assistant model fields are `modelID` / `providerID`, and tool identity is `callID`.

The [processor][kilo-processor] writes one `step-finish` part per settled step. It adds each step's cost to the
assistant's cost but **replaces** the assistant's tokens with that step's tokens. The
[upstream model-usage query][kilo-model-usage] therefore sums step parts, preferring a part's optional routed
`model` over the assistant model. Adding assistant usage, step usage and session counters together would count
the same work more than once. A reader using assistant totals as a fallback must not also count that assistant's
step parts. `step-finish.time` can carry `start`, `end` and active-generation `elapsed` milliseconds; older records
can omit it. `generationID` and `vercelID` are optional, so neither is a universal deduplication key.

[Legacy normalization][kilo-session] subtracts cache read/write tokens from input and reasoning tokens from
output before persistence. The [V2 publisher][kilo-publisher] likewise stores noncached input and visible output.
Persisted `tokens.output` therefore excludes `tokens.reasoning`; subtracting reasoning again loses tokens.
The session-level counters are a mutable aggregate: the projector removes prior step usage before applying a
replacement, and subtracts usage on deletion. Updating these counters deliberately preserves the session's
`time_updated`, so that timestamp alone cannot identify every usage change. Stable legacy usage identity is the
database, session and step-part ID; an event ID identifies one update, not necessarily new spend.

### V2 projections and durable events

[V2 message data][kilo-v2-schema] stores `type` and `id` in columns, with typed JSON content in `data`.
Assistant content contains text, reasoning and tool entries; completion adds `finish`, `cost`, `tokens` and
`time.completed`. The projector persists this materialization during durable publication. Its `seq` records the
message's insertion event, not its latest update; completion does not advance that message's sequence.
The V2 reader accepts only non-null `seq` and orders by it. `session_input` records admitted prompts, including
pending prompts with null `promoted_seq`; promoted prompts share their message ID with a user projection and
must not be counted twice. See the [projector][kilo-projector] and [input lifecycle][kilo-input].

The [event table][kilo-event-sql] stores `id`, `aggregate_id`, `seq`, versioned `type` and JSON `data`.
[Event publication][kilo-events] commits projections and events atomically; replay must respect aggregate
sequence and event versions. Current step settlement uses `session.next.step.ended.2` and
`session.next.step.failed.2`; the [manifest test][kilo-event-test] explicitly excludes `step.ended.1`.
Text/reasoning deltas are live-only and their full-value ended events are durable. Released
[`prompt.promoted.1` compatibility][kilo-promoted] and [stored tool-content conversion][kilo-content] are separate
concerns. A database with only V2 history requires a V2 reader or an explicit unsupported-format result; treating
it as an empty legacy transcript hides stored history.

### Forks and migration overlap

[CLI fork creation][kilo-session] copies legacy messages and parts with new IDs while retaining original message
and step timestamps and token counts. It clears assistant and step costs, and copies terminal task children under
the new fork. The [fork writer][kilo-fork] attaches `{ fork: true }` to event envelopes, but the
[batch writer][kilo-event-batch] persists only event data, not that envelope metadata. Consequently the inspected
fork path provides no durable origin ID for copied usage. Zero cost is not sufficient evidence of inheritance,
and timestamp-based exclusion cannot distinguish every import or backward-clock case. Cross-fork token
attribution must state this limitation rather than claim exact deduplication.

Schema migrations can [clear V2 projections and durable events][kilo-v2-reset] while retaining legacy history;
[compatibility migration][kilo-null-seq] also permits null V2 sequence values for released writers. An event log
is therefore not guaranteed to reconstruct all legacy history, and table existence does not establish that a
migration completed or that two representations are independent work. Read schema and rows without running
upstream initialization or migrations.

[kilo-handlers]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts
[kilo-message-reader]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/session/message-v2.ts
[kilo-prompt]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/session/prompt.ts
[kilo-compaction]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/session/compaction.ts
[kilo-v2-reader]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/session/history.ts
[kilo-database]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/database/database.ts
[kilo-version]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/installation/version.ts
[kilo-sql]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/session/sql.ts
[kilo-projector]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/session/projector.ts
[kilo-v1-schema]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/schema/src/v1/session.ts
[kilo-processor]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/session/processor.ts
[kilo-model-usage]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/kilocode/session/model-usage.ts
[kilo-session]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/session/session.ts
[kilo-publisher]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/session/runner/publish-llm-event.ts
[kilo-v2-schema]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/schema/src/session-message.ts
[kilo-input]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/session/input.ts
[kilo-event-sql]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/event/sql.ts
[kilo-events]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/event.ts
[kilo-event-test]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/test/event-manifest.test.ts
[kilo-promoted]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/kilocode/session/prompt-promoted.ts
[kilo-content]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/kilocode/event-storage.ts
[kilo-fork]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/opencode/src/kilocode/session/fork.ts
[kilo-event-batch]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/kilocode/event-batch.ts
[kilo-v2-reset]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/database/migration/20260622202450_simplify_session_input.ts
[kilo-null-seq]: https://github.com/Kilo-Org/kilocode/blob/bcf6434662812448162c28b12c63233d048f45aa/packages/core/src/database/migration/20260714141136_session-message-legacy-writer-compat.ts

Provider conformance and synthetic SQLite fixtures test sessions and usage, including multiple steps per message,
child lanes, fork copies, malformed records, V2 overlap, incremental pagination/resume, WAL visibility and absent
SQLite. Discovery conformance checks credential redaction and hook conformance checks supported payloads.
The rendered bridge is executed with a controlled process host, and installation is exercised through the harness
ledger. Shared renderer regressions remain covered by the existing OpenCode bridge tests. A real authenticated
Kilo run, native Windows execution and an end-to-end model prompt over ACP have not been tested.
