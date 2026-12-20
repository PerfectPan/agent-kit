import process from "node:process";

/**
 * One seeded session per built-in session adapter: a repository-relative fixture and where the agent keeps it
 * under its home. The consumer fails when `builtinProviders` has a session adapter this list lacks.
 */
export const SEEDS: readonly { agent: string; fixture: string; target: string }[] = [
  { agent: "cline", fixture: "packages/providers/cline/test/fixtures/sessions", target: ".cline/data/sessions" },
  {
    agent: "kilo",
    fixture: "packages/providers/kilo/test/fixtures/usage",
    target: ".local/share/kilo"
  },
  {
    agent: "auggie",
    fixture: "packages/providers/auggie/test/fixtures/sessions-v2",
    target: ".augment/sessions-v2"
  },
  {
    agent: "goose",
    fixture: "packages/providers/goose/test/fixtures/usage",
    target: process.platform === "win32" ? "AppData/Roaming/Block/goose/data" : ".local/share/goose"
  },
  {
    agent: "claude-code",
    fixture: "packages/providers/claude-code/test/fixtures/sessions/conformance/subagent",
    target: ".claude/projects/smoke"
  },
  {
    agent: "codex",
    fixture: "packages/providers/codex/test/fixtures/sessions/conformance/rollout-plain.jsonl",
    target: ".codex/sessions/2026/01/01/rollout-plain.jsonl"
  },
  {
    agent: "grok",
    fixture: "packages/providers/grok/test/fixtures/sessions/conformance/plain",
    target: ".grok/sessions/%2Fu%2Fme%2Fwork/smoke-session"
  },
  {
    agent: "pi",
    fixture: "packages/providers/pi/test/fixtures/sessions/conformance/plain",
    target: ".pi/agent/sessions/plain"
  },
  {
    agent: "dsh",
    fixture: "packages/providers/dsh/test/fixtures/sessions/conformance/plain",
    target: ".dsh/sessions/plain"
  },
  {
    agent: "opencode",
    fixture: "packages/providers/opencode/test/fixtures/sessions/conformance/opencode.db",
    target: ".local/share/opencode/opencode.db"
  },
  {
    agent: "zcode",
    fixture: "packages/providers/zcode/test/fixtures/sessions/conformance/db.sqlite",
    target: ".zcode/cli/db/db.sqlite"
  },
  {
    agent: "kimi",
    fixture: "packages/providers/kimi/test/fixtures/sessions/wd_demo_111111111111/session_demo-1",
    target: ".kimi-code/sessions/wd_demo_111111111111/session_demo-1"
  },
  {
    agent: "dim",
    fixture: "packages/providers/dim/test/fixtures/usage",
    target: ".dimcode/v2"
  },
  {
    agent: "gemini-cli",
    fixture: "packages/providers/gemini-cli/test/fixtures/sessions/conformance/plain",
    target: ".gemini/tmp/smokeproject/chats"
  },
  {
    agent: "agy",
    fixture: "packages/providers/agy/test/fixtures/antigravity-cli/brain/conv-1",
    target: ".gemini/antigravity-cli/brain/conv-1"
  },
  {
    agent: "qoder",
    fixture: "packages/providers/qoder/test/fixtures/projects/-u-me-work/s-1.jsonl",
    target: ".qoder/projects/-u-me-work/s-1.jsonl"
  },
  {
    agent: "qwen-code",
    fixture: "packages/providers/qwen-code/test/fixtures",
    target: ".qwen"
  },
  {
    agent: "copilot",
    fixture: "packages/providers/copilot/test/fixtures/session-state/sess-1",
    target: ".copilot/session-state/sess-1"
  }
];

