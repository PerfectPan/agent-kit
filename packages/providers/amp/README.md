# Amp provider

The provider implements identity, executable/version discovery, native plugin hooks and local hook/skill
installation. It uses the current package names `@ampcode/cli`, `@ampcode/sdk` and `@ampcode/plugin`.

## Upstream evidence

Verified on macOS arm64:

- Installed legacy CLI: `amp --version` reported `0.0.1775477433-g5ea8dd`. Its `--help` exposes execute mode and
  JSON streams, but no native ACP command or plugin API.
- Current official CLI: `@ampcode/cli@0.0.1796126448-gd31b65`, downloaded from the official npm platform package
  with its SHA-512 integrity checked. `--version`, `--help`, `plugins exec --help`, `threads export --help` and
  `threads usage --help` were inspected with isolated settings. This does not update the installed CLI.
- SDK metadata: `@ampcode/sdk@0.1.0-20261201122437-g9cc45f2`. The [TypeScript SDK](https://ampcode.com/docs/sdk/typescript)
  exposes `execute()` and streamed messages; it does not establish ACP support.
- Plugin declarations: `@ampcode/plugin@0.0.0-20261201001447-gab4ad7b`, checked against the
  [Plugin API](https://ampcode.com/docs/plugin-api). The [plugin guide](https://ampcode.com/docs/customize/plugins)
  documents default-export modules, system plugin locations and project precedence.
- [CLI configuration](https://ampcode.com/docs/cli/settings) documents settings files and overrides. The current
  CLI help also verifies the XDG configuration location. The catalog home is the configuration root, not a thread
  storage root. `AMP_SETTINGS_FILE` and `--settings-file` move a settings file, not the plugin directory.
- [Skills](https://ampcode.com/docs/customize/skills) documents `~/.agents/skills` as a supported local source.
  A higher-precedence skill with the same frontmatter name can mask it; `amp.skills.disableGlobalAgentsSkills`
  can disable that source. Installation verification checks files, not whether Amp has enabled or loaded them.
- Website icon: the official [Amp favicon SVG](https://ampcode.com/favicon.svg?v=2).

No private credentials or real transcripts are used as fixtures. Discovery observes only `AMP_API_KEY` presence;
it does not establish token validity or a saved account's login state. Settings, plugins and skills alone never
count as an installed CLI. Both legacy and current version outputs are covered by the discovery conformance suite.

## Hooks and installation

Requires the current CLI's native plugin API; the legacy CLI above does not load this bridge. The installer writes
one owner-specific JavaScript plugin under `$XDG_CONFIG_HOME/amp/plugins`, falling back to `~/.config/amp/plugins`,
and skills under `~/.agents/skills`. It does not edit settings or publish personal/workspace plugin repositories.
Amp gives a project plugin precedence over a system plugin of the same name. Reload plugins or start a new session
after installation. Execute mode may need `--plugin-ready-timeout` so startup events are not skipped.

The bridge forwards registered `session.start`, `agent.start`, `tool.call`, `tool.result` and `agent.end` events.
It adds the event name as `type` and converts `ctx.system.workspaceRoot` to `cwd` when available. The thread id
comes from `event.thread.id`; `agent.end.status` distinguishes completion, failure and cancellation.

Callbacks await delivery with a five-second process-tree cutoff (Windows cleanup itself has the same bound).
Delivery errors fail open. A `tool.call` callback always returns `allow`; command output cannot reject or rewrite
tools. Tool events cover executor-side tools, including subagent tools, but not tools executed on Amp's servers.
There is no verified session-end, permission-blocked or subagent-start/end event in this dialect.

## Explicitly unsupported

- **ACP:** no native ACP server is exposed by the verified CLI help or official SDK documentation. No ACP profile
  is registered. SDK/headless driving needs a separately designed public interface.
- **Sessions:** the [thread guide](https://ampcode.com/docs/threads) exposes remote thread exports, but does not
  establish a discoverable local transcript layout. The [external API](https://ampcode.com/api/external) explicitly
  leaves message fields unstable. No local storage schema was verified without accessing private transcripts.
- **Usage:** thread/account usage and SDK result streams do not establish a persisted local usage journal with
  verified timestamps, token/cache semantics and incremental deduplication. Missing usage remains unavailable.

Automated tests cover sanitized hook samples, discovery/auth boundaries, the generated bridge, bounded delivery,
and install/verify/uninstall preservation. Authenticated inference, remote exports, live token accounting and
native Windows execution are outside the validation performed here.

An offline `amp plugins exec <plugin> tool.call --data <synthetic-json>` check used the current CLI with private
home reads and writes outside the checkout denied. The command exited successfully but did not deliver a payload;
a minimal logging plugin initialized without receiving its callback either. This is not a successful live-hook
smoke check. Bridge forwarding is verified through the Node process integration tests, not an authenticated Amp
turn.
