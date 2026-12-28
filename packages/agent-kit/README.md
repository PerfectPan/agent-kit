# @rivus/agent-kit

Building blocks for applications that work with third-party coding agents such as Claude Code, Codex and Grok. The
kit knows each agent's id and home directory, lists its sessions, and reads their logs into one transcript model
with one usage convention. Files, processes and the environment come from a `Platform` object that the caller
passes in, so the reading code also runs in a browser.

Status: 0.x. A minor release may contain breaking changes.

## Install

```bash
npm install @rivus/agent-kit
```

ESM only, no side effects, Node.js 22.13 or later. Every entry except `/node`, `/node/effect` and `/testing` also
bundles for browsers. Effect entries need the host to install a single copy of `effect` satisfying
`peerDependencies.effect`; read it with `npm view @rivus/agent-kit peerDependencies.effect`. Plain entries do not
load this optional peer. The entry table's **Runs in** column marks entries that need it with "with `effect`".
The entry table describes the source API. Verify the exports of the npm version you select before adoption; see
[Adopting agent-kit](https://github.com/PerfectPan/agent-kit/blob/main/docs/development/adoption.md) for migration checks and rollback.

## Entries

| Entry                               | Main exports                                                                                                                    | Runs in                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `@rivus/agent-kit/acp`              | `connectAgent`, `probeAgent`, `agentEnv`, `SessionBindingStore` and its Layers                                                  | with `effect` and a platform that spawns |
| `@rivus/agent-kit/providers`        | `Provider`, `builtinProviders`                                                                                                  | anywhere                                 |
| `@rivus/agent-kit/catalog`          | `isBuiltinCodingAgentId`, `Result`, `ok`, `err`, `AgentKitError`, `isAgentKitError`                                             | anywhere                                 |
| `@rivus/agent-kit/cost`             | `createPricing`, `summarize`, `priceRecord`, `Pricing`                                                                          | anywhere, no imports                     |
| `@rivus/agent-kit/cost/prices`      | `litellmPrices`, `litellmPricesVersion`: a LiteLLM price snapshot                                                               | anywhere, no imports                     |
| `@rivus/agent-kit/discovery`        | `detectAgents`, `versionFromOutput`, `ProbeRecipe`                                                                              | anywhere, with a platform                |
| `@rivus/agent-kit/harness`          | Effect: `planInstall`, `applyInstall`, `verify`, `uninstall`, `inventory`, `doctor`, `discardPlan`, `HarnessLive` and its ports | anywhere, with `effect` and a platform   |
| `@rivus/agent-kit/harness/events`   | `readHookEvent`, `builtinHookDialects`, `LifecycleEvent`                                                                        | anywhere, no imports                     |
| `@rivus/agent-kit/platform`         | `Platform` (type only)                                                                                                          | anywhere                                 |
| `@rivus/agent-kit/quota`            | `readQuota`, `builtinQuotaProviders`, `QuotaReading`, `QuotaWindow`, `QuotaBalance`, `QuotaError`                               | anywhere, with a platform                |
| `@rivus/agent-kit/redact`           | `redact`, `redactText`: hide home path spellings and secret-shaped strings                                                      | anywhere, no imports                     |
| `@rivus/agent-kit/node`             | `createNodePlatform`                                                                                                            | Node                                     |
| `@rivus/agent-kit/platform/effect`  | `PlatformService`: the `Platform` as an Effect service                                                                          | anywhere, with `effect`                  |
| `@rivus/agent-kit/node/effect`      | `NodePlatformLive`: a Layer that provides `PlatformService` with `createNodePlatform()`                                         | Node, with `effect`                      |
| `@rivus/agent-kit/sessions`         | `listSessions`, `sessionAdapterHome`, `isSessionHead`, `SessionAdapter`                                                         | anywhere, with a platform                |
| `@rivus/agent-kit/transcript`       | `loadTranscript`, `summarizeSession`, `Transcript`, `TranscriptEvent`                                                           | anywhere, with a platform                |
| `@rivus/agent-kit/transcript/usage` | `scanUsage`, `isUsageRecord`, `noCacheInputTokens`, `tokensPerSecond`, `pairedTokensPerSecond`, `UsageRecord`                   | anywhere, with a platform; no imports    |
| `@rivus/agent-kit/testing`          | `createMemoryPlatform`, `sessionAdapterConformance`, `hookDialectConformance`, `probeRecipeConformance`                         | Node                                     |
| `@rivus/agent-kit/testing/effect`   | `aggregateRepositoryConformance`: the conformance cases every aggregate repository passes                                       | anywhere, with `effect`                  |

`builtinProviders` from `/providers` exposes each agent's `identity`, `discovery`, `install`, `sessions`,
`usage` and `acp` services when supported. Select a descriptor by `id`, then check the optional service before use.
`builtinQuotaProviders` from `/quota` exposes the built-in subscription and balance readers (`agy`, `codex`, `deepseek`,
`zhipu`).
The ordinary entries share these service objects. Hook commands keep using `builtinHookDialects` from
`/harness/events`, whose isolated build imports nothing and owns separate hook objects.
`/catalog` retains `AgentKitError` and `isAgentKitError` so callers can recognize errors from shell functions.

## Built-in support

| Agent                          | discovery | hooks | install | sessions | usage | acp |
| :----------------------------- | :-------: | :---: | :-----: | :------: | :---: | :-: |
| Antigravity CLI (`agy`)        |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Amp (`amp`)                    |     ✓     |   ✓   |    ✓    |    —     |   —   |  —  |
| Auggie CLI (`auggie`)          |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Claude Code (`claude-code`)    |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Cline CLI (`cline`)            |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Codex (`codex`)                |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| GitHub Copilot CLI (`copilot`) |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Cursor (`cursor`)              |     ✓     |   ✓   |    ✓    |    —     |   —   |  ✓  |
| DimCode (`dim`)                |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Factory Droid (`droid`)        |     ✓     |   ✓   |    ✓    |    —     |   —   |  ✓  |
| DeepSeek Harness (`dsh`)       |     ✓     |   —   |    ◐    |    ✓     |   ✓   |  ✓  |
| Gemini CLI (`gemini-cli`)      |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Goose (`goose`)                |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Grok Build (`grok`)            |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Kilo CLI (`kilo`)              |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Kimi Code (`kimi`)             |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| opencode (`opencode`)          |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Pi (`pi`)                      |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Qoder CLI (`qoder`)            |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| Qwen Code (`qwen-code`)        |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |
| ZCode (`zcode`)                |     ✓     |   ✓   |    ✓    |    ✓     |   ✓   |  ✓  |

Every built-in provider also ships `identity`. `✓` supported · `◐` partial · `—` not supported:

- **Cline CLI**: native file hooks, shared skills, ACP and version-1 local session snapshots are supported. Usage preserves input, cache and cost; upstream omits reasoning counts needed for inclusive output totals, and imported-history accounting is unsupported; see the [provider README](../providers/cline/README.md).
- **Auggie CLI**: version-3 `sessions-v2` transcripts and persisted usage are supported. Fork accounting requires the parent file; subagent aggregates lack cache reads, model and cost. See the provider README for upstream limits.
- **Kilo CLI**: local SQLite sessions and token usage, native plugin hooks, shared skills and `kilo acp` are supported. See the Kilo provider README for verified storage generations and limitations.
- **Amp**: hooks require the native plugin API (current CLI); sessions and usage have no verified local storage readers. No native ACP server is verified; the official `@ampcode/sdk` execution stream is not ACP.
- **Factory Droid (`droid`)**: persisted transcript schemas and per-request usage/cache/deduplication semantics are unverified; sessions and usage remain unavailable.
- **Cursor**: the Grok Build desktop app (Cursor's IDE, Agents Window) with its `~/.cursor` home and plugin hooks; session storage has no supported reader and usage storage no supported decoder. Its CLI (`cursor-agent`) is legacy and converges into the Grok Build CLI that `grok` models.
- **DeepSeek Harness (`dsh`)**: no supported hook dialect; `install` supports skills only (no command-hook strategies).
- **Goose (`goose`)**: native Open Plugins hooks, shared skills, SQLite sessions and usage ledger, and `goose acp`. The readers target the verified v1.61.1 schema; historical counters without ledger entries are not billed. See the [provider README](../providers/goose/README.md).
- **Qwen Code (`qwen-code`)**: stable 0.29.1 ChatRecord transcripts and version-1 token ledger; private Managed session storage and 1.0 Preview are unsupported. Runtime directory overrides require explicit `homes`. Cache-write and raw usage provenance are unavailable; stored counters can include upstream defaults or estimates.

## Usage

```ts
import { createNodePlatform } from "@rivus/agent-kit/node";
import { isSessionHead, listSessions } from "@rivus/agent-kit/sessions";
import { loadTranscript } from "@rivus/agent-kit/transcript";

const platform = createNodePlatform();

for await (const item of listSessions(platform, { agents: ["claude-code", "codex", "grok"] })) {
  if (!isSessionHead(item)) {
    console.warn(`cannot list ${item.ref.path}: ${item.error._tag}`);
    continue;
  }
  const result = await loadTranscript(platform, item.ref);
  if (!result.ok) {
    console.warn(`cannot read ${item.ref.path}: ${result.error._tag}`);
    continue;
  }
  const { events } = result.value;
  const toolCalls = events.filter((event) => event.kind === "tool_call").length;
  console.log(item.ref.agent, item.title ?? item.ref.path, `${events.length} events, ${toolCalls} tool calls`);
}
```

`listSessions` reads only the head and tail of each file. `loadTranscript` reads every file of one session and
returns its ordered `events`, its subagent lanes (`agents`) and the records it skipped. For consumers that follow a
growing session, `loadTranscriptIncremental(platform, target, { from })` advances from an opaque `TranscriptCursor`
and returns either `{ kind: "append", events, session, capabilities, agents, skipped, cursor }` (reading only newly
appended bytes or frames on Claude Code, Codex and DeepSeek Harness) or `{ kind: "reset", transcript, cursor }`
whenever earlier events changed (such as compaction shadowing, retroactive request placement, or out-of-order
subagents), the source was truncated or rewritten, the cursor is stale/mismatched, or the adapter has no incremental
support; `applyTranscriptUpdate(current, update)` folds either result onto the caller's `Transcript` with strict
equivalence to `loadTranscript`. `summarizeSession` reads the agent's bounded summarize pass where it has one and
folds the loaded transcript otherwise, with the same numbers either way; the pass's memory grows with the session's
requests, lanes and tool calls, not with the file's bytes. It takes `prompts: { limit, maxChars }` to return the
main lane's user prompts in the same read: a record's prompt text joins its own text blocks — not the text the host
adds beside them, and an image block is the user's own — each trimmed, with a blank line between blocks; a record
whose blocks are all host-added text is injected and counts no turn, one whose own text is only whitespace counts a
turn without a prompt; the first `limit` records in transcript order, each capped at `maxChars`. Caps that are not
whole numbers in range throw an `AgentKitError` with `code: "invalid-prompts"`. With `requestUsage: true` it also
returns `requestUsage`, each request's billed fields (`SessionRequestUsage`) in transcript order, equal to those of
the loaded transcript's `request` events, so a host prices a session it only summarized request by request, as it
prices the loaded transcript. The summary's `tokensPerSecond` (Beta) is the output tokens per second of the requests that
pair `outputTokens` with a request-level `durationMs > 0`: their paired output tokens over their paired milliseconds,
so a slow request weighs by its own duration, never a mean of rates. It is absent when the agent logs no request
durations (Claude Code, Codex, Gemini CLI, …), when no request pairs, or when a turn's or session's wall clock is the
only duration the log has. `requestUsage` carries each request's `durationMs` beside its billed fields. Qwen Code's
session log records each response's duration, so its summaries rate its requests, while its usage records, read from
the billing table, carry none and `/cost` summaries give them no rate.

An event's `kind` types its
`payload`: after `event.kind === "tool_call"`, `event.payload` is a `TranscriptEventPayloads["tool_call"]`, and a field an agent adds
beyond its kind's payload type reads as `unknown`. Events reference each other through `agentId`, `parentId`,
`requestId`, `payload.callId` and `shadowedBy`. Usage follows OTel GenAI and the AI
SDK: `inputTokens` includes cache reads and writes, `outputTokens` includes reasoning, and a count the log does not
record is absent, not 0. `scanUsage` with a kept state yields only what was written since, so a caller that keeps a
state also keeps its own totals beside it, uses one state per window with the same `since`, and runs its scans one
at a time: two concurrent scans from one state both yield the new records.

### Hook events

`/harness/events` is for hook processes: it is synchronous, does no IO and imports no npm package or Node built-in.

```ts
import { readFileSync } from "node:fs";

import { readHookEvent } from "@rivus/agent-kit/harness/events";

// In a hook command registered for Claude Code; the payload is the JSON the agent wrote to stdin.
const event = readHookEvent("claude-code", JSON.parse(readFileSync(0, "utf8")), process.env);
// { agent: "claude-code", phase: "start", scope: "turn", nativeEvent: "UserPromptSubmit", sessionId, cwd, turnId }
```

`agent` is the agent that really ran the hook: Grok and Cursor also run the hooks in Claude Code's settings, and Grok
also loads Cursor's `hooks.json`, running only its matcher-group entries on 1.0.92. `phase`
is `start`, `activity`, `blocked`, `finish` or `unknown`, with `scope`, `outcome` and `blocker` where the agent says
more; a payload or event the dialect does not know reads as `unknown` instead of throwing. Tool arguments are never
copied, only the tool's name and call id. `terminal` names the herdr, cmux, Superset or tmux pane the hook ran in.
Register observation hooks only on events that are not permission gates, or return the allow response the event's
output rules record; an observer prints the event's `passThrough` — the dialect's unless that event's `output`
overrides it, as Cursor's `beforeSubmitPrompt` printing `{"continue":true}` — and must not silently block a gate.
Each gate's `output` rules decide what its exit codes and stdout do — Cursor's gates block on output the event
cannot read, and what empty output does there is undocumented.
`builtinHookDialects` holds each agent's hook facts: event names, the timeout unit, which events are permission
gates and what an observing hook should print.

### Harness injection

`/harness` installs what an application wants into the agents (hooks and skills for now) and removes it again. It
plans first and changes agent targets only when the plan is applied; an `InstallPlan` is a handle that cannot be
constructed or serialized, `applyInstall` takes only a plan `planInstall` returned and dies with an `AgentKitError`
whose `code` is `"unknown-plan"` otherwise, so a restart re-plans. Every target change is recorded in a ledger
under `$XDG_STATE_HOME/agent-kit/harness` while an SQLite lock is held, so a crash is recovered by probing, not replayed.

```ts
import { applyInstall, HarnessLive, planInstall, uninstall } from "@rivus/agent-kit/harness";
import { NodePlatformLive } from "@rivus/agent-kit/node/effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const bundle = {
  owner: "my-app",
  version: "1.2.0",
  digest: "…",
  // `{agent}` becomes each agent's id; keep the command stable, agents that review hooks ask again when it changes.
  artifacts: [
    {
      type: "hooks",
      command: "/usr/local/bin/my-app-hook {agent}",
      events: { "claude-code": ["Stop"], codex: ["Stop"] }
    }
  ],
  legacyMarkers: ["my-app hook"] // what older versions registered without a ledger is replaced, not duplicated
} as const;

const program = Effect.gen(function* () {
  const plan = yield* planInstall(bundle, { agents: ["claude-code", "codex"] });
  // plan.changes: each file's text before and after; plan.commands; plan.expectedTrustPrompts; plan.notes;
  // plan.droppedHooks. A PlanConflict names, per conflict, the choices that resolve it ("force", "adopt", "backup").
  return yield* applyInstall(plan);
});
await Effect.runPromiseExit(program.pipe(Effect.provide(HarnessLive.pipe(Layer.provideMerge(NodePlatformLive)))));
// Later: uninstall("my-app") removes only what the ledger records, keeps files the user changed, and removes
// the empty directories the install recorded as created once their last owner leaves.
```

Claude Code gets a skills-dir plugin, Codex a plugin (through `codex plugin`, or `config.toml` hook groups when
`codex` is not on `PATH`), Gemini CLI an extension, Grok a file in `~/.grok/hooks`, Cursor (the Grok Build desktop
app) a local plugin that the Grok Build TUI does not read, and opencode and Pi a bridge that forwards their events
to the command. ZCode gets an owner-specific plugin under
`~/.agents/agent-kit/zcode`, registered in the fixed `~/.zcode/cli/config.json` `plugins.dirs`; it does not change
plugin or hook switches. This plugin can also activate existing user hook events that are not explicitly disabled.

Events the dialect reads as ending something (phase
`finish`: opencode `session.idle`, `session.error`, `session.deleted` and `session.status` at idle; Pi `agent_end`,
`agent_settled` and `session_shutdown`) reach the command before the next event does: the bridge hands them to the
command and waits for it to exit, at most 5 s. A send that fails or
times out still does not throw into the agent, and the other events are forwarded without waiting for their own
command. At the timeout the bridge ends the finish command's whole process tree, the shell and every process it
started, on every platform, so a longer finish hook is cut off even when it leaves a child behind. opencode does not
await a plugin's event hooks, so there the bridge itself holds back the events that follow a finish until its command
has exited or been cut off, and an activity event forwarded in the same tick just before a finish can still reach the
command after it; a tool hook, which opencode awaits on the tool's own path, only queues its send, so a running finish
command does not hold a tool call up. The opencode
bridge forwards each bus event as opencode
sent it, plus the plugin's `directory`, and a tool hook as `{ type, properties, directory }`. When an event such as
`file.edited` names no session, it adds `currentSessionId`: the session of the latest event that plugin instance saw
name one, forwarded or not, until that session is deleted. With several sessions in one directory, that is the latest
one's. A payload that throws while it is read does not reject the plugin callback. `readHookEvent` reads
`currentSessionId` after opencode's own session paths, so an event that names a session keeps that id. An event fires
once even in agents that also run Claude Code's settings hooks.
Shared files keep their comments and formatting; nothing is written through a symlink or into a file chezmoi manages.
Concurrent edits by tools that do not take the ledger lock can be lost without a trace. A plan handle cannot be
serialized and applied by a later process: re-plan after a restart, or after `PlanStale` or `TargetChanged`. Planning
may settle an earlier holder's pending operations under the ledger lock, `verify` may acknowledge a ledger that is
behind the disk, and `doctor`'s lock check may create lock files in the harness state directory; none of these
rewrite agent targets.

### Usage records

Home rules check `envVar`, then `fallbackEnvVars` in order, then `defaultPath`. Blank variables are skipped; tilde expansion and `envSubpath` apply to the selected override.

`/transcript/usage` decodes token usage without building transcripts, and imports nothing outside the package, so a
host that cannot install dependencies can bundle it alone. `scanUsage` reads every agent's usage under its home and
returns a state to pass to the next scan, which then reads only what was written since:

```ts
import { createNodePlatform } from "@rivus/agent-kit/node";
import { isUsageRecord, scanUsage, type UsageRecord } from "@rivus/agent-kit/transcript/usage";
type UsageScanState = ReturnType<typeof scanUsage>["state"];

const platform = createNodePlatform();
const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
let state: UsageScanState | undefined; // keep it between runs, as JSON
const records: UsageRecord[] = []; // a continued scan yields only new records: keep records with the state

const scan = scanUsage(platform, { since, ...(state ? { state } : {}) });
for await (const item of scan) {
  if (isUsageRecord(item)) {
    records.push(item);
  }
}
state = scan.state;
```

A `UsageRecord` is one model request (`granularity: "request"`), or a turn when the agent logs only turn totals (Grok,
with `modelCalls` and `usageByModel`); it carries the agent's own cost when the log has one (`costUsd`,
`costSource: "agent"`) and a `pricingMultiplier` for Codex's priority tier, which the transcript's Codex `request`
events carry too. A request record whose agent logs the model's own time carries `durationMs` (Beta): opencode, ZCode,
Kilo CLI and Copilot CLI record it per request, dsh reads it from the step's `step/start`, else the first stream chunk,
to the last chunk, and an agent that logs none (Claude Code, Codex, Gemini CLI, …) leaves it absent rather than
estimating it from event timestamps. `tokensPerSecond(outputTokens, durationMs)` is a request's rate,
`outputTokens * 1000 / durationMs`, `undefined` when either count is missing or not finite, the tokens are negative or
the duration is 0 or less; `pairedTokensPerSecond(records)` is the rate over several records or `requestUsage`
entries — the records that pair both counts, summed as output tokens over summed milliseconds — and skips `turn` and
`session` records. A loaded Grok transcript still shows one
`request` per model call when the session's `events.jsonl` and `chat_history.jsonl` name the calls. Those requests
carry no usage of their own: the last call of the turn carries the turn's totals (`granularity: "turn"`), and the scan
reports the same turn record. A request that several files hold (a Claude
Code subagent file that starts with a copy of another's records, an older Gemini CLI chat migrated into a `.jsonl`
file) counts once. Assistant entries Claude Code wrote itself (`model: "<synthetic>"`, with zero usage and no request
behind them) are not model requests and yield no record. Claude Code writes a response as several records, so the
last requests of a session that is still running wait in the state; a scan reports them once their file has been quiet
for 30 minutes. A scan that continues from a state needs `since`: the state keeps a cursor per source (by an identity
that survives Codex archiving) and a short hash of every request counted since then, about 1 MB for a busy month.

For direct source decoding, select a descriptor's `usage` service and call its `sources` and `decode` methods.
Resolve its home with `sessionAdapterHome(usage, { home, env })`; this helper also accepts a usage service:

```ts
import { createNodePlatform } from "@rivus/agent-kit/node";
import { builtinProviders } from "@rivus/agent-kit/providers";
import { sessionAdapterHome } from "@rivus/agent-kit/sessions";

const platform = createNodePlatform();
const usage = builtinProviders.find(({ id }) => id === "codex")?.usage;
if (usage) {
  const { home, env } = platform;
  const agentHome = sessionAdapterHome(usage, { home, env });
  for await (const source of usage.sources(platform, agentHome)) {
    if ("error" in source) {
      throw source.error;
    }
    for await (const item of usage.decode(platform, source)) {
      console.log(item);
    }
  }
}
```

The decoder's cursor continues a source; `scanUsage` manages those cursors for scans across agents.
SQLite stores (opencode, ZCode, DimCode, Goose and Kilo CLI) need `platform.sqlite`; without it a scan yields `SqliteUnavailable`.

### Cost

`/cost` prices usage records with a table you pass in, in USD per million tokens: your own, or the LiteLLM snapshot
from [`/cost/prices`](#cost-prices). It is pure computation and imports nothing.

```ts
import { createPricing, priceRecord, summarize } from "@rivus/agent-kit/cost";
import { createNodePlatform } from "@rivus/agent-kit/node";
import { isUsageRecord, scanUsage, type UsageRecord } from "@rivus/agent-kit/transcript/usage";

const pricing = createPricing(
  { "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 } },
  { fallback: { opus: { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 } } }
);
const start = new Date();
start.setHours(0, 0, 0, 0);
start.setDate(start.getDate() - 6);
const week = { since: start.getTime(), until: Date.now() };
const records: UsageRecord[] = [];
for await (const item of scanUsage(createNodePlatform(), week)) {
  if (isUsageRecord(item)) {
    records.push(item);
  }
}
const { total, groups } = summarize(records, pricing, { window: week, groupBy: ["agent"] });
```

`summarize` prices each record using the amount the agent logged when there is one (Pi, opencode,
Grok), otherwise each count at the model's price (input without cache, cache reads, 5-minute and 1-hour cache writes,
output) times the record's `pricingMultiplier` (2 for Codex's priority tier). A model with a long-context tier prices
a request whose total input — cache reads and writes included — exceeds the tier's threshold whole at the tier's
rates, the way LiteLLM's calculator and ccusage bill it, and a rate the tier lacks at the model's base price; a
request at or below the threshold keeps the base rates, and so does every model without a tier. The tier prices one
request: a `turn` or `session` record, or a part of one, that aggregates several model calls cannot tell how large
any single request's context was and bills at the base rates, unless it counts one call. An override that says
nothing about `longContext` keeps the model's own tier — a full override of the base prices still bills past the
threshold at the table's tier; give `longContext` in the override to replace or drop it. Keys match regardless
of case. A table key names one model: it prices that id, the id followed by a date (`-20250929`, `-2025-08-07` or Vertex AI's
`@20250929`), and either after one `<provider>/` prefix, so `claude-sonnet-4-5` prices `claude-sonnet-4-5-20250929`
and `anthropic/claude-sonnet-4-5`; any other ending names another model, so `gpt-5` prices neither `gpt-5.7` nor
`gpt-5-codex`. `fallback` holds family aliases such as `opus`: an id that no table key matches takes the longest alias
its id contains. `overrides` are your own rules and, unlike table keys, match by substring: an id takes the longest
override key it contains, and that override replaces its prices, also in part, over the table and the fallback. So
`{ opus: … }` reprices both `claude-opus-4-8` and `claude-3-opus`, and `{ "gpt-4o": … }` also reaches `gpt-4o-mini`.
A partial override takes the prices it lacks from the id's price without overrides: over the snapshot,
`{ "gpt-4o": { input: 1 } }` prices `gpt-4o-2024-05-13` at its own output price ($15), not `gpt-4o`'s ($10), and an
id without a price of its own stays unpriced. A model without a price has no cost (`undefined`, not 0), and a
summary's `costUsd` is absent when nothing in it was priced. A Grok turn split by model is priced and grouped per
model. Each group and the total also carry `tokensPerSecond` (Beta), the paired output tokens per second of the
records that are one whole request (`granularity: "request"`, priced as one part) with both `outputTokens` and a
positive `durationMs`; a split record's duration belongs to no part and adds to no group, a turn's or session's
duration counts nowhere, and the total divides its paired sums rather than averaging the groups' rates. It is absent
when nothing paired.

