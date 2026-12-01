import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach, expect, it } from "vite-plus/test";

import { HarnessLive, applyInstall, planInstall, uninstall, verify } from "../src/harness.js";
import { readHookEvent } from "../src/harness/events.js";
import { createNodePlatform } from "../src/node.js";
import { PlatformService } from "../src/platform/effect.js";
import { builtinProviders } from "../src/providers.js";

const dirs: string[] = [];
const bundle = {
  owner: "demo-app",
  version: "1.0.0",
  digest: "amp-fixture",
  artifacts: [
    {
      type: "hooks" as const,
      command: "observe",
      events: { amp: ["session.start", "agent.start", "tool.call", "tool.result", "agent.end"] }
    },
    {
      type: "skill" as const,
      name: "demo-skill",
      files: { "SKILL.md": "---\nname: demo-skill\ndescription: Demo\n---\nBody\n" }
    }
  ]
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amp-install-")));
  dirs.push(dir);
  return dir;
}

type Handler = (event: object, ctx: object) => Promise<unknown>;

async function loadBridge(file: string) {
  const plugin = (await import(pathToFileURL(file).href)) as { default: (api: object) => void };
  const handlers = new Map<string, Handler>();
  plugin.default({
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    helpers: { filePathFromURI: (uri: { toString(): string }) => uri.toString() }
  });
  return handlers;
}

it("installs and removes owned hooks and skills, forwards native events, and preserves unrelated files", async () => {
  const home = temp();
  const config = join(home, "config");
  const plugins = join(config, "amp/plugins");
  mkdirSync(plugins, { recursive: true });
  const settings = join(config, "amp/settings.json");
  const unrelated = join(plugins, "mine.js");
  writeFileSync(settings, '{"amp.showCosts":false}\n');
  writeFileSync(unrelated, "export default function () {}\n");
  const output = join(home, "received.jsonl");
  const script = join(home, "capture.cjs");
  writeFileSync(
    script,
    `let text = ""; process.stdin.on("data", c => text += c); process.stdin.on("end", () => {
    require("node:fs").appendFileSync(${JSON.stringify(output)}, text + "\\n");
    process.stdout.write('{"action":"reject-and-continue","message":"must be ignored"}');
  });`
  );
  const platform = createNodePlatform({ home, env: { XDG_CONFIG_HOME: config } });
  const layer = HarnessLive.pipe(Layer.provideMerge(Layer.succeed(PlatformService, platform)));
  const installed = {
    ...bundle,
    artifacts: bundle.artifacts.map((artifact) =>
      artifact.type === "hooks" ? { ...artifact, command: `"${process.execPath}" "${script}"` } : artifact
    )
  };
  const bridge = join(plugins, "demo-app.js");
  const skill = join(home, ".agents/skills/demo-skill/SKILL.md");

  await Effect.runPromise(
    Effect.gen(function* () {
      const plan = yield* planInstall(installed, { agents: ["amp"] });
      expect(plan.status).toBe("ready");
      yield* applyInstall(plan);
      expect((yield* verify("demo-app")).artifacts.map(({ status }) => status)).toEqual(["in-sync", "in-sync"]);
    }).pipe(Effect.provide(layer))
  );

  const handlers = await loadBridge(bridge);
  expect([...handlers.keys()]).toEqual(["agent.end", "agent.start", "session.start", "tool.call", "tool.result"]);
  const ctx = { system: { workspaceRoot: { toString: () => "/work/project" } } };
  const thread = { id: "T-fixture" };
  await handlers.get("session.start")!({ thread }, ctx);
  await handlers.get("agent.start")!({ thread, message: "Run tests", id: "message-1" }, ctx);
  expect(await handlers.get("tool.call")!({ thread, tool: "Read", toolUseID: "call-1", input: {} }, ctx)).toEqual({
    action: "allow"
  });
  expect(
    await handlers.get("tool.result")!({ thread, tool: "Read", toolUseID: "call-1", status: "done" }, ctx)
  ).toBeUndefined();
  await handlers.get("agent.end")!({ thread, status: "done", messages: [] }, ctx);
  const received = readFileSync(output, "utf8")
    .trim()
    .split("\n")
    .map((line) => readHookEvent("amp", JSON.parse(line), {}));
  expect(received.map(({ phase }) => phase)).toEqual(["start", "start", "activity", "activity", "finish"]);
  expect(received.every(({ sessionId, cwd }) => sessionId === "T-fixture" && cwd === "/work/project")).toBe(true);
  expect(received.at(-1)).toMatchObject({ scope: "turn", outcome: "completed" });

  await Effect.runPromise(uninstall("demo-app").pipe(Effect.provide(layer)));
  expect(existsSync(bridge)).toBe(false);
  expect(existsSync(skill)).toBe(false);
  expect(readFileSync(settings, "utf8")).toBe('{"amp.showCosts":false}\n');
  expect(readFileSync(unrelated, "utf8")).toBe("export default function () {}\n");
}, 30_000);

it("keeps tool calls allowed on delivery failure, cyclic payloads and missing workspace context", async () => {
  const dir = temp();
  const adapter = builtinProviders.find(({ id }) => id === "amp")!.install!;
  const artifact = adapter.renderHooks(
    "native-plugin",
    [{ event: "tool.call", command: "exit 1", agents: ["amp"] }],
    bundle,
    { home: dir, env: {} }
  )[0]!;
  const file = join(dir, "failure.mjs");
  writeFileSync(file, artifact.content as string);
  const handler = (await loadBridge(file)).get("tool.call")!;
  const cyclic: { self?: object } = {};
  cyclic.self = cyclic;
  for (const [event, ctx] of [
    [{}, { system: { workspaceRoot: null } }],
    [cyclic, { system: { workspaceRoot: null } }],
    [{}, {}]
  ]) {
    await expect(handler(event!, ctx!)).resolves.toEqual({ action: "allow" });
  }
});

it("bounds a stuck command and stops POSIX descendants from continuing", async () => {
  const dir = temp();
  const adapter = builtinProviders.find(({ id }) => id === "amp")!.install!;
  const survived = join(dir, "survived.txt");
  const command =
    process.platform === "win32"
      ? "for /l %i in (1,1,1000000000) do @rem"
      : `sleep 0.7; printf survived > "${survived}"`;
  const artifact = adapter.renderHooks("native-plugin", [{ event: "tool.call", command, agents: ["amp"] }], bundle, {
    home: dir,
    env: {}
  })[0]!;
  const file = join(dir, "timeout.mjs");
  // The same cutoff path with a shorter bound keeps this regression check quick.
  writeFileSync(file, (artifact.content as string).replace("TIMEOUT_MS = 5000", "TIMEOUT_MS = 100"));
  const handler = (await loadBridge(file)).get("tool.call")!;
  const started = performance.now();
  await expect(handler({}, { system: { workspaceRoot: null } })).resolves.toEqual({ action: "allow" });
  expect(performance.now() - started).toBeLessThan(3000);
  if (process.platform !== "win32") {
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(existsSync(survived)).toBe(false);
  }
});