/** A stand-in `codex` for `/discovery`: it prints a version and reports that nobody is logged in. */
export const FAKE_CODEX = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex-cli 9.9.9"; exit 0; fi
if [ "$1 $2" = "login status" ]; then echo "Not logged in" >&2; exit 1; fi
exit 2
`;

export const ROOT_FILES = new Set(["package.json", "README.md", "LICENSE"]);

/** The entries that import the optional `effect` peer, as in check-dist.ts; a stale list fails one of the consumers. */
export const EFFECT_ENTRIES = new Set(["./acp", "./harness", "./node/effect", "./platform/effect", "./testing/effect"]);

/** What a companion package adds to a consumer: imports at the top, statements after the shell's checks. */
interface ConsumerCode {
  readonly imports: string;
  readonly body: string;
}

export interface Companion {
  /** Its Effect entries, as in its own check-dist.ts. */
  readonly effectEntries: ReadonlySet<string>;
  /** Code for the consumer without effect, which has `platform` (on the temporary home) and `work` in scope. */
  plain(): ConsumerCode;
  /** Code for the consumer with effect, which has `work` in scope. */
  effect(): ConsumerCode;
}

/**
 * The other packages of the shell's `fixed` group in `.changeset/config.json`, released and installed together
 * with it. The smoke test fails when the group has a package this table lacks.
 */
export const COMPANIONS: Readonly<Record<string, Companion>> = {
  "@rivus/agent-kit-collab": {
    effectEntries: new Set(["./lanes", "./lease"]),
    plain: () => ({
      imports: `import { acquireProcessLock, isProcessLockHeld } from "@rivus/agent-kit-collab/process-lock";`,
      body: `const lockPath = join(work, "smoke.lock");
assert.equal(await isProcessLockHeld(platform, lockPath), false, "isProcessLockHeld found a missing lock held");
const lock = await acquireProcessLock(platform, lockPath);
assert.ok(lock.ok, "acquireProcessLock refused a free lock");
assert.equal(await isProcessLockHeld(platform, lockPath), true, "isProcessLockHeld missed a held lock");
const again = await acquireProcessLock(platform, lockPath);
assert.equal(again.ok ? "acquired twice" : again.error._tag, "ProcessLockHeld");
await lock.value.release();
assert.equal(await isProcessLockHeld(platform, lockPath), false, "isProcessLockHeld found a released lock held");
console.log(\`process lock: \${lock.value.mechanism}\`);`
    }),
    effect: () => ({
      imports: `import { createLanes } from "@rivus/agent-kit-collab/lanes";
import { createLeaseManager, sqliteLeaseRepository } from "@rivus/agent-kit-collab/lease";`,
      body: `const leaseProgram = Effect.gen(function* () {
  const leases = yield* createLeaseManager({ ttlMs: 2000, heartbeatMs: 500 });
  const fenced = yield* Effect.scoped(
    Effect.flatMap(leases.acquire("smoke"), (lease) => lease.runFenced((token) => Effect.succeed(token.generation)))
  );
  const again = yield* Effect.scoped(Effect.map(leases.acquire("smoke"), (lease) => lease.token.generation));
  return [fenced, again];
});
const leaseLive = sqliteLeaseRepository({ path: join(work, "leases.db") }).pipe(Layer.provideMerge(NodePlatformLive));
const leaseExit = await Effect.runPromiseExit(leaseProgram.pipe(Effect.provide(leaseLive)));
if (!Exit.isSuccess(leaseExit)) {
  assert.fail(\`the lease program failed: \${Cause.pretty(leaseExit.cause)}\`);
}
assert.deepEqual(leaseExit.value, [1, 2]);
console.log("lease generations 1, 2");

const served: string[] = [];
const lanesProgram = Effect.scoped(
  Effect.gen(function* () {
    const lanes = yield* createLanes({
      maxConcurrent: 1,
      maxQueued: 1,
      activate: (key) => Effect.sync(() => served.push(key))
    });
    const wakes = [yield* lanes.wake("a"), yield* lanes.wake("a"), yield* lanes.wake("b")];
    while ((yield* lanes.status).lanes.length > 0) {
      yield* Effect.sleep(5);
    }
    return wakes;
  })
);
const lanesExit = await Effect.runPromiseExit(lanesProgram);
if (!Exit.isSuccess(lanesExit)) {
  assert.fail(\`the lanes program failed: \${Cause.pretty(lanesExit.cause)}\`);
}
assert.deepEqual(lanesExit.value, ["started", "coalesced", "queued"]);
assert.deepEqual(served, ["a", "b", "a"]);
console.log(\`lanes served \${served.join(", ")}\`);`
    })
  }
};

export interface Manifest {
  name: string;
  version: string;
  exports: Record<string, unknown>;
  peerDependencies: { effect: string };
}

export interface ReleasePackage {
  readonly folder: string;
  readonly manifest: Manifest;
  readonly effectEntries: ReadonlySet<string>;
  readonly companion: Companion | undefined;
}