`priceRecord(record, pricing): PricedRecord` prices one record by the same rules, for a host that adds records to
buckets of its own, such as hours. It reads only the record's `PriceableRecord` fields, so a request built from a
transcript's `request` event or a summary's `requestUsage` entry prices the same way. It returns `{ parts }`: one part
per model when the record is split by model
(`usageByModel`), else one part for the whole record. A part has the `model` (absent when the record names none), its
`usage`, its `modelCalls` when it counts them, and its `cost`: `{ costUsd, costSource }`, where `costSource` is
`"agent"` for an amount the agent logged and `"pricing-table"` for one computed from the table. A part that nothing
prices has no `cost`, which is not a cost of 0. The parts' costs, added up per agent and model, are `summarize`'s
groups. A part of a split has only the `modelCalls` of its model's share, never the record's: a share that counts none
gives a part without `modelCalls`, so the parts can add up to fewer calls than `record.modelCalls`. A host that counts
calls per record reads `record.modelCalls` and decides how to divide them among the models.

```ts
for (const record of records) {
  for (const { model, usage, modelCalls, cost } of priceRecord(record, pricing).parts) {
    // Add usage, modelCalls and cost?.costUsd to the bucket of (the hour of record.timestamp, record.agent, model).
  }
  // The parts' modelCalls can add up to less than record.modelCalls, which a host counting calls per record reads.
}
```

