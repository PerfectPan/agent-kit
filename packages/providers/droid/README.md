# @rivus/agent-kit-provider-droid

Facts about [Factory Droid](https://docs.factory.com/droid-cli/overview) (`droid`, npm `droid` / `@factory/cli`)
for the agent-kit services, bundled into `@rivus/agent-kit`.

## Upstream evidence (verified on 1.24.0)

The official [`droid` registry metadata](https://registry.npmjs.org/droid/1.24.0),
[`@factory/cli` metadata](https://registry.npmjs.org/@factory/cli/1.24.0), and
[standalone installer](https://app.factory.ai/cli) identify **1.24.0**, verified on 2026-12-01. Both npm names
expose `bin/droid`; their wrappers select an optional platform binary. The standalone macOS/Linux installer
targets `~/.local/bin/droid`. See the [installation reference](https://docs.factory.com/droid-cli/cli-reference#installation).

The [official macOS arm64 artifact](https://registry.npmjs.org/@factory/cli-darwin-arm64/-/cli-darwin-arm64-1.24.0.tgz)
was downloaded without installation and its SHA512 matched the
[registry integrity](https://registry.npmjs.org/@factory/cli-darwin-arm64/1.24.0). Repository-local disposable
home directories were used for these live checks:

- `droid --version`: exit `0`, stdout `1.24.0` followed by a newline.
- `droid --help` and `droid exec --help`: exit `0`; exec lists `acp` as an output format.
- `droid exec --output-format acp`: an `initialize` request with `protocolVersion: 1` returned
  `protocolVersion: 1` and `agentInfo: { name: "@factory/cli", title: "Factory Droid", version: "1.24.0" }`.

The verified archive integrity was
`sha512-6Eii+HADJJi1AWk2f08SquFE5UKpjPvhS9lYep02Hrr4KVKKHx/Uww7I1onvWJNxhpKBs/Yhc3BFl72qIu9m3g==`.
The ACP check stopped after initialization. Authenticated prompts, model calls, installed hook execution, and
Windows/Linux execution were not tested. Static artifact inspection is identified separately below.

## Facts this package owns

- **Home & config:** `~/.factory/settings.json`, `settings.local.json`, and `mcp.json`. User-level local settings
  are explicitly supported by the [settings reference](https://docs.factory.com/droid-cli/settings#local-overrides);
  the [MCP reference](https://docs.factory.com/harness/mcp#configuration-file) owns `mcp.json`.
- **Home override:** the 1.24.0 artifact resolves `FACTORY_HOME_OVERRIDE || os.homedir()` and then appends
  `.factory`. For example, `FACTORY_HOME_OVERRIDE=/work/home` selects `/work/home/.factory`, not `/work/home`.
  The isolated ACP run confirmed files under that appended directory. `FACTORY_HOME` and `DROID_CONFIG_DIR`
  were not established as supported overrides and are not treated as aliases.
- **Discovery:** probes `droid --version`, `settings.json`, `mcp.json`, and the presence of `FACTORY_API_KEY`.
  It does not validate the key or establish browser-login state. `settings.local.json` is excluded so installing
  integration hooks alone does not report Droid installed.
- **ACP:** `droid exec --output-format acp`, as specified for both JetBrains and Zed in the
  [IDE integration reference](https://docs.factory.com/ide-integrations#configure-manually).
  Initialization advertises browser device pairing and `FACTORY_API_KEY` authentication. No permission-bypass flag
  is needed. Session prompt execution and system-prompt metadata support remain unverified.
- **Skills:** install `SKILL.md` directories under `~/.factory/skills/<name>`. Project skills live under
  `<project>/.factory/skills/<name>`. A skill requires `name` and `description` frontmatter; see
  [skill discovery and locations](https://docs.factory.com/harness/skills#where-skills-live).
- **Brand asset:** the official documentation site references [Factory's SVG icon](https://factory.com/icon.svg).

## Hooks and installation

[Factory's hook reference](https://docs.factory.com/harness/hooks) defines JSON stdin and command hooks.
This schematic user-local configuration shows the installed format:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [{ "type": "command", "command": "integration-hook", "timeout": 30 }]
      }
    ]
  }
}
```

Timeouts are seconds. The shared installer targets `~/.factory/settings.local.json`: its event groups concatenate
with other effective hooks. Standalone `hooks.json` is unwrapped and replaces same-event `settings.json` groups;
installing into `settings.json` could therefore create masked registrations. Artifact inspection corroborates
this distinction. Installation verification checks registration, not execution under `hooksDisabled` or managed policy.

Common input is `{ session_id, transcript_path, cwd, permission_mode, hook_event_name, message_id? }`.
The documented event fields are:

| Event              | Additional fields                                                           |
| ------------------ | --------------------------------------------------------------------------- |
| `PreToolUse`       | `tool_name`, `tool_input`                                                   |
| `PostToolUse`      | `tool_name`, `tool_input`, `tool_response`                                  |
| `UserPromptSubmit` | `prompt`, `has_images`, `session_title?`                                    |
| `Notification`     | `message`, `notification_type`                                              |
| `Stop`             | `stop_hook_active`, `tool_execution_count`, `elapsed_time`                  |
| `SubagentStop`     | `task_name`, `task_result?`, `task_error?`, `stop_hook_active`              |
| `PreCompact`       | `trigger`, `custom_instructions`, `message_count`, `estimated_tokens`       |
| `SessionStart`     | `source`, `previous_session_id?`, `calling_session_id?`, `CLAUDE_ENV_FILE?` |
| `SessionEnd`       | `reason`, `session_duration_ms`, `message_count`                            |

Tool names are Droid names, including `Execute`, `Create`, and `Task`. Neither `tool_use_id` nor
`SubagentStop.agent_type` is established. `PreToolUse` permission output uses
`hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason? }`.
`ask` preserves normal permissions; it does not guarantee a prompt. `Stop` continuation uses
`{ decision: "block", reason }`. `SubagentStop`, `Notification`, and `SessionEnd` cannot block.
See the authoritative [per-event output rules](https://docs.factory.com/harness/hooks#control-by-event).

The shared `HookOutput` table cannot express every upstream rule: valid JSON can apply even on a nonzero exit
other than `2`, and `PreCompact` blocks only manual compaction. These distinctions remain raw-output concerns.
The hook source doctor scans configuration files statically; it does not resolve effective precedence or disabled
settings. Neither a doctor result nor installation verification proves Droid executed an installed hook.

## Deliberately absent services

The provider exposes discovery, hooks, installation, and ACP. Sessions and usage are absent:

- **Sessions:** static 1.24.0 code locates `sessions/<projectKey>/<sessionId>.jsonl` beneath `.factory`, with a
  sibling `<sessionId>.settings.json`. Its writer emits a `session_start` envelope containing `id`, `title`,
  `version: 2`, `cwd`, and optional lineage fields such as `parent`, `callingSessionId`, and `callingToolUseId`.
  This identifies storage, but this investigation did not validate a complete persisted-event schema or its
  resumption, compaction, and subagent semantics against a generated conversation. The
  [hosted Sessions API](https://docs.factory.com/api-reference/sessions) is a separate interface and is not a
  substitute for that evidence.
- **Usage:** [`droid exec -o json`](https://docs.factory.com/droid-exec/overview#json) exposes result-level
  `usage.input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`,
  `factory_credits`, and `ttft_ms`. These are command output fields, not a verified local accounting log.
  Static session helpers also mention aggregate token usage, but per-request persistence, cumulative versus
  incremental counters, and child-session deduplication were not established. No usage scanner is declared.

These are adapter validation limits, not claims that Droid lacks session history or token reporting. The
unverified services stay absent rather than interpreting another provider's transcript schema as Droid's.
