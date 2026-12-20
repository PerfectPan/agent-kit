import { SEEDS, type Manifest, type ReleasePackage } from "./smoke-consumer-fixtures.ts";

/** Every `<package>/<subpath>` of the release set whose entry does, or does not, import effect. */
function entrySpecifiers(packages: readonly ReleasePackage[], effect: boolean): string[] {
  return packages.flatMap(({ manifest, effectEntries }) =>
    Object.keys(manifest.exports)
      .filter((subpath) => subpath !== "./package.json" && effectEntries.has(subpath) === effect)
      .map((subpath) => `${manifest.name}/${subpath.slice(2)}`)
  );
}

export function shellOnly(): never {
  throw new Error("the release set is empty");
}

/**
 * A consumer module that imports every plain entry of the release set, lists and reads the seeded sessions through
 * Node, detects the fake `codex` in `bin`, and runs the companions' plain checks.
 */
export function consumerSource(packages: readonly ReleasePackage[], home: string, work: string, bin: string): string {
  const [{ manifest } = shellOnly()] = packages;
  const specifiers = entrySpecifiers(packages, false);
  const namespaces = specifiers.map((specifier, index) => `import * as entry${index} from "${specifier}";`);
  const entries = specifiers.map((specifier, index) => `  ${JSON.stringify(specifier)}: entry${index},`);
  const companions = packages.flatMap(({ companion }) => (companion === undefined ? [] : [companion.plain()]));
  return `import assert from "node:assert/strict";
import { join } from "node:path";

${namespaces.join("\n")}
import { createPricing, summarize } from "${manifest.name}/cost";
import { createNodePlatform } from "${manifest.name}/node";
import type { Platform } from "${manifest.name}/platform";
import { detectAgents } from "${manifest.name}/discovery";
import { isSessionHead, listSessions, type SessionHead } from "${manifest.name}/sessions";
import {
  loadTranscript,
  type SourcePointer,
  type TranscriptEventKind,
  type TranscriptEventOf,
  type TranscriptEventPayloads
} from "${manifest.name}/transcript";
import { isUsageRecord, scanUsage, type UsageRecord } from "${manifest.name}/transcript/usage";
import { builtinProviders } from "${manifest.name}/providers";
type Usage = UsageRecord["usage"];
${companions.map((code) => code.imports).join("\n")}

const work = ${JSON.stringify(work)};
const entries: Record<string, object> = {
${entries.join("\n")}
};
for (const [specifier, namespace] of Object.entries(entries)) {
  assert.equal(Object.keys(namespace).length === 0, specifier === "${manifest.name}/platform", \`\${specifier} runtime exports\`);
}

// A third-party SessionAdapter builds its events with a function generic over the kind, as the kit's adapters do.
function eventOf<K extends TranscriptEventKind>(
  kind: K,
  payload: TranscriptEventPayloads[K],
  source: SourcePointer
): TranscriptEventOf<K> {
  return { id: \`\${source.file}:\${source.line}\`, seq: 0, ts: 1, kind, payload, source };
}
const built = eventOf("tool_call", { callId: "c1", name: "Read" }, { file: "s.jsonl", offset: 0, length: 2, line: 1 });
assert.equal(built.payload.name, "Read");


const auggie = builtinProviders.find((provider) => provider.id === "auggie");
assert.equal(auggie?.identity?.displayName, "Auggie CLI");
assert.deepEqual(auggie?.acp?.args, ["--acp"]);
assert.ok(auggie?.discovery && auggie.hooks && auggie.install && auggie.sessions && auggie.usage);

const droid = builtinProviders.find((provider) => provider.id === "droid");
assert.equal(droid?.identity?.displayName, "Factory Droid");
assert.deepEqual(droid?.acp?.args, ["exec", "--output-format", "acp"]);
assert.ok(droid?.discovery && droid.hooks && droid.install);
assert.equal(droid.sessions, undefined, "unverified persisted Droid sessions must stay unavailable");
assert.equal(droid.usage, undefined, "unverified persisted Droid usage must stay unavailable");

const seeded: readonly string[] = ${JSON.stringify(SEEDS.map((seed) => seed.agent))};
assert.deepEqual(
  builtinProviders.filter((provider) => provider.sessions !== undefined).map((provider) => provider.id).toSorted(),
  seeded.toSorted(),
  "every built-in session adapter needs a row in SEEDS of smoke-consumer.ts"
);

// An empty env keeps the caller's CLAUDE_CONFIG_DIR, CODEX_HOME and the like from pointing at real agent homes.
const platform: Platform = createNodePlatform({ home: ${JSON.stringify(home)}, env: {} });
// Prices for the seeded sessions' models; Grok's session carries the cost Grok logged.
const pricing = createPricing({
  "claude-test": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
  "gpt-test": { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 1.25 },
  "test-model": { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 },
  "gemini-test": { input: 2, output: 8, cacheRead: 0.2, cacheWrite: 2, cacheWrite1h: 4 },
  // The DimCode fixture's ledger names the models its runs used.
  "glm-4.6": { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 },
  "deepseek-chat": { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 },
  // The Kimi fixture's records name the temporary in-memory provider the environment synthesizes.
  "__kimi_env_model__": { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 }
});
for (const agent of seeded) {
  const heads: SessionHead[] = [];
  for await (const item of listSessions(platform, { agents: [agent] })) {
    if (isSessionHead(item)) {
      heads.push(item);
    } else {
      assert.equal(item.error._tag, "RootMissing", \`\${agent}: cannot list \${item.ref.path}\`);
    }
  }
  assert.equal(heads.length, 1, \`\${agent}: expected the seeded session, listed \${heads.length}\`);
  const [head] = heads;
  assert.ok(head);
  const transcript = await loadTranscript(platform, head.ref);
  if (!transcript.ok) {
    assert.fail(\`\${agent}: loadTranscript failed with \${transcript.error._tag}\`);
  }
  assert.ok(transcript.value.events.length > 0, \`\${agent}: the transcript has no events\`);
  if (builtinProviders.find((provider) => provider.id === agent)?.usage === undefined) {
    console.log(\`\${agent}: \${transcript.value.events.length} events (no usage decoder)\`);
    continue;
  }
  const requests = transcript.value.events.filter((event) => event.kind === "request");
  const expected: Usage = {};
  for (const event of requests) {
    const usage = event.payload.usage ?? {};
    for (const key of Object.keys(usage) as (keyof Usage)[]) {
      expected[key] = (expected[key] ?? 0) + (usage[key] ?? 0);
    }
  }

  // The zero-dependency usage entry agrees with the transcript on the same session. The seeded files were last
  // written an hour ago, so the scan treats them as complete.
  let decoded: Usage = {};
  const records: UsageRecord[] = [];
  for await (const item of scanUsage(platform, { agents: [agent] })) {
    if (!isUsageRecord(item)) {
      assert.equal(item.error._tag, "RootMissing", \`\${agent}: cannot scan usage at \${item.path}\`);
      continue;
    }
    for (const key of Object.keys(item.usage) as (keyof Usage)[]) {
      decoded[key] = (decoded[key] ?? 0) + (item.usage[key] ?? 0);
    }
    records.push(item);
  }
  if (agent === "cline") {
    assert.equal(decoded.inputTokens, 300);
    assert.equal(decoded.outputTokens, undefined);
    assert.equal(decoded.totalTokens, undefined);
  } else {
    assert.ok((decoded.totalTokens ?? 0) > 0, \`\${agent}: scanUsage found no usage\`);
  }
  assert.deepEqual(decoded, expected, \`\${agent}: scanUsage and loadTranscript disagree\`);

  // /cost prices the decoded session and counts its tokens once.
  const summary = summarize(records, pricing);
  assert.deepEqual(summary.total.usage, decoded, \`\${agent}: summarize and scanUsage disagree\`);
  const cost = summary.total.costUsd;
  assert.ok(cost !== undefined && cost > 0, \`\${agent}: /cost priced nothing\`);
  console.log(\`\${agent}: \${transcript.value.events.length} events, \${decoded.totalTokens ?? decoded.inputTokens} known tokens, $\${cost.toPrecision(3)}\`);
}

// Only the fake codex is on PATH; detection runs it for its version and, when asked to, its login status.
const detection = createNodePlatform({ home: ${JSON.stringify(home)}, env: { PATH: ${JSON.stringify(bin)} } });
const cline = builtinProviders.find((provider) => provider.id === "cline");
assert.equal(cline?.identity?.displayName, "Cline CLI");
assert.deepEqual(cline?.discovery?.commands, ["cline"]);
assert.deepEqual(cline?.hooks?.events.agent_start?.lifecycle, { phase: "start", scope: "turn" });
assert.deepEqual(cline?.install?.hookStrategies, ["scan-directory"]);
assert.deepEqual(cline?.acp?.args, ["--acp"]);
assert.equal(cline?.sessions?.agent, "cline");
assert.equal(cline?.usage?.agent, "cline");
const kilo = builtinProviders.find((provider) => provider.id === "kilo");
assert.equal(kilo?.identity?.displayName, "Kilo CLI");
assert.deepEqual(kilo?.discovery?.commands, ["kilo", "kilocode"]);
assert.equal(kilo?.hooks?.delivery, "plugin");
assert.deepEqual(kilo?.install?.hookStrategies, ["native-plugin"]);
assert.equal(kilo?.sessions?.specificationVersion, "sessions-v1");
assert.equal(kilo?.usage?.specificationVersion, "usage-v1");
assert.deepEqual(kilo?.acp?.args, ["acp"]);
const amp = builtinProviders.find((provider) => provider.id === "amp");
assert.equal(amp?.identity?.displayName, "Amp");
assert.equal(amp?.discovery?.commands[0], "amp");
assert.deepEqual(amp?.hooks?.events["agent.start"]?.lifecycle, { phase: "start", scope: "turn" });
assert.deepEqual(amp?.install?.hookStrategies, ["native-plugin"]);
assert.equal(amp?.sessions, undefined);
assert.equal(amp?.usage, undefined);
assert.equal(amp?.acp, undefined);
const [codex] = await detectAgents(detection, { agents: ["codex"], authProbe: "commands" });
assert.ok(codex);
assert.equal(codex.status, "runnable", \`codex: \${JSON.stringify(codex.problems)}\`);
assert.equal(codex.version?.number, "9.9.9");
assert.equal(codex.auth.status, "logged-out");
console.log(\`discovery: codex \${codex.status} \${codex.version?.output}\`);
${companions.map((code) => code.body).join("\n")}
`;
}