### Cost prices

`/cost/prices` is the kit's snapshot of LiteLLM's
[model price list](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json) for the models
the supported agents record. `litellmPrices` is a table for `createPricing`. `litellmPricesVersion` is
`<date>+<commit>+<digest>`: the date (UTC) and commit of LiteLLM's file the snapshot was generated from, then 12 hex
digits digesting the table's content itself. Store it with the costs you compute: it names the table that priced them,
and it changes whenever that table's content changes — under a new LiteLLM commit, or because the snapshot keeps a
field it did not before — so a stored version that differs from the current one says the stored costs may need
recomputing. The entry imports nothing and is kept apart from `/cost`, so a host that
brings its own table does not load this one.

```ts
import { createPricing, summarize } from "@rivus/agent-kit/cost";
import { litellmPrices, litellmPricesVersion } from "@rivus/agent-kit/cost/prices";

const pricing = createPricing(litellmPrices);
const { total } = summarize(records, pricing);
// Keep { costUsd: total.costUsd, pricedWith: litellmPricesVersion } together.
```

The snapshot keeps the chat models of the providers whose own APIs the agents call: Anthropic, OpenAI, Google Gemini,
xAI, DeepSeek, Z.ai, Moonshot and MiniMax. Its keys are LiteLLM's model names without the provider's own prefix
(`grok-4.20`, not `xai/grok-4.20`), because agents record the bare name; the same models routed through clouds and
gateways (`bedrock/…`, `vertex_ai/…`, `openrouter/…`) are left out. Each entry has the input, output, cache write,
one-hour cache write and cache read prices that LiteLLM lists, and, where LiteLLM prices long context on the model,
that tier: the threshold and the rates above it, which [`/cost`](#cost) applies to a request whose total input passes
the threshold. `scripts/update-pricing.ts` regenerates the snapshot,
and [`scripts/lib/litellm-snapshot.ts`](https://github.com/PerfectPan/agent-kit/blob/main/scripts/lib/litellm-snapshot.ts) documents the filter. Every Monday a
workflow opens a pull request when a price the snapshot keeps has changed, and the next release ships it.

Each key names one model, so an id the snapshot has no key for has no price rather than another model's: until the
snapshot has `gpt-5.7`, it is unpriced, not priced as `gpt-5`. A host that wants an estimate for such ids passes
family aliases in `fallback`, at prices it chooses, or prices the ids with `overrides`. Overrides still match by
substring, because the host writes them: a full override keyed `gpt-5` prices `gpt-5.7` and reprices every model the
snapshot names whose id contains `gpt-5`; a partial one reprices those models but leaves `gpt-5.7`, which has no price
of its own to fill it, unpriced.

### Effect

Effect entries return Effects and Layers that read the platform from `PlatformService`. Your application provides it
and runs the program; the kit has no Promise wrapper.

```ts
import * as Effect from "effect/Effect";

import { NodePlatformLive } from "@rivus/agent-kit/node/effect";
import { PlatformService } from "@rivus/agent-kit/platform/effect";

const program = Effect.gen(function* () {
  const platform = yield* PlatformService;
  return platform.home;
});
const exit = await Effect.runPromiseExit(program.pipe(Effect.provide(NodePlatformLive)));
```

For another `env` or `home`, provide `Layer.succeed(PlatformService, createNodePlatform({ env, home }))` instead.

### Driving an agent over ACP

`connectAgent` starts an agent's ACP program with exactly the environment you pass, completes the handshake and
returns a connection that belongs to your Scope; closing the Scope closes its sessions and stops the process.
On Windows the platform still copies the variables libuv requires there, such as `PATH` and `USERPROFILE`, from its
own process into the agent when the environment you pass lacks them.
A session runs one turn at a time, and `prompt` streams the turn: deltas named after AI SDK's stream parts
(`text-delta`, `reasoning-delta`, `tool-input-*`, `tool-output-partial`, `tool-output-available`, `tool-output-error`,
`finish`) and `event` parts carrying the
completed `TranscriptEvent`s. The turn opens with the updates that arrived while no turn ran, so a background
call's result that lands between turns reaches its parts.

```ts
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { agentEnv, connectAgent, MemorySessionBindingStoreLive } from "@rivus/agent-kit/acp";
import { NodePlatformLive } from "@rivus/agent-kit/node/effect";
import { builtinProviders } from "@rivus/agent-kit/providers";

const profile = builtinProviders.find((provider) => provider.id === "claude-code")?.acp;
if (!profile) throw new Error("Claude Code ACP is unavailable");

const turn = Effect.scoped(
  Effect.gen(function* () {
    const connection = yield* connectAgent("claude-code", {
      cwd: "/work/project",
      // Only the variables the agent reads; nothing is inherited. On Windows, libuv adds the ones it requires, such as PATH.
      env: agentEnv(profile, process.env),
      onPermission: (request) => Effect.succeed(askTheUser(request))
    });
    const session = yield* connection.newSession({ sessionKey: "chat:42", systemPrompt: "Be brief." });
    yield* session.prompt([{ type: "text", text: "Summarize README.md" }]).pipe(Stream.runForEach(render));
  })
);
await Effect.runPromiseExit(turn.pipe(Effect.provide(Layer.mergeAll(NodePlatformLive, MemorySessionBindingStoreLive))));
```

Permission requests go to `onPermission`; without it, or without an answer, they are denied. A callback whose
policy answers cancelled returns `{ outcome: "cancelled" }`, which the agent receives as the cancelled outcome
instead of a denial. The agent's stderr
reaches `onStderr` as decoded text arrives, in order, and the tail already attached to errors stays; the callback is
neither awaited nor let to fail the connection. Interrupting a turn's
stream, or `session.cancel()`, sends `session/cancel` and waits for the turn to end within `cancelTimeoutMs` (5 s by
default); when it does not end in time, the session's binding is removed and the connection is closed, which fails its
other sessions with `ConnectionClosed` — `unsettledCancel: "session"` closes only that session instead, with
`session/close` when the agent supports it, and keeps the others running. Stopping the connection's process sends
SIGTERM first and SIGKILL after `killGraceMs` (2 s by default), which a host that terminates on its own schedule
sets shorter; on Windows the first signal ends the agent at once, so it has no time to save its sessions and the
processes it started keep running. `sessionKey` binds a key to the session in
the `SessionBindingStore`
(`MemorySessionBindingStoreLive` or `FileSessionBindingStoreLive(path)`), so a later connection can
`loadSession({ sessionKey })`. A session already open on the connection is returned as is; `session.detach()` forgets it locally instead, so the next `loadSession` re-sends `session/load` — with the MCP servers of that call,
and no `session/close` to an agent that may not allow loading after one. Client file reads and writes are off
unless `fileSystem` turns them on, and then stay
inside the session's directory after links are resolved. `probeAgent` opens one trial session and reports `ready`,
`needs-login` or `unavailable`.

## Errors

- `loadTranscript` and `summarizeSession` resolve to a `Result`: `{ ok: true, value }` or `{ ok: false, error }`, where
  `error._tag` names the failure. `loadTranscript` and `summarizeSession` fail with `SessionNotFound`, `ReadFailed`,
  `UnknownFormatGeneration`, `NoAdapterAccepted` or `CapabilityUnsupported`.
- `detectAgents` resolves to `Installation[]`; a failed probe is recorded in that agent's `problems`.
- `listSessions` yields `{ ref, error }` for a missing root (`RootMissing`), a root that cannot be stat'ed, or can be
  neither listed nor entered (`ReadFailed`, naming the root itself) or an unreadable file or directory below it
  (`ReadFailed`) and goes on with the next one; `scanUsage` yields `{ agent, path, error }` items the same way. An
  adapter that lists directories also reports a root it can enter but not list as the root's `ReadFailed`, and one it
  can list but not enter through one `ReadFailed` item per entry it cannot enter; an adapter that reads a database at
  a known path below the root, as OpenCode, ZCode and DimCode do, lists the sessions of a root it can enter but not
  list as usual and reports one it can list but not enter as the root's own `ReadFailed`.
- When the `signal` option aborts, the call rejects with `signal.reason`.
- `/acp` fails Effects with the same kind of `_tag` errors: `AgentUnavailable` and `HandshakeFailed` from
  `connectAgent`; `AuthRequired`, `AcpTimeout`, `AcpRequestFailed`, `ConnectionClosed`, `BindingNotFound`,
  `LoadUnsupported` and `SessionBindingStoreFailure` from opening sessions; `TurnInProgress`, `SessionClosed` and
  `CancelUnsettled` from turns.
- Programming errors and defects throw. Naming an agent without a session adapter in `listSessions({ agents })`, or
  without a hook dialect in `readHookEvent`, throws an `AgentKitError` with `code: "capability-unsupported"`; test
  for it with `isAgentKitError`. `summarizeSession` throws the same way, with `code: "invalid-prompts"`, for
  `prompts` caps that are not whole numbers in range. `readHookEvent` never throws because of a payload.

## Agents

| Agent              | Id                              | Home: override, default                                                                       |
| ------------------ | ------------------------------- | --------------------------------------------------------------------------------------------- |
| Antigravity CLI    | `agy`                           | `ANTIGRAVITY_GEMINI_DIR` (names the `.gemini` dir), `~/.gemini`                               |
| Amp                | `amp`                           | `$XDG_CONFIG_HOME/amp`, `~/.config/amp` (configuration)                                       |
| Auggie CLI         | `auggie`                        | `AUGGIE_CODING_AGENT_DIR`, then `AUGMENT_CACHE_DIR`, then `~/.augment`                        |
| Claude Code        | `claude-code` (alias `claude`)  | `CLAUDE_CONFIG_DIR`, `~/.claude`                                                              |
| Cline CLI          | `cline`                         | `CLINE_DIR`, `~/.cline` (configuration); `CLINE_DATA_DIR` moves data only                     |
| Codex              | `codex`                         | `CODEX_HOME`, `~/.codex` (archived sessions included)                                         |
| Cursor             | `cursor` (alias `cursor-agent`) | none: `CURSOR_CONFIG_DIR`, `$XDG_CONFIG_HOME/cursor`, `~/.cursor`                             |
| DeepSeek Harness   | `dsh`                           | `DSH_HOME` (expands `~`), `~/.dsh`                                                            |
| DimCode            | `dim`                           | `DIMCODE_HOME` (appends `v2`), `~/.dimcode/v2`                                                |
| Factory Droid      | `droid`                         | `FACTORY_HOME_OVERRIDE` (replaces user home), `~/.factory`                                    |
| Gemini CLI         | `gemini-cli` (alias `gemini`)   | `GEMINI_CLI_HOME` replaces the user's home, `~/.gemini`                                       |
| GitHub Copilot CLI | `copilot`                       | `COPILOT_HOME`, `~/.copilot`                                                                  |
| Qwen Code          | `qwen-code`, `qwen`             | `QWEN_HOME` (expands `~`), `~/.qwen`                                                          |
| Goose              | `goose`                         | `GOOSE_PATH_ROOT/data`; XDG data root on macOS/Linux; `%APPDATA%/Block/goose/data` on Windows |
| Grok Build         | `grok`                          | `GROK_HOME`, `~/.grok`                                                                        |
| Kilo CLI           | `kilo` (alias `kilocode`)       | `$XDG_DATA_HOME/kilo`, `~/.local/share/kilo` (data)                                           |
| Kimi Code          | `kimi`                          | `KIMI_CODE_HOME`, `~/.kimi-code`                                                              |
| opencode           | `opencode`                      | `$XDG_DATA_HOME/opencode`, `~/.local/share/opencode`                                          |
| Pi                 | `pi`                            | `PI_CODING_AGENT_DIR` (expands `~`), `~/.pi/agent`                                            |
| Qoder CLI          | `qoder`                         | `QODER_CONFIG_DIR`, `~/.qoder`                                                                |
| ZCode              | `zcode`                         | `ZCODE_STORAGE_DIR`, `~/.zcode`                                                               |

Every agent in the table except DeepSeek Harness has a hook dialect in `/harness/events`. Every agent in the table except Amp has
an `/acp` launch profile (`agy acp`, `claude-agent-acp`, `codex-acp`, `cline --acp`, `copilot --acp`, `qwen --acp`, `cursor-agent acp` through the
legacy Cursor CLI, `dim acp`, `droid exec --output-format acp`, `dsh --profile acp`, `gemini --experimental-acp`, `goose acp`, `grok agent stdio`,
`kilo acp`, `kimi acp`, `opencode acp`, `pi-acp`, `qodercli --acp`, `zcode-acp-server`); a profile's `warnings` name facts not yet verified
against the upstream program, including whether the ACP forms survive Grok Build 2.0, which documents `grok acp`.
`/transcript/usage` reads the usage of every agent in the table except Amp, Cursor, and Factory Droid.

`cursor` is the Grok Build desktop app (Cursor's IDE, Agents Window): its hook dialect, `~/.cursor` home and plugin
install target are the desktop app's, and its CLI (`cursor-agent`) is legacy, converging into the Grok Build CLI that
`grok` models. The two stay separate agents because their hook vocabularies, install targets and session layouts differ.

Routed functions accept `providers?: readonly Provider[]` (the type and `builtinProviders` come from
`@rivus/agent-kit/providers`). Descriptors merge over built-ins by id and service: `{ id: "codex", hooks: dialect }`
changes only Codex hooks while omitted services and other agents keep their defaults. A custom `identity` supplies
aliases and a fallback home rule;
conflicting aliases or an identity whose id differs from its descriptor are rejected. To display an agent name,
find `builtinProviders.find((provider) => provider.id === id)?.identity?.displayName`. To customize discovery,
select its `discovery` recipe and pass `providers: [{ id, discovery: { ...recipe, auth: {} } }]`.
Option and result types without named consumers remain in signatures; derive them with `Parameters` or
`ReturnType` (and Effect's success/error types for Effect operations).

To read another agent, pass `providers: [{ id: "my-agent", sessions: adapter }]` and check it with `sessionAdapterConformance` from `/testing`.
An adapter's event builder that is generic over the kind takes its payload as `TranscriptEventPayloads[K]`
(exported from `/transcript`) and returns a `TranscriptEventOf<K>`.

`detectAgents(platform)` from `/discovery` reports, for each built-in agent above, whether it is `runnable`,
`found`, `missing` or `unknown`, with the evidence, the version its command printed and the login state. By default
the login state comes only from credential files and environment variables, without running anything and without
returning secret values; `authProbe: "commands"` also runs the agents' own status commands, whose side effects each
recipe lists. Version probes run by default and make an agent `runnable`; `versionProbe: false` runs nothing at all.
Commands run without a shell and with a time limit; a check that fails is reported in `problems`. `builtinProviders` has an identity for each of them, and a
home rule for each one except Cursor.
Configuration evidence comes from agent-owned session stores, application state or credential files. Agent homes
and shared hook/MCP settings, plugins, extensions and skills do not count: installing hooks alone leaves an
agent `missing`.
See [discovery evidence](https://github.com/PerfectPan/agent-kit/blob/main/packages/discovery/README.md) for paths and overrides.

MIT licensed. Source: [PerfectPan/agent-kit](https://github.com/PerfectPan/agent-kit).
