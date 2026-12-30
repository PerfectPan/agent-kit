# Change Log - @rivus/agent-kit

## 0.33.1

### Patch Changes

- [#423](https://github.com/PerfectPan/agent-kit/pull/423) [`39271a7`](https://github.com/PerfectPan/agent-kit/commit/39271a704b72c542fd18300efe93cd45a5ddcfe0) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Fix Antigravity CLI and Qoder timestamp parsing and session time bounds, unquote Antigravity CLI subagent role titles, merge Antigravity CLI subagent lanes chronologically, preserve complete decoded head lines in compressed DeepSeek Harness previews, record `startedAt` on DeepSeek Harness requests, extract Codex compaction summaries, shadow OpenCode/ZCode SQLite compaction ranges with preserved segments and summaries, extract Kimi request models and session times, align Auggie preview timestamps, mark empty Grok subagent lanes unavailable, avoid taking disconnected tail messages as Codex/Antigravity CLI `firstPrompt`, and bump `SESSION_SUMMARY_VERSION` to 6.

- [#414](https://github.com/PerfectPan/agent-kit/pull/414) [`f210ac4`](https://github.com/PerfectPan/agent-kit/commit/f210ac44a6817c60cd620d6ffa1193296ddfed9b) Thanks [@renovate](https://github.com/apps/renovate)! - Updated runtime dependencies:
  
  - Updated dependency `@agentclientprotocol/sdk` to `2.15.0`.
  - Updated dependency `@decimalturn/toml-patch` to `^3.3.6`.
  - Updated dependency `es-toolkit` to `^1.54.0`.

## 0.33.0

### Minor Changes

- [#416](https://github.com/PerfectPan/agent-kit/pull/416) [`690943a`](https://github.com/PerfectPan/agent-kit/commit/690943ae8932329891734e3c94d44a761f0d88c2) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add `/quota` readers for Codex, Antigravity CLI, Zhipu GLM Coding Plan, and DeepSeek balances, along with an optional `Platform.fetch` HTTP port.

### Patch Changes

- [#418](https://github.com/PerfectPan/agent-kit/pull/418) [`c6b82b4`](https://github.com/PerfectPan/agent-kit/commit/c6b82b4e731bb223ba2cddb9c9933568b6d667f3) Thanks [@github-actions](https://github.com/apps/github-actions)! - Update the LiteLLM price snapshot of `/cost/prices` to `2026-12-28+4a4cab0f7208aea1fc55b2d0c9475962a42af02a+53bff9fc3129`.

## 0.32.0

### Minor Changes

- [#411](https://github.com/PerfectPan/agent-kit/pull/411) [`ed51d17`](https://github.com/PerfectPan/agent-kit/commit/ed51d172483810dbeddd707beb689dc65fba8fd0) Thanks [@nyx-cell](https://github.com/nyx-cell)! - Add incremental transcript reading (`loadTranscriptIncremental` and `applyTranscriptUpdate`) on `@rivus/agent-kit/transcript` with opaque `TranscriptCursor` support for Claude Code, Codex, and DeepSeek Harness, and automatic full-read `'reset'` fallback for all other adapters and invalidation cases.

### Patch Changes

- [#405](https://github.com/PerfectPan/agent-kit/pull/405) [`fe243a1`](https://github.com/PerfectPan/agent-kit/commit/fe243a17bc9fb2e2b06f829ff2c315e4505fecb6) Thanks [@renovate](https://github.com/apps/renovate)! - Updated dependency `@agentclientprotocol/sdk` to `2.12.1`.
  Updated dependency `@decimalturn/toml-patch` to `^3.3.5`.

- [#402](https://github.com/PerfectPan/agent-kit/pull/402) [`1075611`](https://github.com/PerfectPan/agent-kit/commit/107561158072e0c99b04a7eae2971721d7dcb3b4) Thanks [@github-actions](https://github.com/apps/github-actions)! - Update the LiteLLM price snapshot of `/cost/prices` to `2026-12-21+18414b517f4a120286cfdb5699a80882031db6ab+81d7beae5986`.

## 0.31.0

### Minor Changes

- [#407](https://github.com/PerfectPan/agent-kit/pull/407) [`fee4ac3`](https://github.com/PerfectPan/agent-kit/commit/fee4ac323315646e374ae67ab839351a668fe061) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Support OpenCode v2 SQLite tables (`session_v2`, `session_message`, `session_part`) in OpenCode usage decoding and session/transcript reading, while keeping fallback compatibility with v1 (`session`, `message`, `part`) and legacy JSON message files.
  
  - Usage decoding prefers `session_message` when present, reads row-level `type` (`assistant` and terminal `compaction` rows with tokens) and nested `model.id` / `model.providerID`, resumes cleanly from completed v1 timestamp cursors without replaying migrated rows, and emits `SourceChanged` if a table upgrade occurs mid-initial-pass.
  - Session discovery, loading and bounded summarization read `session_v2`, `session_message` and `session_part`, handling inline v2 user text, v1-migrated assistant `data.content` blocks, v2 tool `state.content` / `state.error.message` payloads, and `compaction` rows.

### Patch Changes

- [#380](https://github.com/PerfectPan/agent-kit/pull/380) [`f7c18a9`](https://github.com/PerfectPan/agent-kit/commit/f7c18a96b0b9df0ab8171fa7a2eb54fdaec00643) Thanks [@github-actions](https://github.com/apps/github-actions)! - Update the LiteLLM price snapshot of `/cost/prices` to `2026-11-28+89813239c4dadc032818ea0567bb13795ad5ee5c+f225ef1714d6`.

## 0.30.0

### Minor Changes

- [#394](https://github.com/PerfectPan/agent-kit/pull/394) [`e50524a`](https://github.com/PerfectPan/agent-kit/commit/e50524a1cfe8ee5ace707d844102b0f88ce64353) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add local session and token usage readers for Kilo CLI.

- [#387](https://github.com/PerfectPan/agent-kit/pull/387) [`e9e2c95`](https://github.com/PerfectPan/agent-kit/commit/e9e2c953bac62377c706e6c08ad7c9451bb8bf9d) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add Factory Droid discovery, hooks, reversible hook and skill installation, and ACP launch support; leave unverified session and usage readers unavailable.

- [#393](https://github.com/PerfectPan/agent-kit/pull/393) [`9e8f1d4`](https://github.com/PerfectPan/agent-kit/commit/9e8f1d4783860df6f8e1ecc21f4ba37859ff4b06) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add local session and token usage readers for Cline CLI.

- [#392](https://github.com/PerfectPan/agent-kit/pull/392) [`2a8f109`](https://github.com/PerfectPan/agent-kit/commit/2a8f10991cc6f17e11fc0a24c63b1c6f6daee342) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add built-in Goose support for discovery, native hooks and skills installation, SQLite sessions and usage, and ACP.

- [#389](https://github.com/PerfectPan/agent-kit/pull/389) [`3fb2282`](https://github.com/PerfectPan/agent-kit/commit/3fb22822b042ce861fb893acf31a9eb963a2c006) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add Cline CLI discovery, native file hooks, hook and skill installation, and ACP support. Document the verified CLI baseline and limitations of local session and usage support.

- [#397](https://github.com/PerfectPan/agent-kit/pull/397) [`05a2bfc`](https://github.com/PerfectPan/agent-kit/commit/05a2bfc6a8766ebd00ffe1e92a2f0972bf49f0d3) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add output tokens per second (Beta): `UsageRecord.durationMs` for the agents that log a request's own model time (opencode, ZCode, Kilo CLI, Copilot CLI, dsh), `tokensPerSecond` and `pairedTokensPerSecond` in `/transcript/usage`, `SessionSummary.tokensPerSecond` with each request's `durationMs` in `requestUsage` (summary version 5), and `UsageTotals.tokensPerSecond` in `/cost` summaries, over request-level pairs only and never from a turn's or session's wall clock. Qwen Code's session summaries rate its requests too, since its log records each response's duration, while its usage records, read from the billing table, carry none.

- [#391](https://github.com/PerfectPan/agent-kit/pull/391) [`19c1e4c`](https://github.com/PerfectPan/agent-kit/commit/19c1e4cc8b8c037daee05e2f3d73fa52475d82f2) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add Auggie CLI identity, discovery, native hooks, skills installation, local sessions and usage, and ACP support.

- [#388](https://github.com/PerfectPan/agent-kit/pull/388) [`3470aa7`](https://github.com/PerfectPan/agent-kit/commit/3470aa71bf1eb3ef7692fa0fb9d9b339ccb7630a) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add Kilo CLI discovery, native plugin hooks, shared skills installation and ACP support.

- [#386](https://github.com/PerfectPan/agent-kit/pull/386) [`1a39d9d`](https://github.com/PerfectPan/agent-kit/commit/1a39d9daf1e5788ec85ca723bac89fd66d96bf94) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add the Qwen Code provider with verified discovery, ACP, hooks, installation, ChatRecord sessions and token-ledger usage.

### Patch Changes

- [#383](https://github.com/PerfectPan/agent-kit/pull/383) [`d332bc3`](https://github.com/PerfectPan/agent-kit/commit/d332bc3a3380858ca5018ad6c4320a7c6ab1fb89) Thanks [@PerfectPan](https://github.com/PerfectPan)! - List a Kimi Code `[[hooks]]` entry the legacy scan finds as a hook: `findLegacy` reported an older version's untracked Kimi Code hook without its `event` and `command`, because such an entry sits at `/hooks` with its event in the element itself, and its locator's `member` joins the event and the command. The entry is now listed with the event it names and its bare command, under the locator the ledger holds, which identifies it by both; the hooks of the other agents and non-hook entries such as plugins and extensions are listed as before.

- [#390](https://github.com/PerfectPan/agent-kit/pull/390) [`f4b6387`](https://github.com/PerfectPan/agent-kit/commit/f4b6387314e3861755d5eaf20c26f6065bebefb6) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Align the Cursor and Grok providers with the Cursor → Grok Build rebrand: Grok is displayed as "Grok Build"; the Cursor discovery recipe and ACP profile name `cursor-agent` as the legacy Cursor CLI that `cursor-agent update --channel grok` switches to the Grok Build CLI, whose `status` output is unchecked; both ACP profiles carry Grok Build 2.0's `grok acp` as unverified; the Grok dialect records that Grok 1.0.92 runs only matcher-group entries of Cursor's `hooks.json`; docs cite docs.grok.com.

- [#385](https://github.com/PerfectPan/agent-kit/pull/385) [`4848357`](https://github.com/PerfectPan/agent-kit/commit/48483571169befb17e47180996d1e310c12876f2) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add Amp discovery, native plugin hooks and reversible hook and skill installation; keep unverified sessions, usage and ACP explicitly unsupported.

- [#381](https://github.com/PerfectPan/agent-kit/pull/381) [`f46c847`](https://github.com/PerfectPan/agent-kit/commit/f46c847a3e4e527d2d15a04e50e33c78394397a2) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Fix first-time Kimi hook installation by creating missing TOML array tables without rewriting existing configuration.

## 0.29.1

### Patch Changes

- [#378](https://github.com/PerfectPan/agent-kit/pull/378) [`01c8a15`](https://github.com/PerfectPan/agent-kit/commit/01c8a15fcb8626167da53ab9f6d1ab6e0164f41c) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Match reasoning-effort model suffixes in createPricing and inherit the prior conversation model on model-less Antigravity CLI CHECKPOINT usage.

## 0.29.0

### Minor Changes

- [#369](https://github.com/PerfectPan/agent-kit/pull/369) [`7df5ff5`](https://github.com/PerfectPan/agent-kit/commit/7df5ff516b49dea16f08e4f8eea737c55106314b) Thanks [@PerfectPan](https://github.com/PerfectPan)! - `listSessions` reports a session root that cannot be stat'ed, or can be neither listed nor entered, as one `ReadFailed` item whose `path` is the root itself, for every built-in adapter. Before, Kimi Code, Antigravity CLI and Copilot CLI reported nothing for a root they could not list, and OpenCode, ZCode and DimCode named the database file below the root.
  
  - Built-in adapters: a root that cannot be stat'ed, or can be neither listed nor entered, yields one `ReadFailed` item naming the root; a root that is not there still yields `RootMissing`. The adapters that list directories also report a root they can enter but not list as the root's `ReadFailed`, and a root they can list but not enter through one `ReadFailed` item for each entry they cannot enter. OpenCode, ZCode and DimCode, which read a database at a known path below the root, list the sessions of a root they can enter but not list as usual, report a root they can list but not enter as the root's own `ReadFailed`, and name the database rather than the root when only a directory on the way to it cannot be entered, such as ZCode's `cli/db`.
  - Runtime changes: a root that cannot be listed used to make Kimi Code, Antigravity CLI and Copilot CLI list nothing, and now yields the root's `ReadFailed`. A session file below the root that cannot be read used to reject the whole `discover` of Antigravity CLI, Copilot CLI or Kimi Code, and a work directory of Kimi Code that could not be listed was skipped silently; both now yield that path's `ReadFailed` while listing goes on, as the adapters built on `discoverSessions` already did. A `stat` of the root that raises used to reject every adapter that walks its root, DSH included, and now yields the root's `ReadFailed`. An abort still rejects with `signal.reason`.
  - `sessionAdapterConformance` from `/testing` runs four more checks on every adapter: `reports a missing root as RootMissing`, `reports an unreadable root as one ReadFailed for the root`, `lists a root it can enter but not list` and `rejects with signal.reason when aborted on an unreadable root`, so an adapter that passed the suite while failing silently on an unreadable root fails it now. An adapter that reads known paths below the root without listing it, as one with a database file does, must set `listsRoot: false` in its `SessionAdapterFixtures`: the suite then expects it to list every session of a root it can enter but not list, and a failure of the check without the option names it.

- [#374](https://github.com/PerfectPan/agent-kit/pull/374) [`656fa06`](https://github.com/PerfectPan/agent-kit/commit/656fa068b5ac8690dbd8ae8fa888a73ef20dee7e) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Run npm-installed agent CLIs on Windows from harness steps. Resolve standard npm Node .cmd and .bat shims to their scripts and execute them with the host Node runtime, preserving arguments without a shell. Reject unsupported batch wrappers; POSIX execution is unchanged.

- [#363](https://github.com/PerfectPan/agent-kit/pull/363) [`7c0f9c9`](https://github.com/PerfectPan/agent-kit/commit/7c0f9c9a7e37fa2eef17fd89b97cf4e3638e4d37) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Resolve planned paths with forward separators on Windows, where realpath answers with backslashes: two spellings of one directory were judged overlapping locators. A ledger that 0.28.0 and earlier wrote on Windows mixed the two spellings of one path; it is migrated as it is read, wherever it is stored, so its records still match what the kit resolves. A ledger that holds a path from a drive root is written as schema version 3, and a POSIX ledger stays version 2, whatever repository holds the ledger: the version is set on the snapshot handed to `LedgerRepository.save`, so a custom repository stores the snapshot as given and its `load` has to return a schema-3 ledger. An application on 0.28.0 or earlier that shares a user-level ledger on Windows gets `LedgerVersionUnsupported` until it upgrades, instead of acting on paths it never resolved. Records that fall together once migrated are settled as one spelling would have settled them: directory claims merge, the latest kept record stays; two entries for one locator are refused, and `doctor` reports both records' keys and what to do.

### Patch Changes

- [#376](https://github.com/PerfectPan/agent-kit/pull/376) [`2998798`](https://github.com/PerfectPan/agent-kit/commit/2998798419e2b2419ab4899caa54db3eb291a75a) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Keep a locator's `memberKeys` when the ledger is read back: the ledger read dropped them, so a Kimi Code `[[hooks]]` entry the kit had installed was reported `deleted-externally` by `verify` and left in place by `uninstall`. A ledger that 0.26.0 to 0.28.0 wrote gets the keys of those entries restored as it is read, from the hook files the install adapters declare, so they verify and uninstall as well; `inventory` reports them as stored. With `legacyMarkers`, the legacy scan of a Kimi Code configuration finds a hook by its event and command as the ledger holds it, so the kit's own hooks are not taken for a legacy install on a reinstall, and an older version's untracked hooks are removed one per event.

- [#363](https://github.com/PerfectPan/agent-kit/pull/363) [`7c0f9c9`](https://github.com/PerfectPan/agent-kit/commit/7c0f9c9a7e37fa2eef17fd89b97cf4e3638e4d37) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Let doctor find hooks under a Windows home, whose path starts from a drive, and check the program of a hook command spelled from a drive root.

- [#375](https://github.com/PerfectPan/agent-kit/pull/375) [`8d43272`](https://github.com/PerfectPan/agent-kit/commit/8d4327274b519549849b848de87cec56c7acff6d) Thanks [@PerfectPan](https://github.com/PerfectPan)! - The opencode and Pi bridges cut off a finish hook's whole process tree when its 5 s run out, on every platform. On Windows the cut-off used to end only the shell the bridge started: a child the hook had started, which kept the shell's stdin open, held the bridge until that child exited, so a finish event waited past its 5 s. A finish command now runs without blocking the bridge, and the timeout ends the shell and every process it started (`taskkill /T` on Windows, the command's own process group elsewhere) before the finish event is let go. A send that fails or is cut off still does not throw into the agent, and the other events still go without waiting for their own command. opencode does not await a plugin's event hooks, so its bridge itself keeps the events after a finish back until the finish's command has exited or been cut off; a tool hook, which opencode awaits on the tool's own path, only queues its send, so a running finish command does not hold a tool call up.

- [#364](https://github.com/PerfectPan/agent-kit/pull/364) [`bca4bc2`](https://github.com/PerfectPan/agent-kit/commit/bca4bc2e59cf0080c4fa1293ae158b42c2f93e73) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Document how the platform ports and the ACP connection behave on Windows: the environment a child or an agent gets, what a signal does, file modes and renaming over a read-only file, and how the ACP client resolves `..`.

- [#377](https://github.com/PerfectPan/agent-kit/pull/377) [`46c28dd`](https://github.com/PerfectPan/agent-kit/commit/46c28ddd7eebb6d81355a43a04bd7ac62cf57ca7) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Relax the optional `effect` peer dependency from an exact version to `^4.0.0` so compatible Effect 4.x hosts can upgrade `effect` or the kit independently while still resolving one shared Effect copy per process.

- [#372](https://github.com/PerfectPan/agent-kit/pull/372) [`ed8e6af`](https://github.com/PerfectPan/agent-kit/commit/ed8e6af9f78264586afe6b405a75bcd36d3b64dd) Thanks [@renovate](https://github.com/apps/renovate)! - Updated dependency `@agentclientprotocol/sdk` to `2.9.1`.

## 0.28.0

### Minor Changes

- [#358](https://github.com/PerfectPan/agent-kit/pull/358) [`4dd9716`](https://github.com/PerfectPan/agent-kit/commit/4dd97160357cfff094db27fe025f63f188dc80af) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add GitHub Copilot CLI provider (copilot) with identity, discovery, hooks, install, sessions (9/10 capabilities), usage, and ACP support.

- [#354](https://github.com/PerfectPan/agent-kit/pull/354) [`d0bfcfd`](https://github.com/PerfectPan/agent-kit/commit/d0bfcfd56a5c4cda0abce55a0011e18d2110efb7) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Read four more transcript capabilities from Pi and Qoder CLI sessions. Pi (`piSessionAdapter`) replays system messages into `prompt_snapshot` events (`systemPrompt`, `toolSchemas`): the prompt as Pi renders its content and named sections, the tool declarations a message adds or removes, and a compaction's checkpoint restarting the replay. Qoder (`qoderSessionAdapter`) reads a compaction boundary's `compactMetadata` (`compactionTokens`: the trigger, the pre and post token counts, and a preserved segment that stays in the context) and turns `hook_*` attachments into `hook` events (`hooks`), skipping the other attachments by type.

- [#357](https://github.com/PerfectPan/agent-kit/pull/357) [`f8393f9`](https://github.com/PerfectPan/agent-kit/commit/f8393f923559e25d9800ebb0f1aea428a5f5fd64) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add compaction, compactionTokens, and subagent lanes to DimCode sessions, and align persisted assistant thinking and tool parts with DimCode 0.5.27.

- [#356](https://github.com/PerfectPan/agent-kit/pull/356) [`87fa571`](https://github.com/PerfectPan/agent-kit/commit/87fa571c4671e6ac615bd0e9b82cab4fb6345825) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add `subagents` to Antigravity CLI sessions: an `invoke_subagent` result names the conversation it created, whose own transcript under `brain/` loads as a lane after the root lane (`parentId`, `spawnEventId`, `title` from the call's `Role`; missing transcripts are `unavailable` lanes), `discover` lists no spawned conversation as a session, and `summarize` folds the lanes in the load order.

### Patch Changes

- [#349](https://github.com/PerfectPan/agent-kit/pull/349) [`dcf60fb`](https://github.com/PerfectPan/agent-kit/commit/dcf60fb42f85ab13a32a81d267d09e92b1286d79) Thanks [@renovate](https://github.com/apps/renovate)! - Updated dependency `@agentclientprotocol/sdk` to `2.7.0`.

- [#346](https://github.com/PerfectPan/agent-kit/pull/346) [`783f20b`](https://github.com/PerfectPan/agent-kit/commit/783f20b6b256276e400e83952a0b201df036e465) Thanks [@renovate](https://github.com/apps/renovate)! - Updated dependency `@decimalturn/toml-patch` to `^3.3.3`.

- [#353](https://github.com/PerfectPan/agent-kit/pull/353) [`764b18b`](https://github.com/PerfectPan/agent-kit/commit/764b18b68a09d5b9335ff63870a99834110916cb) Thanks [@github-actions](https://github.com/apps/github-actions)! - Update the LiteLLM price snapshot of `/cost/prices` to `2026-11-23+e6573ba350d4893d0578279c0780e0e2ea25f3ed+527a45edc086`.

## 0.27.0

### Minor Changes

- [#344](https://github.com/PerfectPan/agent-kit/pull/344) [`40eb7d2`](https://github.com/PerfectPan/agent-kit/commit/40eb7d2744691ab6d32986d769553df5dcc96474) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Codex sessions expose tool schemas (additional_tools snapshots), hook events and the compaction's pre-compaction token count; ZCode sessions expose each conversation's recorded system prompt.

- [#309](https://github.com/PerfectPan/agent-kit/pull/309) [`e71c191`](https://github.com/PerfectPan/agent-kit/commit/e71c191988d145b1794cd09d7aab28b3bf3e0ccc) Thanks [@renovate](https://github.com/apps/renovate)! - Update the optional `effect` peer dependency from `4.1.1` to `4.1.4`. Hosts pinning `effect@4.1.1` will fail to install under npm until upgraded to `4.1.4`.

- [#342](https://github.com/PerfectPan/agent-kit/pull/342) [`b58c875`](https://github.com/PerfectPan/agent-kit/commit/b58c87556b2867cec0738931df2c1135523b6b85) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Read recorded SQLite session durations, deduplicated compactions and token counts, and nested subagent lanes for OpenCode and ZCode, with matching session summaries.
  
  Keep ZCode manual forks standalone, count only completed compactions, and recognize reactive overflow recovery as
  automatic compaction. Lane merging preserves stored event order and tool pairing even when clocks move backwards.
  Rootless parent cycles retain a discoverable entry, and summary prompt collection respects its bounds while reading.
  
  `SESSION_SUMMARY_VERSION` is now 4, so consumers must recompute cached summaries. Conformance fixtures may declare
  `compactionShadowing: false` for sources whose compaction boundaries do not identify replaced events; any emitted
  shadow links are still checked.

- [#352](https://github.com/PerfectPan/agent-kit/pull/352) [`18b205e`](https://github.com/PerfectPan/agent-kit/commit/18b205e1ce18c08526747f89c4e1dc00a0bc660d) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Price a session the way its transcript is priced. A Codex `request` event carries the `pricingMultiplier` of the service tier in force (2 for priority processing), as the usage record of the same request does. `summarizeSession` takes `requestUsage: true` and then returns `requestUsage`, each request's billed fields (`SessionRequestUsage`: `model`, `usage`, `granularity`, `modelCalls`, `usageByModel`, `pricingMultiplier`) in transcript order, equal to the loaded transcript's request events; `sessionAdapterConformance` checks it for every adapter, so an adapter's own `summarize` returns these fields with its summary; `summarizeSession` leaves them out for one that does not. `priceRecord` and `costOf` take a `PriceableRecord`, the fields of a `UsageRecord` they read, so a host prices such an entry without making up a source or a timestamp.

- [#350](https://github.com/PerfectPan/agent-kit/pull/350) [`6d16c92`](https://github.com/PerfectPan/agent-kit/commit/6d16c92220471e2e371852143066026ccc7891c2) Thanks [@PerfectPan](https://github.com/PerfectPan)! - On Windows, session paths use `/`: `loadTranscript` and `summarizeSession` read a target path typed with `\` as the same session, so its Claude Code subagents, Codex rollout name and Grok session directory are found, and `listSessions` lists session refs with `/` only. `SessionPlatform` takes an optional `os`, which a Node platform already has. The home `sessionAdapterHome` returns and the paths of usage records keep their spelling, so usage ids do not change.

### Patch Changes

- [#336](https://github.com/PerfectPan/agent-kit/pull/336) [`9c39546`](https://github.com/PerfectPan/agent-kit/commit/9c395466a8d69a3cd7dfc02530c9b8a9ec2ba317) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Deduplicate shared provider, session, usage, install, and lock helpers across internal packages and enable the `duplicates` check in the workspace gate.

- [#343](https://github.com/PerfectPan/agent-kit/pull/343) [`bdf31fb`](https://github.com/PerfectPan/agent-kit/commit/bdf31fb8651a59338fe9199e533989a723d01410) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add DimCode `durations` (from `usage_run_stats.durationMs`, deduplicated per `runId`) and assistant `reasoning` part decoding to `dimSessionAdapter`.

- [#341](https://github.com/PerfectPan/agent-kit/pull/341) [`abdf805`](https://github.com/PerfectPan/agent-kit/commit/abdf805a564325b34dd1177396508bfa45132430) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add DeepSeek Harness `hook/invoked` and `hook/result` transcript event decoding (`hooks` capability) and shared `scan-directory` skill installation (`dshInstallAdapter`, skills only).

- [#338](https://github.com/PerfectPan/agent-kit/pull/338) [`f8263d7`](https://github.com/PerfectPan/agent-kit/commit/f8263d7a0e4a5692b291d0beb3207f7e2b661490) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Read per-request `durationMs` from DeepSeek Harness `step/start` and `assistant/message.stream` timestamps and declare the `durations` capability when timed requests are present ([#321](https://github.com/PerfectPan/agent-kit/issues/321)).

- [#339](https://github.com/PerfectPan/agent-kit/pull/339) [`c9fd253`](https://github.com/PerfectPan/agent-kit/commit/c9fd2539e531fcf919684106a397809de3102c18) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Attach local DeepSeek Harness `subagent/catalog` child sessions as transcript lanes (`subagents` capability), strip inherited turns from forked children using the `session/end-seed` boundary, ignore inherited catalog entries on standalone forks, mark missing or unreadable child logs as `unavailable` lanes (`Lane.unavailable`), and hide `origin: "subagent"` child sessions from top-level discovery ([#322](https://github.com/PerfectPan/agent-kit/issues/322)).

- [#332](https://github.com/PerfectPan/agent-kit/pull/332) [`c523e7e`](https://github.com/PerfectPan/agent-kit/commit/c523e7e8a9487517e50bc6e415ab343039e344cc) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Fix ZCode SQLite session reader on databases without a `time_deleted` column ([#331](https://github.com/PerfectPan/agent-kit/issues/331)) and return DimCode's session directory from `dimSessionAdapter.roots()` with `lastActiveAt` tracking the latest write across `sessions`, `messages`, and `usage_ledger` ([#330](https://github.com/PerfectPan/agent-kit/issues/330)).

- [#345](https://github.com/PerfectPan/agent-kit/pull/345) [`c142a0d`](https://github.com/PerfectPan/agent-kit/commit/c142a0dd1ff55a90590d8e520775772af8e86e24) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Expand Kimi Code CLI sessions to all 10 transcript capabilities: add `reasoning` (`think` content parts), `compaction` and `compactionTokens` (`context.apply_compaction`), `hooks` (`hook_result` messages), and `subagents` (`subagent.spawned` + `agents/<id>/wire.jsonl` lanes).

- [#310](https://github.com/PerfectPan/agent-kit/pull/310) [`ed83385`](https://github.com/PerfectPan/agent-kit/commit/ed833852ab28f27195a4150db6046a08af5ad8d4) Thanks [@renovate](https://github.com/apps/renovate)! - Updated dependency `es-toolkit` to `^1.53.2`.

- [#334](https://github.com/PerfectPan/agent-kit/pull/334) [`ef462de`](https://github.com/PerfectPan/agent-kit/commit/ef462deff98c11803e088f3b77c587b7b0926e0b) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Reject with `signal.reason` when `summarize` on the shared SQLite session adapter (OpenCode, ZCode) is aborted ([#294](https://github.com/PerfectPan/agent-kit/issues/294)).

- [#276](https://github.com/PerfectPan/agent-kit/pull/276) [`a9740e8`](https://github.com/PerfectPan/agent-kit/commit/a9740e88f1f1c3fbc828125131195cd6cfa92b24) Thanks [@renovate](https://github.com/apps/renovate)! - Rebuild published bundles with `vite-plus` `1.5.0` (rolldown module comment format update).

## 0.26.0

### Minor Changes

- [#314](https://github.com/PerfectPan/agent-kit/pull/314) [`39bae7e`](https://github.com/PerfectPan/agent-kit/commit/39bae7e8c1b45634cbf9354f7f89f53e2ccaf51d) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add Antigravity CLI (`agy`) as a built-in provider across all seven services: identity (`ANTIGRAVITY_GEMINI_DIR` / `~/.gemini`), discovery, lifecycle hooks (`hooks.json` camelCase protojson payloads), native-plugin and skills installation (`~/.gemini/config/plugins/<owner>/`, `~/.gemini/config/skills/<name>/`), JSONL transcript sessions (`antigravity-cli/brain/<id>/.system_generated/logs/transcript[_full].jsonl`), per-step token usage decoding, and the `agy acp` launch profile.

- [#329](https://github.com/PerfectPan/agent-kit/pull/329) [`b2f4353`](https://github.com/PerfectPan/agent-kit/commit/b2f435316582da5b67b62906fa80021c238b45ea) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add Cursor CLI ACP profile (`cursor-agent acp`) in `@rivus/agent-kit/acp` and `@rivus/agent-kit/providers`.

- [#302](https://github.com/PerfectPan/agent-kit/pull/302) [`ed20048`](https://github.com/PerfectPan/agent-kit/commit/ed20048c34e34390713126f9bbda7794be41d297) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add DimCode: identity, discovery, hooks in `hooks.json`, installation, an ACP launch profile for `dim acp`, and session plus token-usage reading from the v2 SQLite store (an insert-only usage ledger decoded through a shared append-log decoder).

- [#304](https://github.com/PerfectPan/agent-kit/pull/304) [`4d5e8ae`](https://github.com/PerfectPan/agent-kit/commit/4d5e8ae8bde897bb50a0c1e1337bac383e091cb7) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add Kimi Code: identity, discovery, hooks as `[[hooks]]` entries of `config.toml`, installation, an ACP launch profile for `kimi acp`, and session plus token-usage reading from `wire.jsonl` stores.

- [#300](https://github.com/PerfectPan/agent-kit/pull/300) [`0f7dbdf`](https://github.com/PerfectPan/agent-kit/commit/0f7dbdf6cb5a91069e81fe218063c388dc787830) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Launch Pi over ACP through the community pi-acp adapter: `connectAgent("pi")` and `probeAgent("pi")` drive `pi --mode rpc` with the system prompt opening the first prompt (the adapter reads no `_meta`).
  
  ACP profiles gain `sessions: "multi" | "single"` (default `"multi"`); pi's profile declares `"single"` because the adapter keeps one live session per connection, so `newSession` and `loadSession` refuse with `TurnActive` while another session of the connection runs a turn — its adapter would close that session without settling it. A turn start refuses with the same error while a session open is in flight, for the same reason. The open's claim holds until the remote operation is known to have stopped: an open that times out or is interrupted with no answer ends the connection (`ConnectionClosed` gains the `open-unsettled` reason) instead of risking a turn the adapter would strand. Pi's launch environment forwards every provider credential pi 0.87.1 reads from the environment, including the Bedrock AWS chain and `COPILOT_GITHUB_TOKEN`.

- [#301](https://github.com/PerfectPan/agent-kit/pull/301) [`067c86c`](https://github.com/PerfectPan/agent-kit/commit/067c86ca38b9ce45f192ea0c6697a0e4f6725b87) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add Qoder CLI: identity, discovery (the qodercli binary and its settings), Claude-Code-shaped hooks in `~/.qoder/settings.json`, installation, and an ACP launch profile for `qodercli --acp`.

- [#327](https://github.com/PerfectPan/agent-kit/pull/327) [`d231cce`](https://github.com/PerfectPan/agent-kit/commit/d231ccede9fe8caf5150c65207ea3b3b9b31e2f3) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add Qoder CLI (`qoder`) session reading (`~/.qoder/projects/<encoded-cwd>/<sessionId>.jsonl`) and token usage decoding (main sessions and `<sessionId>/subagents/agent-<agentId>.jsonl`).

- [#328](https://github.com/PerfectPan/agent-kit/pull/328) [`e89d602`](https://github.com/PerfectPan/agent-kit/commit/e89d602127b249702f7566d63d2fe60ae5ec7b90) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Add ZCode ACP profile via `zcode-acp-server` (`@rivus/agent-kit/acp`, `@rivus/agent-kit/providers`).

### Patch Changes

- [#320](https://github.com/PerfectPan/agent-kit/pull/320) [`f822432`](https://github.com/PerfectPan/agent-kit/commit/f8224320550941e654a0e7c1cf29feb4395cbb7d) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Mark test-only exports `@internal` for the Knip production analysis and scope the production run per workspace.

- [#326](https://github.com/PerfectPan/agent-kit/pull/326) [`fae3561`](https://github.com/PerfectPan/agent-kit/commit/fae3561b116bfb6651e98de9894bbe602be389eb) Thanks [@PerfectPan](https://github.com/PerfectPan)! - `redactText` also hides a home directory that a cut left partial at the end of a text. Session titles and first prompts are cut to 80 and 500 characters before anything redacts them, so a cut inside `/u/alice` used to leave `/u/ali`. Every spelling is checked: native, JSON-escaped, URL-encoded, the project slug, `~user`, and the Windows and MSYS forms. This covers user names with `-`, `.` or spaces. An end that holds the parent directory and at least one character of the user name, or two for a one-segment home and `~user`, reads `~`.

- [#324](https://github.com/PerfectPan/agent-kit/pull/324) [`3031a2d`](https://github.com/PerfectPan/agent-kit/commit/3031a2d797aef05b7238853e8c0837326684d8ac) Thanks [@PerfectPan](https://github.com/PerfectPan)! - `redactText` keeps the separator before a home directory that continues a longer path: `/private/tmp/x/a` with home `/tmp/x` now reads `/private/~/a` instead of `/private~/a`. The home stays hidden.

- [#325](https://github.com/PerfectPan/agent-kit/pull/325) [`104ac29`](https://github.com/PerfectPan/agent-kit/commit/104ac298a6c5da9b465901697ee65325b497e38d) Thanks [@PerfectPan](https://github.com/PerfectPan)! - `redactText` hides more credentials:
  
  - Stripe (`sk_live_`, `rk_test_`), GitLab (`glpat-`), Hugging Face (`hf_`), and Google (`AIza`) keys, JWTs, and Slack webhook URLs.
  - The value of credential assignments (`PASSWORD=`, `client_secret:`, `GITHUB_TOKEN=`, `SECRET_KEY=`, `X-Api-Key:`, `aws_secret_access_key =`, `password: str = "…"`), raw, quoted, or JSON-escaped.
  - The value after `Authorization: Bearer|Basic|Token`, and a standalone `Bearer` value of 16 or more characters that holds a digit.
  - The password of URL userinfo.
  
  After a credential name, types, flags, placeholders (`$…`, `<…>`, `env:…`), numbers, dictionary labels, values without a digit in code (`token = getToken()`), and calls or literals (`gen2()`, `corev1.Secret{}`) stay as they are.

- [#298](https://github.com/PerfectPan/agent-kit/pull/298) [`478f338`](https://github.com/PerfectPan/agent-kit/commit/478f33800ea911d439edef3eb365115dd4439f9c) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Read event-list hook files (a root-level hooks array whose elements carry their event, such as Kimi's config.toml) with multi-key element identities, and teach doctor and the legacy scan both.

- [#299](https://github.com/PerfectPan/agent-kit/pull/299) [`0f5c8dc`](https://github.com/PerfectPan/agent-kit/commit/0f5c8dc7957cddff86aa14c7e3de468a9a8b491e) Thanks [@PerfectPan](https://github.com/PerfectPan)! - Decode append-only SQLite usage ledgers (a rowid cursor over inserts, one record per settled row) and export the transcript-fold helpers session adapters fold summaries with.

- [#312](https://github.com/PerfectPan/agent-kit/pull/312) [`d3f4aab`](https://github.com/PerfectPan/agent-kit/commit/d3f4aab1486d7057365e2ff933ab24b38ec900a3) Thanks [@github-actions](https://github.com/apps/github-actions)! - Update the LiteLLM price snapshot of `/cost/prices` to `2026-11-15+21215cebac633da4b2d4d0d29ef5557a240bf141+8b2c8fa1dd30`.

## 0.25.0

### Minor Changes

- [#292](https://github.com/PerfectPan/agent-kit/pull/292) [`0c7614f`](https://github.com/PerfectPan/agent-kit/commit/0c7614f4c9a7b2cd6768644d40bc8a9fc8560583) Thanks [@nyx-cell](https://github.com/nyx-cell)! - Show one Grok request per model call. The adapter joins the `loop_started`/`first_token` boundaries and the completed tool call ids in `events.jsonl` with the `assistant` entries in `chat_history.jsonl`, so a turn that made several model calls places one request per call, before the call's first output and with the model the assistant entry named. Grok records usage per turn, so no call is split by estimate: the turn's last call carries the turn's aggregate usage (`granularity: "turn"`, with the turn's model, `modelCalls` and per-model split), and the aggregate is not counted as a request of its own. The summary pass reads the same join, so its `requests` match the loaded transcript. A session without the join files, or one past the 32 MB join budget, keeps its turn-level request. Grok summaries now count `requests` per model call instead of per turn, so `SESSION_SUMMARY_VERSION` is 3 and cached summaries must be recomputed.

- [#293](https://github.com/PerfectPan/agent-kit/pull/293) [`1cd79c0`](https://github.com/PerfectPan/agent-kit/commit/1cd79c06dbe3615fd41f9945cbf10823a94335be) Thanks [@nyx-cell](https://github.com/nyx-cell)! - The built-in zcode provider now reads the CLI's SQLite store as sessions: `sessions` discovers the non-deleted sessions of `<home>/cli/db/db.sqlite`, translates message and part rows into the transcript's user prompts, replies, thinking, tool calls and results, and summarizes a session in one bounded pass. Every event's source resolves through `readOriginal`, the shell's sessions table registers the adapter, and ZCode's "no supported reader" entries leave the support tables.

### Patch Changes

- [#281](https://github.com/PerfectPan/agent-kit/pull/281) [`e1af559`](https://github.com/PerfectPan/agent-kit/commit/e1af559485781ac25ba1d9abcdc6d19d3fe48f76) Thanks [@github-actions](https://github.com/apps/github-actions)! - Update the LiteLLM price snapshot of `/cost/prices` to `2026-11-12+db8ad3b13e7320bf835205cae58be5a58e0ff366+bcbf284275fd`.

## 0.24.1

### Patch Changes

- Detect Claude sessions from one complete Claude record so Gemini JSONL and legacy JSON chats load through their own reader, including when session readers are extended.

## 0.24.0

### Minor Changes

- `connectAgent` takes an optional `onStderr` callback that receives the agent's stderr as decoded text arrives, in order, with a multi-byte character split across chunks reassembled, so a host can log a running agent. The callback may return a promise; neither it nor the reading awaits it, and one that throws or rejects does not affect the connection. The stderr tail already attached to errors stays.

- `connectAgent` takes an optional `unsettledCancel` that chooses what a cancel which does not settle within `cancelTimeoutMs` invalidates. The default `"connection"` is today's behavior: the session closes, its bindings go, and the connection with its process ends, failing its other sessions with `ConnectionClosed`. With `"session"`, the process and the other sessions keep running: the cancelled session closes — with `session/close` when the agent supports it — its bindings go, later updates for it are ignored, and its later calls fail as on a closed session.

- The connectAgent permission callback may answer { outcome: "cancelled" }, which the agent receives as the cancelled outcome instead of a denial.

- `doctor` now counts bridge files: the opencode and Pi adapters declare the directories of plugins and extensions their agents load without a configuration entry, and every loaded file carrying one of the caller's markers is one registration of its owner for each event the bridge forwards. A second bridge of one owner — an older release's, or a copy under another name — is reported as a `duplicate-hook`, alongside the settings-file duplicates `doctor` already found. Install adapters can declare the same for their own agents with the new `bridgeSources`.

- Detect DeepSeek Harness and launch it over ACP. `detectAgents` finds the `dsh` command and its version, follows `DSH_HOME` (default `~/.dsh`), and counts a stored `.credentials.yaml` or `DEEPSEEK_API_KEY` as a login without reading the file's values; `/acp` launches `dsh --profile acp`, which needs no authentication and takes the system prompt in the first prompt block.

  The launch profile preserves `DSH_PERMISSION_MODE` and `DSH_BUNDLED_SKILL_DIR`, and excludes internal subprocess markers and generated speech-worker tokens. Custom pi-ai `apiKeyEnv` keys need explicit forwarding only when they are available solely in the caller’s environment.

- Read DeepSeek Harness sessions. The new `dsh` adapter lists and loads `<home>/sessions/<encoded cwd>/<id>/session.v4.jsonl.zstd`, decoding the concatenated Zstandard frames the harness writes (and plain `session.v4.jsonl` when compression is off): the v4 header, system and developer messages, user prompts and injected context, assistant text, reasoning and tool calls, tool results, request headers with their tool schemas, and compaction summaries that shadow the seqs they replaced. Discovery reads only the frames in a file's first 64 KB, and a plain log's tail supplies its last activity. Unknown format generations fail as `UnknownFormatGeneration`, and the adapter passes the shared session conformance suite.

  Discovery caps the decoded bytes of a compressed head at the plain-file preview budget, and a compressed session whose first frame spans past the 64 KB head cap — or whose head decodes past the cap — still lists with its file mtime as the last activity instead of failing, and detection recognizes it. A host without a decoder is told apart from undecodable bytes. Event types outside the bookkeeping set become `unknown` events instead of being skipped, and after a format migration discovery lists only the newest generation per session directory, the same selection the usage decoder makes.

  Reading compressed dsh logs requires Node with Zstandard support (22.15+ on the Node 22 line, or 23.8+). The Node platform remains importable on older supported runtimes, where `decompress` is absent and compressed reads return `ReadFailed`. Complete frames and their original record pointers remain readable with an incomplete final frame or, subject to the runtime limit below, a non-frame suffix; checksum failures still reject corrupted frames.

  On Node 23.10.0, 24.14.1 and 24.18.0, a non-frame suffix can make original-record reads return `ReadFailed` when the last complete frame decodes to a positive multiple of 16384 bytes. In that case zlib tries to decode the suffix in the same call, before the adapter can ignore it.

- Read DeepSeek Harness token usage. The new `dsh` usage decoder turns each `assistant/message` with usage and each `compaction/summary` carrying its summarization call's usage of `<home>/sessions/<encoded cwd>/<id>/session.v4.jsonl[.zstd]` into a `request` usage record, adding the cache-read and cache-write tokens the harness keeps out of `inputTokens` back into the input; sessions reading `dsh` get the same corrected count, and a compaction summary's call counts in the sessions totals too. A seeded session's inherited events are the parent's copies, already counted in its file, so the leading run of events whose time precedes the fork's `createdAt` is skipped — which also covers a fork of a fork, whose inherited prefix carries the parent's own inherited marker in the middle and ends with its own; the model falls back to the most recent `request/header`. Sources are keyed by the `<id>` directory name plus the file name, unique because dsh refuses the same id in several project directories, and only the newest format generation counts when a migration leaves the old file. Compressed logs resume after the last complete frame without replaying records, with the same source pointers as the sessions reader, report `SourceChanged` when the file was rewritten, `UnknownFormatGeneration` for a header of another generation, `ReadFailed` without a host decoder, and pass the shared usage conformance suite on plain and compressed fixtures.

- An install adapter's legacySources may scope legacy markers to one source, so a marker an old configuration reference needs does not match another source's finds, and a legacy removal of an untracked file captures its pre-image, which the apply report carries for recovery.

- Require the exact optional Effect peer 4.0.6. Hosts pinning effect 4.0.5 fail to install under npm; update the host to 4.0.6 alongside these packages.

- Require the exact optional Effect peer 4.1.1. Hosts pinning effect 4.0.6 fail to install under npm; update the host to 4.1.1 alongside these packages.

- acquireProcessLock takes removeOnRelease, which removes the lock file when the lock is released; the acquisition verifies the file it locked against a pre-open reading of device, inode and birth time, so the removal cannot break mutual exclusion. FileStat carries the file identity.

- A running tool call's output so far streams as tool-output-partial parts between tool-input-available and the final tool-output-available, so a host can show the progress of a running tool.

- The ledger records the directories an install positively created within the installation roots (schema 2, migrated from schema 1 with provenance unknown), and an uninstall removes a claimed directory once it is empty and its last owner leaves, never a pre-existing, unknown, nonempty, symlinked or externally managed one. The ledger schema moves from 1 to 2: once this version saves a ledger, older kit versions reject it as an unsupported version, and uninstalling with this version does not restore that compatibility.

- Detect ZCode, read its usage from its sessions database, and read its command hooks: `readHookEvent` maps ZCode's `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure` and `Stop` payloads to lifecycle events, and attributes a payload carrying ZCode's `traceId` to ZCode even when the hook was registered for another agent.

  Install ZCode hooks as owner-specific plugins, register their absolute paths in the fixed user config, and install skills in the shared directory. Preserve existing plugin enablement and unrelated registrations; write hook timeouts as positive integer milliseconds with `timeoutMs`. Enabled plugins can also activate existing user hook events that are not explicitly disabled.

  Keep JSON valid when uninstalling the last element of a single-line configuration array, preserving unrelated entries and trailing comments. Multiline arrays keep the parser's existing deletion and formatting behavior.

- Read OpenCode sessions from `opencode.db`. The new `opencode` session adapter lists `session` rows and loads one from its `message` and `part` rows: user text, assistant requests with per-message token usage, assistant text, reasoning, tool calls and their results, and the session's title, cwd, times and OpenCode version. Each event carries a source pointer at its SQLite row, so `readOriginal` reads the stored JSON back through `platform.sqlite`; the adapter fails with `ReadFailed` when SQLite is unavailable rather than returning a partial transcript. A part whose message row is missing is counted as skipped instead of silently dropped, and the summary streams the session one message at a time instead of loading the whole transcript. It passes the shared session conformance suite against a temporary database. Legacy `storage/message` files remain usage-only.

- Read Pi sessions. The new `pi` session adapter lists and loads `<home>/sessions/<cwd>/<time>_<id>.jsonl` files: the v3 session header, message entries (user, assistant text, reasoning and tool calls, tool results), model and thinking-level changes, compaction entries whose `firstKeptEntryId` shadows the context they removed, branch summaries, and extension messages. Usage comes from each assistant message, and unknown format versions fail as `UnknownFormatGeneration` instead of being read as a guess. The adapter passes the shared session conformance suite.

- AcpSessionHandle takes detach, which forgets an open session on the connection without sending session/close, so the next loadSession re-sends session/load with the MCP servers of that call.

- Session sources beyond plain files. `SourcePointer` gains an optional `codec: "zstd"` (offsets index the decoded stream) and an optional `sqlite: { table, column, rowid }`; `readOriginal` resolves both, validating the SQL identifiers and reporting a missing platform capability as `ReadFailed`. `SessionPlatform` and `Platform` gain optional `sqlite` and `decompress` capabilities, and platform-node implements `zstd` with `node:zlib`, refusing any other compression format with an exhaustive check. The guarded platform used by IO failure handling now keeps both capabilities. The session conformance fixtures accept `recordKeys` for sources with no lines and an optional `oversized` fixture for sources with no file ends, and the shell's `/sessions` entry re-exports the `ReadOriginalError` type.

- connectAgent takes killGraceMs, the time an aborted agent process may take to exit after SIGTERM before SIGKILL (2 s by default), and platform.spawn takes it for its own children.

- The incremental SQLite message reading moves into the sessions SPI as shared helpers — the settlement of a decode (the first pass by row id, then the pages by newest change, the final look at running messages), the `message`-table queries, the paging batches and the WAL-aware change detection — which the opencode and ZCode usage decoders both use, keeping each agent's row decoding in its provider. New exports: `createSqliteSettlement`, `decodeSqliteMessages`, `sqliteMessageSource`, `sqliteQueryFloor`, `SqliteMessageRow`, `SqliteTableRow`, `SqliteSettlement`, `SqliteSettlementState`, `SqliteMessagesRequest`, `SqliteMessageDecode`, `SQLITE_LONGEST_MESSAGE_MS`, `SQLITE_RUNNING_IDS`. The records and cursor state are unchanged.

### Patch Changes

- A `first-block` system prompt now ends in a blank line, so agents that join adjacent text blocks — dsh-acp's prompt handler appends each block's text to one string — keep the boundary between the instructions and the first user text. Agents that keep blocks apart are unaffected.

- On the live ACP path, an update that arrives while no turn runs is no longer dropped: it is held with the session and the next turn opens with it, so a background call's result that lands after its turn ended reaches a turn's parts and the transcript's `tool_result` instead of being lost. A load's replay, which arrives while the load is in flight, is dropped as today, and folding the session's parts in order still gives its `event` parts.

- Update the LiteLLM price snapshot of `/cost/prices` to `2026-11-02+ff3983c1f627ad09a5e36e45cc92a0cec91afb72+12280faa8b67`.

- Unknown data is parsed only at the boundary, and the shape checks that remain carry their reason. The hand-written reads move into the schemas of their boundary: Claude Code's record version, codex's spawn result and tool-output exit code, the lease repository's SQLite row, the ledger repository's stored revision, and the transcript services' prompt and duration reads. A `Record`'s fields reach the domain services through one shared schema instead of `typeof` chains.

- A Codex usage record without a readable time no longer takes the file's mtime, so decoding a file again after it is rewritten or grows keeps every call's stamp and dedupe key. The leading run without a time holds its calls until the file's first known time stamps them, the way the transcript stamps that run, or until the file is final, which stamps them 1; the fork-replay rule reads a not-yet-known stamp exactly as the transcript's batch rule does, so an incremental decode of a time-less rollout equals one decode of the whole file and counts what the transcript counts.

- The conditional spreads with an empty-object branch — `...(x === undefined ? {} : { key: x })` and `...(x ? { key: x } : {})` — are replaced across the packages by one literal through catalog's `definedFields`, which drops the `undefined`-valued keys. Two behavior refinements come with it, both intended: a truthiness test no longer silently drops an empty string or zero (an empty session id or prompt text is now kept), and an object field the record carried explicitly as `undefined` reads back as absent. Sites whose condition was load-bearing — the ledger's absent `kept` and `directories` maps, a formatting-options flag, a TOML-removal guard — keep their condition.

- The catalog kernel gains `definedFields`, which drops an object's `undefined`-valued keys and types them optional without `undefined` while the keys that cannot be undefined stay required. Conditional spreads — `...(x === undefined ? {} : { key: x })` and `...(x ? { key: x } : {})` — can become one literal through it, so a key is never silently dropped and a `""` or `0` is not lost to a truthiness test. The authoring guide names it and the checks that enforce its shape-guard rules.

- Updated the shared lint toolchain dependency `@perfectpan/lint-config` to `v0.7.0`.

- The built-in gemini-cli provider now reads the CLI's chat recordings as sessions: `sessions` lists the chats under the home's `tmp/` project directories, translates a chat's records into the transcript's user prompts, replies, thinking, tool calls and results, compactions and notices, and prices each `gemini` message that carries `tokens` as one request. A legacy single-object `.json` chat loads when its `.jsonl` replacement does not exist, and the shell's sessions table registers the adapter, removing gemini-cli's "no supported reader" entry.

- Event ids stay unique in translated Grok and Claude Code transcripts. A Grok `turn_completed` whose `request:<prompt_id>` another request already holds moves to the first free serial of `request:<line>`, where the fallback id went unchecked before; a Claude Code request whose `request:<requestId>` a record uuid holds takes the first free serial of the key, and a record uuid a request event holds moves to the first free serial of its line id. Sessions without a collision keep the ids they had.

- Updated dependency `es-toolkit` to `^1.53.0`.

- Updated dependency `@agentclientprotocol/sdk` to `1.9.0`.
  Updated dependency `@decimalturn/toml-patch` to `^3.3.1`.

- Updated dependency `@decimalturn/toml-patch` to `^3.3.2`.
  Updated dependency `es-toolkit` to `^1.53.1`.

## 0.23.0

### Minor Changes

- Price long-context requests at LiteLLM's tier rates, and stop counting Claude Code's `<synthetic>` entries as usage records.

### Patch Changes

- Add a digest of the price table's content to `litellmPricesVersion` (`<date>+<commit>+<digest>`), so the version changes whenever the snapshot's prices change and hosts can tell when stored costs need recomputing.

## 0.22.0

### Minor Changes

- Price only the models a table names in `createPricing` (`/cost`): a table key prices its own id, that id followed by a date (`-20250929`, `-2025-08-07`, `@20250929`), and either after a `<provider>/` prefix, regardless of case. An id the table lacks no longer takes the price of another model whose key it contains (`gpt-5.7` was priced as `gpt-5`, `o1-mini` as `o1`, `gpt-5.4-chat-latest` as `chat-latest`); it has no price. Family aliases such as `opus` go in `fallback`, which still prices an id that no table key matches by the longest alias it contains. `overrides` keep matching by substring, since the caller writes them: an id takes the longest override key it contains, over the table and the fallback. A partial override now takes the prices it lacks from the id's own price rather than from its key's entry, so `{ "gpt-4o": { input: 1 } }` keeps `gpt-4o-2024-05-13`'s output price and `{ opus: { input: 99 } }` keeps `claude-opus-4-8`'s.

- Add `priceRecord(record, pricing)` to `/cost`: it prices one usage record by the rules of `summarize` and returns its parts, one per model when the record is split by model, else one for the whole record, each with its `model`, `usage`, `modelCalls` when the record counts them, and `cost` (`{ costUsd, costSource }`), absent rather than 0 when nothing prices the part. The parts' costs, added up per agent and model, equal `summarize`'s groups. `/cost` also exports the `PricedRecord`, `PricedPart` and `Cost` types.

- Add `@rivus/agent-kit/cost/prices`: `litellmPrices`, a snapshot of LiteLLM's prices for the chat models the supported agents record (Anthropic, OpenAI, Google Gemini, xAI, DeepSeek, Z.ai, Moonshot and MiniMax, keyed by the bare model name), ready for `createPricing`, and `litellmPricesVersion`, the date and LiteLLM commit it was generated from, for a host to record which table priced its data. The entry imports nothing, and `/cost` does not load it. A weekly job refreshes the snapshot in patch releases.

## 0.21.1

### Patch Changes

- Summaries of Claude Code sessions change and `SESSION_SUMMARY_VERSION` is now 2, so caches of `summarizeSession` results recompute; a session's `turns` can go up or down. Claude Code's IDE context blocks (`<ide_opened_file>`, `<ide_selection>`) now count as host-added text. A record that opens with a host block and holds the user's text — a system reminder or IDE context, then the user's words — now counts a turn in `summarizeSession`'s `turns`, collects its prompt and titles the session with the user's text: a system reminder first counted nothing before, and IDE context first counted a turn that prompted and titled with the opened file. A record holding only IDE blocks no longer counts a turn (before, it counted one, with the opened file as prompt and title), a system reminder beside an image now counts a turn (before, none), and a host block beside only a tool result, or followed by a slash command, counts no turn (before, both counted a turn). In `loadTranscript` events of a prompt record, a host-added text block carries `injected: true` in its payload, and session titles and `firstPrompt` of multi-block records are the joined, trimmed text. Collected prompts are trimmed for every agent, and a prompt that is only whitespace is no longer collected; one record's prompt joins its text events with a blank line instead of taking the first non-empty one. Consumers that cache prompts, titles or summaries recompute them.

- Hide the URL-encoded home (`%2Fu%2Fme`), the project slug and the slash-less home right after a JSON escape (`\n`), URL encoding (`%2F`) or an ANSI colour sequence (`\u001b[32m`) in raw text, where the escape's last letter or digit kept the spelling visible.

- Codex transcripts keep event ids unique when a response item's id equals another event's id: the request event renames to the first free request:<key>:<n>, and an event whose id or line key an item took renames to the first free L<line>:<n>.

- The Codex summarize pass no longer buffers a rollout whose records carry no timestamps: a time-less file streams through at the memory of its running numbers.

- On the live ACP path, a tool call updated after its turn ended no longer appears twice: a session keeps one stream folder across its turns, so a call yields one `tool_call` however many turns it outlives. Each turn's deltas stay self-contained — a turn carrying an update for an open call it has not yet mentioned repeats the call's start and input first, and a turn's `finish` re-sends the open calls no earlier finish has closed — so folding one turn's deltas alone repeats the `tool_call` of a call that outlived it, with the input it had when it was emitted. An update for a call whose result is out emits nothing, and a failed turn closes its open text and reasoning as its own events while a call left open stays open for the next finish. A call's input and output are dropped once its result is emitted.

- A hook event registered for Claude Code is no longer attributed to Cursor when only the environment carries CURSOR_VERSION, which a parent shell can leave behind: Cursor evidence now comes from the payload's cursor_version field, per Cursor's documented base hook input.

## 0.21.0

### Minor Changes

- Require the exact optional Effect peer 4.0.5. Hosts pinning effect 4.0.4 fail to install under npm; update the host to 4.0.5 alongside these packages.

### Patch Changes

- Rebuild with Vite+ 1.3.0; no API change

## 0.20.0

### Minor Changes

- Update the exact optional Effect peer to effect 4.0.4. Hosts pinning effect 4.0.3 fail to install under npm; upgrade the host to effect 4.0.4 when updating either package.

- Add `Provider` and `builtinProviders` through `/providers`. Routed APIs now accept provider descriptors merged by agent id and service; this replaces the `adapters`, `dialects`, `recipes` and `profiles` override options. Provider interfaces are available through scoped SPI entries.

  Provider identities with conflicting names or mismatched ids are rejected. Remove `resolveHome` and `CodingAgentIdWithHome`; resolve a session or usage service's home with `sessionAdapterHome`. Hook host detection reads dialect marker declarations, and the `/testing` conformance suites that read service tables bind the built-in ones.

- Narrow the public API to recorded application, provider SPI and testing consumers. Replace individual built-in tables with provider descriptors, while retaining `builtinHookDialects` on `/harness/events` and `AgentKitError` / `isAgentKitError` on `/catalog`. `/providers` shares the ordinary pack; `/cost`, `/harness/events` and `/transcript/usage` remain isolated.

  Select optional services from `builtinProviders`; hook commands keep their hooks-only table. Remove the following named exports; declarations needed by retained signatures remain available through inferred types, `Parameters`, `ReturnType` and indexed access.

  - `@rivus/agent-kit/acp`: `AcpErrorCode`, `AcpProfiles`, `AcpRequestFailed`, `AcpSessionSnapshot`, `AcpSessionState`, `AcpTimeout`, `AgentFeatures`, `AgentInfo`, `AgentProbe`, `AgentUnavailable`, `AuthMethodInfo`, `AuthRequired`, `BindingNotFound`, `CancelUnsettled`, `ConnectAgentOptions`, `ConnectionClosed`, `HandshakeFailed`, `LiveTranscriptEvent`, `LoadSessionError`, `LoadSessionTarget`, `LoadUnsupported`, `NameValue`, `NewSessionOptions`, `PermissionOption`, `PermissionOptionKind`, `SessionBinding`, `SessionBindingStoreFailure`, `SessionBindingStoreShape`, `SessionCloseReason`, `SessionClosed`, `SessionOptions`, `SessionSetup`, `SystemPromptPlacement`, `TurnInProgress`, `builtinAcpProfiles`, `foldStreamParts`, `optionOfKind`.
  - `@rivus/agent-kit/catalog`: `AgentHomeSource`, `AgentKitErrorOptions`, `InvalidCodingAgentId`, `builtinCodingAgents`, `homeFromRule`, `parseCodingAgentId`.
  - `@rivus/agent-kit/cost`: `CalendarWindow`, `CalendarWindowOptions`, `Cost`, `CostErrorCode`, `Price`, `PriceOverrides`, `PricingOptions`, `PricingTable`, `SummarizeOptions`, `UsageGroup`, `UsageGroupKey`, `UsageSummary`, `UsageTotals`, `calendarWindow`, `costOf`, `fromLiteLLM`.
  - `@rivus/agent-kit/discovery`: `AuthCommandProbe`, `AuthObservation`, `AuthProbe`, `AuthSource`, `AuthState`, `AuthVariable`, `CommandFailed`, `CredentialFileFailed`, `CredentialFileProbe`, `DETECTION_STATUSES`, `DetectionStatus`, `DiscoveryErrorCode`, `DiscoveryPlatform`, `Evidence`, `EvidenceKind`, `InstallationKind`, `StatFailed`, `Version`, `VersionProbe`, `builtinProbeRecipes`, `classifyInstallation`, `resolveAuthState`.
  - `@rivus/agent-kit/harness`: `AgentCliFailure`, `AgentCliShape`, `AppliedStep`, `ApplyFailed`, `ApplyInstallError`, `ApplyInstallOptions`, `ApplyReport`, `ArtifactFailure`, `ArtifactFilesShape`, `ArtifactInstalled`, `ArtifactIoFailure`, `ArtifactKind`, `ArtifactRead`, `ArtifactRemoved`, `ArtifactSource`, `ArtifactSpec`, `Check`, `ChezmoiExternalOwnerLive`, `CommandLine`, `Conflict`, `ContentHash`, `DoctorOptions`, `DocumentInvalid`, `Drift`, `DroppedHook`, `EntryChange`, `ExternalOwnerShape`, `FindLegacyError`, `FindLegacyOptions`, `FindLegacyServices`, `HookCompat`, `HookOverlap`, `HookSpecRejected`, `InstallAdapters`, `InstallScope`, `InstructionSpec`, `InvalidBundle`, `InvalidHookPlacement`, `InvalidLedger`, `InvalidPlan`, `Inventory`, `LedgerBusy`, `LedgerEntry`, `LedgerEvent`, `LedgerLock`, `LedgerLockError`, `LedgerLockFailure`, `LedgerLockOptions`, `LedgerLockShape`, `LedgerLockUnavailable`, `LedgerReadError`, `LedgerRepositoryFailure`, `LedgerRepositoryShape`, `LedgerVersionUnsupported`, `LegacyEntry`, `LegacyTreatment`, `LocatorKey`, `McpServerSpec`, `Owner`, `PendingOperation`, `PendingOperations`, `PlacedRegistration`, `PlanAction`, `PlanBasis`, `PlanInstallError`, `PlanInstallOptions`, `PlanStale`, `PlanStatus`, `PlanStep`, `PlannedCommand`, `PlannedFileChange`, `PreImage`, `Precondition`, `ProcessAgentCliLive`, `Removal`, `RenderedArtifact`, `RevisionConflict`, `ScopeOptions`, `SkillSpec`, `StepNote`, `Strategy`, `StrategyUnavailable`, `TargetChanged`, `TrustPromptKind`, `UnexpectedShape`, `UninstallError`, `UninstallOptions`, `UninstallReport`, `VerifiedArtifact`, `VerifyError`, `VerifyOptions`, `VerifyReport`, `VerifyStatus`, `builtinInstallAdapters`, `findLegacy`, `ownerSlug`.
  - `@rivus/agent-kit/harness/events`: `BlockSource`, `FieldSource`, `ForeignHooks`, `HeartbeatSignal`, `HookDialects`, `HookTimeout`, `HostMarkers`, `INITIAL_LIFECYCLE_STATE`, `LifecycleBlocker`, `LifecycleClock`, `LifecycleMapping`, `LifecycleOutcome`, `LifecyclePhase`, `LifecycleScope`, `LifecycleState`, `LifecycleStatus`, `LifecycleSwitch`, `ReadHookEventOptions`, `TerminalHost`, `TerminalIdentity`, `heartbeatSignal`, `lifecycleStatus`, `reduceLifecycle`.
  - `@rivus/agent-kit/node`: `NodePlatformOptions`.
  - `@rivus/agent-kit/platform`: `ByteRange`, `ChildHandle`, `DirEntry`, `Env`, `ExitStatus`, `FileKind`, `FileStat`, `Line`, `OperatingSystem`, `PlatformClock`, `PlatformFs`, `PlatformProcess`, `PlatformSqlite`, `ProcessIdentity`, `RunOptions`, `RunResult`, `SpawnOptions`, `SplitLinesOptions`, `SqliteDatabase`, `SqliteRunResult`, `SqliteStatement`, `SqliteValue`, `splitLines`.
  - `@rivus/agent-kit/redact`: `RedactOptions`.
  - `@rivus/agent-kit/sessions`: `DiscoverOptions`, `ListSessionsOptions`, `LoadOptions`, `ReadFailed`, `SessionErrorCode`, `SessionListFailure`, `SessionNotFound`, `SessionReadError`, `builtinSessionAdapters`.
  - `@rivus/agent-kit/testing`: `ConformanceCheck`, `MemoryCommand`, `MemoryFile`, `MemoryPlatform`, `MemoryPlatformOptions`, `MemoryRunResult`.
  - `@rivus/agent-kit/transcript`: `CAPABILITIES`, `CLAUDE_CODE_CAPABILITIES`, `CODEX_CAPABILITIES`, `CapabilityUnsupported`, `ClaudeCodeTranslateOptions`, `CodexTranslateOptions`, `CompactionPayload`, `GROK_CAPABILITIES`, `GrokTranslateOptions`, `HookPayload`, `LiveTranscriptEvent`, `LoadTranscriptOptions`, `MAIN_LANE_ID`, `MessagePayload`, `NoAdapterAccepted`, `ParsedTranscript`, `ReadFailed`, `ReadOriginalError`, `ReasoningPayload`, `RequestPayload`, `SessionNotFound`, `SessionPrompt`, `SessionPromptsOptions`, `SessionReadError`, `SessionSummaryWithPrompts`, `SkippedRecord`, `SourceChanged`, `SourcedRecord`, `StampedRecord`, `SystemPayload`, `TRANSCRIPT_EVENT_KINDS`, `ToolCallPayload`, `ToolResultPayload`, `TranscriptStreamPart`, `UnknownFormatGeneration`, `UnknownPayload`, `Usage`, `claudeCodeUsage`, `codexUsage`, `foldStreamParts`, `foldTranscript`, `grokUsage`, `isPrompt`, `laneOf`, `latestSnapshot`, `mainAgentId`, `promptSnapshot`, `promptStarts`, `readOriginal`, `recordKey`, `requestUsage`, `sessionPrompts`, `shadowedIn`, `snapshotHasSystemPrompt`, `snapshotHasTools`, `translateClaudeCodeRecords`, `translateCodexRecords`, `translateGrokRecords`.
  - `@rivus/agent-kit/transcript/usage`: `AiSdkUsage`, `CapabilityUnsupported`, `CostSource`, `DecodeUsageOptions`, `ListUsageSourcesOptions`, `ModelUsage`, `OtelAttributeOptions`, `ReadFailed`, `ScanUsageOptions`, `SessionErrorCode`, `SessionListError`, `SessionNotFound`, `SourceChanged`, `SourcePointer`, `SqliteUnavailable`, `UnknownFormatGeneration`, `Usage`, `UsageCursor`, `UsageDecodeError`, `UsageDecodeFailure`, `UsageGranularity`, `UsageScan`, `UsageScanSource`, `UsageScanState`, `UsageSource`, `UsageSourceFailure`, `UsageSourceOptions`, `UsageStream`, `UsageTarget`, `addUsage`, `decodeUsage`, `isUsageSource`, `listUsageSources`, `toAiSdkUsage`, `toOtelAttributes`.
  - `@rivus/agent-kit-collab/lease`: `AcquireOptions`, `AcquisitionView`, `FenceRejected`, `FencingToken`, `FileLeaseRepositoryOptions`, `HolderLiveness`, `LeaseConfig`, `LeaseObservation`, `LeaseRepositoryShape`, `RevisionConflict`, `SqliteLeaseRepositoryOptions`, `canAcquire`, `checkFence`, `holderLiveness`, `isFresh`, `nextFencingToken`.
  - `@rivus/agent-kit-collab/lanes`: `ActivationInterruptReason`, `LaneQueueFull`, `LaneSnapshot`, `LaneState`, `LanesClosed`, `LanesConfig`, `LanesConfigInvalid`, `LanesStatus`, `WakeResult`.
  - `@rivus/agent-kit-collab/process-lock`: `ProcessLockHeld`, `ProcessLockHolder`, `ProcessLockOptions`.

### Patch Changes

- Move Cursor services into its provider package without changing behavior.

- Move Codex services into their provider package without changing public behavior.

- Move Grok services into a dedicated provider package without changing behavior.

- Close out provider ownership of built-in services and identities, preserving the seven built-in ids, with no further API change. Context-derived public signatures now use string ids; the catalog entry retains CodingAgentId completion for built-ins. Keep support documentation checked against shipped capabilities and share the Codex plugin registration pointer between installation and removal.

- Move Gemini CLI services into a dedicated provider package without changing behavior.

- Update dependencies.

- Move the pi adapter into its own internal package; no API change.

- Remove internal barrel files; no API change.

- Clarify the own-property helper documentation in bundled code.

- Internal domain model; no API change.

  Reject array-valued ledger entries returned by an external repository as `InvalidLedger`; the file repository already rejects them.

- Internal domain model; no API change.

- Internal domain model; no API change.

- Internal domain model; no API change.

- Move OpenCode services into their provider package without changing behavior.

- Move Claude Code services into an isolated provider package without changing behavior.

- Internal domain model; no API change.

## 0.19.1

### Patch Changes

- The packages are now built and published from a pnpm workspace instead of Rush; the published code is unchanged.

## 0.19.0
Sat, 17 Oct 2026 06:13:04 GMT

### Patches

- Correct discovery evidence to require agent-owned sessions, application state or credentials, preserving Cursor desktop storage. Consumers of detectAgents with built-in recipes, including agent-presence and application setup/detection screens, now report missing when no command, recognized application or agent-owned file exists, including Claude Code with only ~/.claude.json (macOS keychain login and no session yet) and machines populated only by harness hooks, plugins, skills or shared MCP/settings. Command and application evidence is unchanged.
- Remove empty configuration files on uninstall only with current creation proof; retain pre-existing files and user content, renew proof for files recreated by harness, and isolate malformed entries owned by other applications.
- Scope harness verification and acknowledgement to selected agents and their desired locators, preserving three-way comparisons for shared paths.

## 0.18.0
Fri, 16 Oct 2026 06:29:41 GMT

### Patches

- A shell-quoted hook program path with spaces is no longer cut at the space and reported missing. Only a plain absolute path is checked; a program that needs shell expansion is not.

### Updates

- Revert PR 142

## 0.17.0
Thu, 15 Oct 2026 06:07:53 GMT

### Minor changes

- The exact optional effect peer moves to 4.0.3, so hosts that install effect must move to 4.0.3: an install pinned to 4.0.1 fails with ERESOLVE under npm and warns under pnpm. The /acp entry's @agentclientprotocol/sdk dependency moves to 1.8.0 (schema v1.25.0), which validates fs/read_text_file's line and limit strictly, so a non-integer value now returns an invalid-params error to the agent instead of reading the whole file.
- Add optional extensions to ArtifactSource files sources and pass owner to InstallAdapter.legacySources(context, owner). List a previous release's own Grok hook file with findLegacy and replace it during installation. Built-in directory legacy sources skip files the agent does not load; custom files sources without extensions continue to read every file.

### Patches

- Populate Grok hook event, name and exitCode fields while preserving per-run details. Grok hook payloads no longer carry event_name and tool_name; readers should use event and name instead.

## 0.16.0
Thu, 15 Oct 2026 04:05:26 GMT

### Minor changes

- /harness gains findLegacy(owner, { agents, legacyMarkers, compat?, adapters?, dialects? }), a read-only query that lists what a release before the ledger left behind: it scans the selected agents' declared legacy sources (and the other agents' hook files those agents execute) and reads the owner's tracked locators, judging each find by the plan's own rule with the markers the caller supplies — an install bundle may carry none. Each LegacyEntry names the agent it is effective in, the locator and its kind, a hook entry's event and command, and whether planning would replace it or protect it — kept as the user's, or indistinguishable from the user's own because an owned hook is missing from its event. Nothing is written and the LedgerLock is never taken: the entry needs only ArtifactFiles, LedgerRepository and PlatformService, and an entry the ledger records is never listed. The listing does not render a bundle, so it is not the plan's whole legacy set: an Artifact at a path the next install itself writes is listed only when a legacy source covers that path (Grok's own hook file is one no source covers today), and an entry in a symlinked or externally managed file is listed as replace although the plan refuses the path as an unresolvable conflict; the /harness spec states the boundary. Planning's behavior is unchanged; buildInstallPlan now judges locators through the shared legacyTreatment instead of an inline copy of the same rule. A target an interrupted apply left pending is not listed either, since the read-only call cannot settle it, and the owner and the markers are validated the way uninstall's are.
- Finish events from the opencode and Pi bridges are delivered before the next event: each bridge derives when an event is finish from the dialect's lifecycle mappings — a fixed finish mapping always, a switch only for the field values whose case mapping is finish (or any value outside the cases when its otherwise is finish) — with every alias spelling, and hands those payloads to the hook command with spawnSync, whose exit or 5 s timeout releases the bridge (the timeout kills the shell, so a longer finish hook is cut off). A failed or timed-out synchronous send stays fail-open, other events keep the asynchronous spawn, and the opencode bridge still updates its currentSessionId memory for every event before the send. Pi's synchronous set gains agent_end and agent_settled next to session_shutdown.

## 0.15.0
Wed, 14 Oct 2026 00:33:31 GMT

_Version update only_

## 0.14.0
Tue, 13 Oct 2026 11:09:20 GMT

### Updates

- Document that PlatformSqlite.open with readonly throws on a missing database file instead of creating it.

## 0.13.0
Tue, 13 Oct 2026 08:20:24 GMT

### Minor changes

- The opencode bridge adds the current session id to events that name none and forgets a session once it is deleted. A HookEventSpec can replace a payload field source for its own event; the opencode dialect reads info.id as the session id only on session.created, session.updated and session.deleted (#99).

## 0.12.0
Tue, 13 Oct 2026 07:15:51 GMT

### Minor changes

- TranscriptEvent, LiveTranscriptEvent and the update stream part are now unions discriminated by kind, so narrowing on event.kind types event.payload as that kind's payload type, fields an agent adds read as unknown, TranscriptEventOf<K> names the events of some kinds, and TranscriptEventPayloads maps each kind to its payload type, so a third-party adapter can type a builder generic over the kind. SystemPayload declares the prompt snapshot fields, ToolCallPayload the ACP title, and requestUsage takes a request event. Code that builds an event from a kind typed TranscriptEventKind and a Record payload no longer compiles; build that kind's payload type instead, or TranscriptEventPayloads[K] in a builder generic over the kind. Runtime output is unchanged.

### Updates

- Call the coding agent the agent, not the host, in sessions adapter comments.
- Replace hand-written shape guards with schema or library checks, preserve ACP merges, configuration records, hook payload reads and probe variants, validate package manifests, and document permitted exceptions.

## 0.11.0
Sun, 11 Oct 2026 03:31:41 GMT

### Patches

- Keep collected summary prompts from retaining their full source text.
- Bundle zod/mini into /node and /node/effect, and read the current process identity once per process.

### Updates

- Tidy the shared summary assembly: file-local summary gates, the Grok retain step requires the record time again.

## 0.10.0
Sat, 10 Oct 2026 20:10:42 GMT

### Minor changes

- The Codex adapter summarizes sessions in one bounded fast pass, with the same numbers as folding the loaded transcript and the same prompts option as the claude-code adapter.
- Summarize Grok sessions in one bounded pass: the record dispatch the translation runs also folds the summary, holding per-turn usage, subagent lanes, tool-call statuses and capped prompts, never the session's bytes.

## 0.9.0
Sat, 10 Oct 2026 17:35:50 GMT

### Minor changes

- summarizeSession gains a prompts option ({ limit, maxChars }) returning the main lane's user prompts, and the claude-code adapter summarizes sessions in one bounded fast pass with the same numbers as folding the loaded transcript.

### Patches

- An ACP tool call keeps the name from its first non-empty `title || toolName`; a later display title is a separate `title` field (cleared when it matches the name again) in Grok session logs and live ACP turns alike, and a plain-object `rawInput` update merges into the call's args instead of replacing them.

## 0.8.0
Sat, 10 Oct 2026 15:55:22 GMT

### Minor changes

- Export `sessionAdapterHome` from `/sessions`: the home whose roots a session adapter lists, for callers that walk roots themselves.

## 0.7.0
Sat, 10 Oct 2026 13:27:57 GMT

### Patches

- Redaction hides a multi-segment home's project slug after any character that is not a letter, digit, `_` or `%` (e.g. `*-Users-me-proj*`).

## 0.6.0
Sat, 10 Oct 2026 05:42:15 GMT

### Minor changes

- An id-less subagent block now carries its raisedAt, is re-timed on every id-less raise, and expires one TTL after it instead of staying blocked while the main agent keeps working; BlockSource (published through /harness/events) gains the optional field, and entries persisted without it keep the old behavior.

### Updates

- Bump @effect/tsgo to 0.50.0.
- Adopt lint-config v0.5.0 and fix its no-unnecessary-condition findings.
- Move the toolchain to Vite+: build with `vp pack`, lint/format/test through `vp`. The built output is unchanged.
- Carry optional collection defaults once inside the domain. No published type or behavior change.
- Type log record timestamps at the adapter boundary with one shared zod field; parse caught file system errors with a zod object.
- Read record times through one strip-schema parse; classify file system errors without touching non-fs errors' properties.
- Internal refactor: declare functions before their use; no behavior change.
- Adopt lint-config v0.6.0: no-use-before-define checks function declarations.
- Declare functions before their use in the sessions package for the no-use-before-define functions rule.
- Declare functions before their use in @rivus/agent-kit-testing for the no-use-before-define rule

## 0.5.0
Fri, 09 Oct 2026 09:29:24 GMT

### Minor changes

- Catalog and discovery keep only the agents some context supports (claude-code, codex, cursor, gemini-cli, grok, opencode, pi); removed the identities and probe recipes of aider, amp, antigravity, cline, codebuddy, codex-desktop, command-code, github-copilot, hermes, kimi-code-cli, kiro-cli, neovate, openclaw, openhands, qoder, roo-code, trae, vscode-copilot, windsurf and zencoder.

### Patches

- The claude-code session, transcript and usage adapters read the logs through zod/mini schemas, like the other agents; behavior is unchanged.
- Read the Codex session, transcript and usage logs through zod schemas, which grows /sessions, /transcript and /transcript/usage to about 18.8-22.3 kB.
- Grok's log readers and the shared ACP session/update reader parse unknown fields through zod/mini schemas instead of the record-fields accessors, which the grok files no longer import; the grok record is parsed once per reader pass through a full and a slim update schema, and published entry sizes rose with the schemas and their budgets follow.
- Read agent logs through zod schemas; the zero-dependency entries bundle zod/mini into their built files instead of importing it, which grows /transcript/usage to about 16 kB.
- Parse unknown input with zod/mini schemas outside sessions: hook payloads (`/harness/events` reads dialect paths through schemas and stays synchronous, with zod/mini bundled into the built entry), stored ledgers and leases, configuration documents, and caught platform errors. Observed behavior is unchanged, and `/harness/events` grows by about 5 kB of bundled zod.
- Editing a TOML configuration document that holds a big integer no longer throws. `/cost` bundles zod/mini for its LiteLLM price parser and `/node` grows with the platform's error-code schema. redact now recognizes plain objects from another realm and returns objects branded with `Symbol.toStringTag` unchanged.

### Updates

- Move the agent adapters of acp, harness, sessions and discovery into their domain concepts: each file now lives under the `adapters/` of the concept whose model it produces (`domain/<concept>/adapters/`), tables of pure adapters live in the concept's `adapters/`, and sessions' `domain/protocols/` was dissolved into `domain/transcript/adapters/`. The published surface is unchanged.

## 0.4.0
Thu, 08 Oct 2026 22:27:28 GMT

### Minor changes

- Rename the harness ledger store to a repository: `LedgerStore`/`LedgerStoreShape`/`LedgerStoreFailure` are now `LedgerRepository`/`LedgerRepositoryShape`/`LedgerRepositoryFailure`, `FileLedgerStoreLive` is `FileLedgerRepositoryLive`, and the service key is `@rivus/agent-kit/harness/LedgerRepository/v1`; a save over a stale revision now fails with the tagged error `{ _tag: "RevisionConflict", scope, expectedRevision, storedRevision }` — named like the lease repository's, instead of a failure of reason `revision-mismatch`. The file ledger repository passes the aggregate-repository conformance suite from `/testing/effect`.
- Add the `/testing/effect` entry with `aggregateRepositoryConformance`, the generic conformance suite that every aggregate repository implementation runs (missing-id load, first save, stale revisions refused with `RevisionConflict`, strictly increasing revisions, unknown `schemaVersion` refused and kept, reopen for persistent stores); it runs for the lease repositories of `@rivus/agent-kit-collab`.

### Patches

- Move harness business rules (strategy choice, plan evidence scope, registration commands, stale and precondition checks, foreign hook and registration state rules) from application use cases into their owning domain contexts; a restored cli-registration no longer lists an unregister command apply never runs, and doctor's hook audit now also reads other agents' settings files a runner executes that the owner's adapter no longer lists (Claude Code's settings.local.json for Grok).
- Move the verify, uninstall and doctor rules into the harness domain: `verifyOwner` classifies an owner's entries, `Ledger.entriesOf`/`agentsOf` and `InstallPlan.kept` are aggregate queries, and `hookHealth`/`duplicateHooks` carry the doctor findings. Two behavior changes: verify's default agents are now the owner's entry agents in sorted order (they followed ledger order before), which can reorder `VerifyReport` rows and change the agent an error names first; and doctor matches `markers` the way `isLegacyArtifact` does, so a marker that is only whitespace no longer makes every hook command with a space fire twice. No API change.
- The Claude Code and Codex transcript translators take an optional `path` option, and `AuthObservation` allows a credential-file observation to omit its `reading`; both are additive, optional fields.

### Updates

- Adopt lint-config v0.4.0 and fix the no-use-before-define hits it surfaces in bundled internal packages. No API or behavior change.
- Move the acp session-binding ownership check and the client-path verdict into the acp domain. No API or behavior change.
- Align the internal package layout with the types-ddd folder names (domain aggregates/entities, domain/adapters, application use-cases/services, infra). No API or behavior change.

## 0.3.0
Thu, 08 Oct 2026 04:46:15 GMT

### Minor changes

- Add @rivus/agent-kit/cost: createPricing looks prices up in a table the caller passes in (own id, then the longest matching key, with partial overrides and a fallback), costOf prices a UsageRecord (the agent's own cost first, else per bucket with one-hour cache writes, times pricingMultiplier, per model for split records), calendarWindow gives the last N calendar days in a time zone, summarize totals tokens, entries and known cost by agent and model, and fromLiteLLM converts LiteLLM's price list; the entry imports nothing.
- Add the /harness entry (Effect): planInstall, applyInstall, verify, uninstall, inventory and doctor install hooks and skills into Claude Code, Codex, Gemini CLI, Grok, Cursor, opencode and Pi with a ledger, an SQLite ledger lock and format-preserving JSONC and TOML edits; add Platform.fs.mkdir
- Add /redact: redact and redactText hide home directory spellings (POSIX, Windows, file URLs, agent folder names, ~user) and secret-shaped strings.
- Add /acp: drive coding agents over the Agent Client Protocol (connectAgent, probeAgent, ACP profiles for Claude Code, Codex, Gemini CLI, Grok and opencode, session bindings), and foldStreamParts with the live stream part types in /transcript.

### Updates

- Document public entry selection, runtime composition and application adoption.
- Add the harness injection domain (Bundle, InstallPlan, Ledger, three-way verify) without public API

## 0.2.0
Wed, 07 Oct 2026 19:57:58 GMT

### Minor changes

- Add @rivus/agent-kit/transcript/usage: scanUsage, decodeUsage and listUsageSources stream resumable UsageRecords for Claude Code, Codex, Gemini CLI, Grok, opencode and Pi, with noCacheInputTokens, toAiSdkUsage, toOtelAttributes and addUsage; the entry imports nothing. Claude Code requests behind a gateway without request ids now count, keyed by message id, and keep their largest usage.
- Add the /harness/events entry: readHookEvent, reduceLifecycle and the hook dialects of Claude Code, Codex, Cursor, Gemini CLI, Grok, opencode and Pi; add the Cursor identity to /catalog and hookDialectConformance to /testing
- Add the Effect entries /platform/effect (PlatformService) and /node/effect (NodePlatformLive). effect 4.0.1 is an optional peer that only these entries need.
- Add /discovery: detectAgents reports for each of 27 coding agents (agent-finder's 26, with facts corrected against upstream sources, plus Grok) whether it is runnable, found, missing or unknown, with evidence, version, login state and the checks that failed. Login state is read from credential files and variables by default; authProbe: "commands" also runs the agents' status commands, and versionProbe: false skips the version probes. Catalog gains identities for the 21 new agents, with home rules only for the nine whose home upstream documents, so resolveHome now takes CodingAgentIdWithHome. /testing gains probeRecipeConformance and scripted commands for createMemoryPlatform.

## 0.1.0
Wed, 07 Oct 2026 13:02:04 GMT

### Minor changes

- First release: the agent catalog (ids, aliases and home rules for six coding agents, Result, AgentKitError), the Platform port and its Node implementation, session listing and transcripts for Claude Code, Codex and Grok, and testing utilities (in-memory platform, session adapter conformance suite).