export function coldStartSource(manifest: Manifest): string {
  return `const started = performance.now();
const { readHookEvent } = await import("${manifest.name}/harness/events");
const event = readHookEvent("claude-code", { hook_event_name: "UserPromptSubmit", session_id: "s1" }, {});
const elapsed = performance.now() - started;
if (event.phase !== "start" || event.sessionId !== "s1") {
  throw new Error(\`unexpected event \${JSON.stringify(event)}\`);
}
console.log(elapsed.toFixed(2));
`;
}

/**
 * A host that installs effect itself: it imports every Effect entry, checks that each resolves the host's effect at
 * the installed version satisfying the peer range and that every companion entry resolves the host's copy of the shell,
 * runs a program that reads PlatformService through NodePlatformLive under the temporary home, and runs one prompt
 * against the fake ACP agent next to it, and installs and uninstalls a Claude Code bundle through `/harness`
 * under that home with an explicit environment.
 */
export function effectConsumerSource(
  packages: readonly ReleasePackage[],
  home: string,
  work: string,
  expectedEffectVersion: string
): string {
  const [{ manifest } = shellOnly()] = packages;
  const specifiers = entrySpecifiers(packages, true);
  const namespaces = specifiers.map((specifier, index) => `import * as entry${index} from "${specifier}";`);
  const entries = specifiers.map((specifier, index) => `  ${JSON.stringify(specifier)}: entry${index},`);
  const companionEntries = packages
    .slice(1)
    .flatMap((release) => [...entrySpecifiers([release], false), ...entrySpecifiers([release], true)]);
  const companions = packages.flatMap(({ companion }) => (companion === undefined ? [] : [companion.effect()]));
  return `import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
${namespaces.join("\n")}
import { type AcpProfile, connectAgent, MemorySessionBindingStoreLive } from "${manifest.name}/acp";
import * as Layer from "effect/Layer";
import { applyInstall, HarnessLive, inventory, planInstall, uninstall } from "${manifest.name}/harness";
import { createNodePlatform } from "${manifest.name}/node";
import { NodePlatformLive } from "${manifest.name}/node/effect";
import { PlatformService } from "${manifest.name}/platform/effect";
${companions.map((code) => code.imports).join("\n")}

const work = ${JSON.stringify(work)};
const entries: Record<string, object> = {
${entries.join("\n")}
};
const host = realpathSync(fileURLToPath(import.meta.resolve("effect/package.json")));
for (const [specifier, namespace] of Object.entries(entries)) {
  assert.equal(Object.keys(namespace).length === 0, specifier === "${manifest.name}/platform", \`\${specifier} runtime exports\`);
  const entryFile = fileURLToPath(import.meta.resolve(specifier));
  const kit = realpathSync(createRequire(entryFile).resolve("effect/package.json"));
  assert.equal(kit, host, \`\${specifier} resolves another copy of effect than the host\`);
}
const shell = realpathSync(fileURLToPath(import.meta.resolve("${manifest.name}/package.json")));
for (const specifier of ${JSON.stringify(companionEntries)}) {
  const entryFile = fileURLToPath(import.meta.resolve(specifier));
  const resolved = realpathSync(createRequire(entryFile).resolve("${manifest.name}/package.json"));
  assert.equal(resolved, shell, \`\${specifier} resolves another copy of ${manifest.name} than the host\`);
}
const { version } = JSON.parse(readFileSync(host, "utf8")) as { version: string };
assert.equal(version, ${JSON.stringify(expectedEffectVersion)});

const program = Effect.gen(function* () {
  const platform = yield* PlatformService;
  return platform.home;
});
const exit = await Effect.runPromiseExit(program.pipe(Effect.provide(NodePlatformLive)));
if (!Exit.isSuccess(exit)) {
  assert.fail(\`the program failed: \${Cause.pretty(exit.cause)}\`);
}
assert.equal(exit.value, ${JSON.stringify(home)});
${companions.map((code) => code.body).join("\n")}

// One ACP turn: the fake agent runs under Node with no environment but the one given.
const fakeAgent: AcpProfile = {
  specificationVersion: "acp-v1",
  agent: "fake-agent",
  command: process.execPath,
  args: [fileURLToPath(new URL("fake-agent.ts", import.meta.url))],
  env: [],
  systemPrompt: { in: "meta", key: "systemPrompt" },
  warnings: []
};
const turn = Effect.scoped(
  Effect.gen(function* () {
    const connection = yield* connectAgent("fake-agent", {
      cwd: process.cwd(),
      env: {},
      providers: [{ id: "fake-agent", acp: fakeAgent }]
    });
    const session = yield* connection.newSession({ sessionKey: "smoke", systemPrompt: "be brief" });
    return yield* Stream.runCollect(session.prompt([{ type: "text", text: "echo hello" }]));
  })
);
const acp = await Effect.runPromiseExit(
  turn.pipe(Effect.provide(MemorySessionBindingStoreLive), Effect.provide(NodePlatformLive))
);
if (!Exit.isSuccess(acp)) {
  assert.fail(\`the ACP turn failed: \${Cause.pretty(acp.cause)}\`);
}
const events = acp.value.flatMap((part) => (part.type === "event" ? [part.event] : []));
assert.deepEqual(
  events.filter((event) => event.kind === "assistant").map((event) => event.payload.text),
  ["hello", "done"]
);
assert.equal(events.at(-1)?.payload.finishReason, "end_turn");
console.log(\`effect \${version}\`);
console.log(\`acp: \${acp.value.length} parts, \${events.length} events\`);

// Only HOME: no XDG_STATE_HOME or agent home override from the caller can point the ledger or the plugin elsewhere.
const harnessLayer = HarnessLive.pipe(
  Layer.provideMerge(Layer.succeed(PlatformService, createNodePlatform({ home: ${JSON.stringify(home)}, env: { HOME: ${JSON.stringify(home)} } })))
);
const hooksFile = ${JSON.stringify(`${home}/.claude/skills/smoke-app/hooks/hooks.json`)};
const install = Effect.gen(function* () {
  const bundle = {
    owner: "smoke-app",
    version: "1.0.0",
    digest: "smoke",
    artifacts: [{ type: "hooks" as const, command: "/opt/smoke/hook --agent {agent}", events: { "claude-code": ["Stop"] } }]
  };
  const plan = yield* planInstall(bundle, { agents: ["claude-code"] });
  // Planned paths are real paths, and the temporary directory can sit behind a symlink.
  assert.deepEqual(plan.changes.map((change) => change.path.slice(change.path.indexOf("/.claude/"))).toSorted(), [
    "/.claude/skills/smoke-app/.claude-plugin/plugin.json",
    "/.claude/skills/smoke-app/hooks/hooks.json"
  ]);
  const applied = yield* applyInstall(plan);
  const installed = JSON.parse(readFileSync(hooksFile, "utf8")) as { hooks: Record<string, unknown> };
  assert.deepEqual(Object.keys(installed.hooks), ["Stop"]);
  const removed = yield* uninstall("smoke-app");
  assert.equal((yield* inventory()).entries.length, 0);
  return \`\${applied.steps.length} step installed, \${removed.steps.length} removed\`;
});
const harness = await Effect.runPromiseExit(install.pipe(Effect.provide(harnessLayer)));
if (!Exit.isSuccess(harness)) {
  assert.fail(\`the harness program failed: \${Cause.pretty(harness.cause)}\`);
}
assert.throws(() => readFileSync(hooksFile, "utf8"));
console.log(\`/harness \${harness.value}\`);
`;
}
