# Amp provider

- Status: active
- Owner: unconfirmed
- Issue: https://github.com/PerfectPan/agent-kit/issues/265

## Scope and evidence

Add the private Amp provider using the existing service interfaces and shell tables. The authorized delivery is
local commits only. The current official CLI and plugin declarations verify discovery, lifecycle events and local
plugin/skill loading; the installed legacy CLI only verifies discovery. Keep exact versions and upstream references
in the [provider README](../../packages/providers/amp/README.md).

## Decisions

- Identity uses the XDG configuration root. Discovery checks the executable and version, and observes only
  `AMP_API_KEY` presence for authentication. Installer-created settings, plugins and skills are not installation
  evidence. Saved credentials are never read and their validity is not inferred from a file's existence.
- Hooks use the native plugin API with an owner-specific local bridge. Each registered callback forwards a JSON
  envelope to the bundle command, awaits bounded completion, and fails open. Tool-call callbacks always allow the
  original tool call; command output cannot change permissions or tool results.
- The installer writes only the owned plugin file and skill directories. Existing settings and unrelated plugins
  remain intact. The harness ledger supplies conflict detection, verification and uninstall behavior.
- Sessions and usage remain absent: remote thread exports and SDK streams do not verify a discoverable local
  storage format or incremental usage semantics. ACP remains absent: neither the verified CLI nor official SDK
  documents a native ACP server. An SDK driver would need a separately designed public entry.

## Validation and rollout

Cover executable/auth false positives, legacy/current version output, malformed hooks, outcomes, plugin failure
and timeout handling, and install/uninstall preservation. Run provider and shared conformance tests, the full
`pnpm run check`, and `pnpm --filter website run build` after `pnpm install`. Verify a signed local commit and leave
the branch unpushed. No authenticated model request or private transcript is needed.

Rollback removes the additive provider registrations; installed artifacts are removed through the ordinary
harness uninstall flow. Retire this plan in the eventual delivery PR according to [the documentation
guide](../AGENTS.md#4-retiring-a-plan), retaining upstream facts in the provider README and behavior in tests.
