# @rivus/agent-kit-provider-auggie

Facts about [Auggie / Augment Code CLI](https://docs.augmentcode.com/cli/overview) for agent-kit's
identity, discovery, hooks, installation, sessions, usage, and ACP services.

## Verified upstream

The [npm metadata for `@augmentcode/auggie@1.2.3`](https://registry.npmjs.org/@augmentcode/auggie/1.2.3)
identifies `auggie-v2.mjs` as the `auggie` executable. The
[published archive](https://registry.npmjs.org/@augmentcode/auggie/-/auggie-1.2.3.tgz) was downloaded
without installation; its SHA512 matched the registry:

```text
sha512-cuRdY6QsF+aGGxu5lmYJxDIN4lfeiPEEGxhKoE/JUiWii4UGW76qVrYY3FvMvFoodCHY/8hik4Ut1jLEb06i9Q==
```

The executable reports version `1.2.3`, upstream commit
`87eb934e6a4c7d260e7557828791ac48de5237f6`, and build timestamp `2026-11-25T02:34:57Z`.
The checks below distinguish executable probes from static inspection of that exact archive.
Minified symbol names are evidence locators for this version, not public upstream APIs.

| Surface                             | Official documentation                                                                                                                           | Corroborating symbols in `auggie-v2.mjs`                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Paths and configuration             | [Settings](https://docs.augmentcode.com/cli/settings)                                                                                            | `iw`, `Er`, `D0`, `Hkn`, `gle`, `Mht`                                      |
| Native hook configuration and input | [Hooks](https://docs.augmentcode.com/cli/hooks)                                                                                                  | `xuo`, `uI`, `yuo`, `p2`, `MX`, `lme`, `cme`, `ume`, `dme`                 |
| Native hook execution and output    | [Hooks output](https://docs.augmentcode.com/cli/hooks#hook-output-reference)                                                                     | `wAr`, `GAr`, `WAr`, `FAr`, `hme`, `VJe`, `Pbl`, `$1e`                     |
| Skills                              | [Agent Skills](https://docs.augmentcode.com/cli/skills)                                                                                          | `u5e`, `tpo`, `epo`, `WX`, `gRt`                                           |
| Local sessions                      | [CLI session options](https://docs.augmentcode.com/cli/reference#sessions), [interactive commands](https://docs.augmentcode.com/cli/interactive) | `Bb`, `ts`, `$z`, `qcr`, `XB`, `Xur`                                       |
| Local usage                         | [Session statistics](https://docs.augmentcode.com/cli/reference)                                                                                 | `vss`, `$wn`, `Dq.getSessionStats`, `Dq._recordSubagentUsage`, `yM`, `p_e` |
| ACP                                 | [ACP agent](https://docs.augmentcode.com/cli/acp/agent)                                                                                          | `rXe`, `kqt`, ACP initialization response                                  |

## Directories and discovery

Static configuration code resolves the agent directory in this order:

1. `AUGGIE_CODING_AGENT_DIR`.
2. `AUGMENT_CACHE_DIR`.
3. `~/.augment`.

Both overrides accept `~` and `~/...`. The cache directory separately resolves only
`AUGMENT_CACHE_DIR`, then `~/.augment`. Overriding the agent directory therefore does not necessarily
move cache-owned authentication data. The global settings file is `<agent-directory>/settings.json`;
project configuration uses `.augment/settings.json` and `.augment/settings.local.json`.
The native hook loader receives the resolved agent directory and reads its global settings file.
The shipped npm package exposes only `auggie`; `augment` is not registered as a command or alias.
These distinctions come from `iw`, `Er`, and `xuo` in the pinned archive.

The documented automation credential is `AUGMENT_SESSION_AUTH`; `--augment-session-json` also accepts
session JSON or a file path. See [authentication](https://docs.augmentcode.com/cli/setup-auggie/authentication)
and the [CLI reference](https://docs.augmentcode.com/cli/reference). Discovery observes executable,
and parsed credential fields; it does not authenticate an account.

## Hooks and installation

Auggie accepts command hooks in global, project, local-project, and managed settings. `xuo` concatenates
matching registrations rather than selecting only one settings file. Enabled plugins may contribute
additional registrations. User installation targets `<agent-directory>/settings.json` and
`<agent-directory>/skills/<name>/SKILL.md`.

The following is the documented nested hook format:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": ".*",
        "hooks": [{ "type": "command", "command": "integration-hook", "timeout": 30000 }]
      }
    ]
  }
}
```

Nested registrations measure `timeout` in **milliseconds**; the default is 60000. Upstream also accepts
flat command entries whose timeout is in seconds. The installer uses the nested format. Matchers are
case-insensitive regular expressions; `.*` matches every tool. `mcp:*` is a supported special case.
The command normally runs through the system shell; nonempty `args` switches to direct execution.
These rules are implemented by `uI`, `yuo`, `Auo`, and `wAr` and described in the
[hook configuration reference](https://docs.augmentcode.com/cli/hooks#configuration).

All native hook inputs include `hook_event_name`, `hook_type` with the same event name, `conversation_id`,
`cwd`, and `workspace_roots`. The conversation ID is the native session ID. The pinned payload builder
does not emit `session_id`, `transcript_path`, or a tool-call ID.

| Native event   | Additional input fields                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `PreToolUse`   | `tool_name`, `tool_input`, `is_mcp_tool`                                                                                                  |
| `PostToolUse`  | The pre-tool fields, `tool_result` content blocks, `tool_output`, `tool_error` (string or null), `tool_is_error`, optional `file_changes` |
| `PromptSubmit` | `user_prompt`                                                                                                                             |
| `Stop`         | `agent_stop_cause`: `end_turn`, `interrupted`, `empty_completion`, or `error`                                                             |
| `SessionStart` | No additional fields in the current payload builder                                                                                       |
| `SessionEnd`   | No additional fields in the current payload builder                                                                                       |
| `Notification` | `notification_type`, `notification_message`                                                                                               |

`includeUserContext`, `includeConversationData`, and `includeMCPMetadata` opt into additional input.
They are not necessary for basic event normalization. Tool-result text is joined from text blocks with
newlines. File-change reports apply to `write` and `edit`, not arbitrary shell changes.
Sources: `p2` and its subclasses, `DJe`, `EU`, and the
[hook input reference](https://docs.augmentcode.com/cli/hooks#hook-input).

Output behavior was traced through the consuming extension, rather than inferred from parser field names:

- `PreToolUse` exit `2` blocks execution. Exit `0` JSON can deny with
  `hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason }`.
  `allow` and `ask` do not override permissions. `updatedInput` is merged into tool arguments.
- `PostToolUse` cannot undo execution. A `decision: "block"` reason, `additionalContext`, or exit `2` stderr
  is appended to the tool result as agent feedback.
- `Stop` cannot continue the agent. Its output parser accepts a `blockReason`, but `VJe.fireStop` forwards
  results only through `$1e` and `PX`; those consumers do not use that field to start another turn.
- `SessionStart` stdout or structured `additionalContext` can enter the next agent turn through `Pbl`.
  `PromptSubmit` parses additional context but its current consumer does not inject it.
- Other nonzero exits are reported as hook errors. PreToolUse is an exception: a JSON denial can still block on a nonzero exit because its consumer checks the denial before the failure. `systemMessage` is user-visible output.

Only pre/post-tool hooks are awaited at the tool boundary. The other events dispatch background hooks;
SessionStart context is collected before the first prompt. Hook installation verification proves that a
registration exists, not that an authenticated agent executed it. There are no native subagent lifecycle
or compaction hook events among the seven names accepted by `uI`.

Skills use the [Agent Skills format](https://docs.augmentcode.com/cli/skills), with `name` and `description`
frontmatter. `u5e` first loads `<agent-directory>/skills`, then the workspace's `.augment/skills`, then
compatible home and ancestor `.augment/skills`, `.claude/skills`, and `.agents/skills` locations. Ancestor
search stops at the git root when one is found. The first skill name wins and duplicate real paths are
ignored. This is why user installation uses the resolved agent directory.

## Local sessions

Auggie 1.2.3 persists local conversations. Its primary storage is
`<agent-directory>/sessions-v2/<project-key>/<session-id>.jsonl`, where `Bb` derives the project key by
removing one leading slash or backslash, replacing remaining slashes, backslashes, and colons with hyphens,
and surrounding the result with `--`. For example, `/work/project` becomes `--work-project--`.
`--session-dir` or `settings.sessionDir` selects an explicit storage directory; `--no-session` uses an
in-memory manager. These options are documented in the [CLI reference](https://docs.augmentcode.com/cli/reference).

The pinned writer `ts` uses schema version `3` (`XB = 3`):

- The first line is `{ type: "session", version: 3, id, timestamp, cwd, parentSession? }`.
- Tree entries have `id`, `parentId`, and an ISO `timestamp`. A `message` entry contains `message`;
  the embedded message has its own epoch-millisecond `timestamp`.
- Assistant messages carry `api`, `provider`, `model`, optional `requestId` and `responseModel`, `content`,
  `usage`, and `stopReason`. Native Augment responses use provider `augment` and API `augment-chat-stream`.
- Content includes text, thinking, and `toolCall` blocks. Tool calls use `id`, `name`, and `arguments`.
  `toolResult` messages use `toolCallId`, `toolName`, `content`, optional `details`, and `isError`.
- `session_info` records hold a display `name`; `model_change` records hold `provider` and `modelId`.
- `compaction` records hold `summary`, `firstKeptEntryId`, `tokensBefore`, and optional `details`,
  `fromHook`, and `protectedHeadEntryId`. `branch_summary`, `custom_message`, `custom`, `label`,
  `thinking_level_change`, and `queue_state` records have separate responsibilities.

`getBranch` follows `parentId` from the last persisted tree entry. Entries from abandoned branches remain
in the same file. Compaction also retains history: the context builder `$z` inserts the newest summary,
preserves a protected prefix when specified, and adds the retained tail and later messages. The persisted
transcript is therefore different from the exact current model context.

Both `createBranchedSession` and `forkFrom` write a new session header with `parentSession` pointing to
the source file and copy existing entry IDs unchanged. `createBranchedSession` copies one branch;
`forkFrom` copies all non-header, non-queue entries. Usage accounting must avoid charging copied history
again. Entry IDs are only checked for uniqueness within one file, so a bare entry ID is insufficient for
global deduplication. A native request ID is a stronger identity when available.

The transcript reader preserves all persisted branches in append order, with parent-event references
and `inactiveBranch: true` payload markers outside the active leaf. Pre-compaction events retain shadow
markers. Session names remain global across branches. Both transcript accounting and usage scans include
abandoned requests, since those requests were still billed. Fork decoding reads the direct parent and excludes copied entry IDs. A missing,
unreadable, or unsupported parent returns a typed read failure instead of charging copied history again;
standalone transcript loading does not require the parent. Native request IDs deduplicate scan results,
with session ID plus entry ID as the fallback. A parent file must remain available for incremental fork scans.
Custom session directories can be read with explicit roots/targets. Auto-detection requires a `sessions-v2`
path to distinguish the shared Pi header; provide the agent explicitly for exported files elsewhere.

This provider targets the verified version-3 `sessions-v2` format. Auggie's legacy `sessions` storage and
its `/import-legacy-sessions` converter are separate formats, not evidence for interpreting old files as
version 3. The generic version-3 header is shared with Pi-derived software; it has no agent-brand field.
Storage location and native message provenance matter when identifying an arbitrary file.

## Local usage

`vss` initializes one assistant message per response. `$wn` assigns server token counters to that
message; `_processAgentEvent` persists the completed message once. The stored fields are
`usage.input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`, and `cost`.

`input` excludes cache reads and cache writes. `totalTokens` is the sum of all four token categories.
These are response counters, not a cumulative session snapshot. Native `billingMetadata.cost_usd`,
when numeric, is copied to `usage.cost.total`. The billing metadata also retains transaction and credit
information; credits must not be treated as USD. Failed or aborted responses can contain usage and must
not be discarded solely because their stop reason is an error.

Built-in subagents use an in-memory session manager. The parent persists `custom` entries with
`customType: "subagent-usage"` and `data: { input, output, total }` after completion/failure. The verified
subagent accumulator adds uncached input, output, and cache-write tokens; it omits cache reads.
Consequently `total - input - output` recovers cache writes for these entries. They do not contain a
model, USD cost, request ID, or cache-read count and cannot support those breakdowns.

The subagent aggregate is a lifetime total for the completed invocation. Native `resume` adds to its
in-memory accumulator but does not emit another completion event on that path, so persisted aggregates
can omit resumed subagent work. Local usage is therefore an accounting view of persisted records, not a
complete billing reconciliation. Summarization and session-naming calls also occur outside ordinary
persisted assistant-message events. Sources: `Dq._recordSubagentUsage`, the subagent `onAssistantUsage`
callbacks, `yM`, `p_e`, `rze.resume`, and `Dq.generateSessionName` in the pinned archive.

## ACP and validation limits

The documented launch command is `auggie --acp`. A disposable-directory probe of
`auggie --acp --offline` accepted ACP `initialize` with protocol version `1` and returned agent info
`{ name: "auggie", title: "Auggie Coding Agent", version: "1.2.3" }`. The response advertised session
loading, images, session resume/close/list, and additional directories. It did not advertise authentication
methods. This proves initialization, not authenticated prompt execution.

`--version` and ACP initialization were executed without changing a global install. Hooks, skills,
branching, local persistence, and token semantics were verified against the published executable's code
and official docs. No authenticated model prompt, real user hook execution, Windows/Linux runtime, or
cloud session was exercised. Fixture-based adapter checks validate parsing of those inspected structures;
they do not turn static upstream inspection into a live conversation test.

The website mark comes from the official [favicon.svg](https://www.augmentcode.com/favicon.svg). Its color-scheme stylesheet was replaced with a black fill and a viewBox; the website handles dark-mode inversion.
