import { builtinInstallAdapters as testInstall } from "./support/providers.js";
import { builtinHookDialects as testHooks } from "./support/providers.js";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";

import { readHookEvent } from "../src/domain/lifecycle/adapters/read-hook-event.js";
import { opencodeHookDialect } from "@rivus/agent-kit-provider-opencode/hooks";
import { piHookDialect } from "@rivus/agent-kit-provider-pi/hooks";
import { finishSelectorsOf } from "../src/domain/lifecycle/spi/hook-dialect.js";
import type { HookEventSpec } from "../src/domain/lifecycle/spi/hook-dialect.js";
import { applyInstall } from "../src/application/use-cases/apply-install.js";
import { planInstall } from "../src/application/use-cases/plan-install.js";
import { opencodeInstallAdapter } from "@rivus/agent-kit-provider-opencode/install";
import { eventPluginBridgeSource } from "../src/domain/bundle/services/event-plugin.js";
import { bridgeSource as piBridgeSource, piInstallAdapter } from "@rivus/agent-kit-provider-pi/install";
import type { BundleSnapshot } from "../src/domain/bundle/value-objects/bundle.js";
import { removeTestHomes, type TestHome, testHome } from "./support/home.js";

afterEach(removeTestHomes);

const opencodeBridgeSource = (
  owner: string,
  command: string,
  events: readonly string[],
  finish: Parameters<typeof eventPluginBridgeSource>[0]["finish"]
) =>
  eventPluginBridgeSource({
    dialect: opencodeHookDialect,
    currentSessionField: "currentSessionId",
    owner,
    command,
    events,
    finish
  });

/** A hook command that never exits: `cmd.exe`'s own loop on Windows, where `sleep` need not be on the shell's PATH. */
const NEVER_EXITS = process.platform === "win32" ? "for /l %i in (1,1,1000000000) do @rem" : "sleep 9";

/** The bridge timeout a cutoff case runs with when its hook needs no time to start, in place of the shipped 5 s. */
const SHORT_TIMEOUT_MS = 300;

/**
 * The bridge timeout of a case whose hook has to start a child before the cutoff: starting Node twice under a shell
 * takes a good part of a second on the CI runners, Windows especially.
 */
const TREE_TIMEOUT_MS = process.platform === "win32" ? 3000 : 1500;

/** How much longer than its timeout a cutoff case's finish event may take: the cutoff's kill and the exit it waits for. */
const CUTOFF_SLACK_MS = process.platform === "win32" ? 3000 : 1500;

/**
 * The budget of a cutoff case, whose command runs until the bridge's own timeout ends it. On Windows it is the
 * suite's default: starting the shell and the bridge alone takes seconds on the CI runner there.
 */
const CUTOFF_MS = process.platform === "win32" ? 20_000 : 3000;

/** A hook command that appends each payload it gets on stdin, as one line, to `payloads.log` in the home. */
function captureCommand(home: TestHome): string {
  home.command(
    "capture",
    `const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => require("node:fs").appendFileSync(${JSON.stringify(home.path("payloads.log"))}, Buffer.concat(chunks).toString() + "\\n"));`
  );
  return `${home.shellCommand("capture")} --agent {agent}`;
}

async function payloads(home: TestHome, count: number): Promise<unknown[]> {
  for (let tries = 0; tries < 100; tries += 1) {
    const lines = (home.read("payloads.log") ?? "").split("\n").filter((line) => line !== "");
    if (lines.length >= count) {
      return lines.map((line) => JSON.parse(line) as unknown);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`expected ${count} payloads, got: ${home.read("payloads.log")}`);
}

const install = (home: TestHome, bundle: BundleSnapshot, agent: "opencode" | "pi") =>
  Effect.runPromise(
    Effect.flatMap(
      planInstall(bundle, {
        agents: [agent],
        providers: { install: testInstall, hooks: testHooks }
      }),
      applyInstall
    ).pipe(Effect.provide(home.layer()))
  );

describe("S109: bridge plugins forward events in the payload shape their HookDialect reads", () => {
  it("opencode: bus events and tool hooks reach the hook command", async () => {
    const home = testHome();
    const command = captureCommand(home);
    await install(
      home,
      {
        owner: "demo-app",
        version: "1",
        digest: "d",
        artifacts: [
          { type: "hooks", command, events: { opencode: ["session.created", "tool.execute.before", "session.idle"] } }
        ]
      },
      "opencode"
    );
    const file = home.path(".config/opencode/plugins/demo-app.js");
    expect(readFileSync(file, "utf8")).toContain(`--agent opencode`);
    const module = (await import(pathToFileURL(file).href)) as Record<
      string,
      (input: object) => Promise<Record<string, (arg: object) => Promise<void>>>
    >;
    expect(Object.values(module).every((value) => typeof value === "function")).toBe(true);
    const hooks = await module.AgentKitHooks!({ directory: "/u/me/work" });
    await hooks.event!({
      event: { type: "session.created", properties: { info: { id: "ses_1", directory: "/u/me/work" } } }
    });
    await hooks.event!({ event: { type: "message.updated", properties: {} } });
    await hooks["tool.execute.before"]!({ tool: "bash", sessionID: "ses_1", callID: "call_1" });
    // Each event spawns the command on its own, so the payloads can arrive in any order.
    const events = (await payloads(home, 2)).map((payload) =>
      readHookEvent("opencode", payload, {}, { providers: { hooks: testHooks } })
    );
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: "start", scope: "session", sessionId: "ses_1", cwd: "/u/me/work" }),
        expect.objectContaining({ phase: "activity", sessionId: "ses_1", tool: { name: "bash", callId: "call_1" } })
      ])
    );
  });

  it("Pi: registered events reach the hook command with the session id and cwd from the context", async () => {
    const home = testHome();
    const command = captureCommand(home);
    await install(
      home,
      {
        owner: "demo-app",
        version: "1",
        digest: "d",
        artifacts: [{ type: "hooks", command, events: { pi: ["agent_start", "session_shutdown"] } }]
      },
      "pi"
    );
    const file = home.path(".pi/agent/extensions/demo-app.ts");
    const module = (await import(pathToFileURL(file).href)) as { default: (pi: object) => void };
    const handlers = new Map<string, (event: object, ctx: object) => Promise<void>>();
    module.default({
      on: (name: string, handler: (event: object, ctx: object) => Promise<void>) => handlers.set(name, handler)
    });
    expect([...handlers.keys()].toSorted()).toEqual(["agent_start", "session_shutdown"]);
    const ctx = { cwd: "/u/me/work", sessionManager: { getSessionId: () => "pi-1" } };
    await handlers.get("agent_start")!({ type: "agent_start" }, ctx);
    await handlers.get("session_shutdown")!({ type: "session_shutdown" }, ctx);
    const events = (await payloads(home, 2)).map((payload) =>
      readHookEvent("pi", payload, {}, { providers: { hooks: testHooks } })
    );
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: "start", scope: "turn", sessionId: "pi-1", cwd: "/u/me/work" }),
        expect.objectContaining({ phase: "finish", scope: "session", sessionId: "pi-1" })
      ])
    );
  });
});

const SPAWN_IMPORT = 'import { spawn, spawnSync } from "node:child_process"';
/** How a generated bridge spells the cutoff of a finish command. */
const SHIPPED_TIMEOUT = "TIMEOUT_MS = 5000";

/**
 * The child_process stand-in: it records each payload in order and whether the bridge waits for its command's exit.
 * A waited-for command exits on the next tick, unless the test holds it back with `hold` and lets it exit with
 * `exitAll`.
 */
const FAKE_SPAWN = `export const sends = []
const exitListeners = []
let holding = false
export function spawn() {
  const send = { payload: undefined, waited: false }
  sends.push(send)
  return {
    on(event, listener) {
      if (event !== "exit") return
      send.waited = true
      if (holding) exitListeners.push(listener)
      else setImmediate(() => listener(0, null))
    },
    stdin: { on() {}, end(data) { send.payload = JSON.parse(String(data)) } }
  }
}
export function spawnSync() {}
export function hold() { holding = true }
export function exitAll() { for (const listener of exitListeners.splice(0)) listener(0, null) }
`;

interface OpencodePlugin {
  AgentKitHooks(input: { readonly directory: string }): Promise<OpencodeHooks>;
}

interface OpencodeHooks {
  event(input: { readonly event: { readonly type: string; readonly properties?: object } }): Promise<void>;
  "tool.execute.before"(input: object): Promise<void>;
  "tool.execute.after"(input: object): Promise<void>;
}

type PiHandler = (event: object, ctx: object) => Promise<void>;

interface PiExtension {
  default(pi: { on(type: string, handler: PiHandler): void }): void;
}

/** The handlers a generated Pi extension registers, by event. */
function piHandlers(module: PiExtension): Map<string, PiHandler> {
  const handlers = new Map<string, PiHandler>();
  module.default({ on: (type, handler) => handlers.set(type, handler) });
  return handlers;
}

interface PayloadLog {
  /** Each forwarded payload, in the order the bridge started its command. */
  readonly payloads: unknown[];
  /** Whether the bridge waits for each payload's command to exit, parallel to `payloads`. */
  readonly waited: boolean[];
  /** From now on a waited-for command exits only through `exitAll`. */
  hold(): void;
  /** Lets every held command exit. */
  exitAll(): void;
}

interface ForwardedBridge {
  readonly hooksFor: (directory: string) => Promise<OpencodeHooks>;
  readonly log: PayloadLog;
}

/** An own `sessionID` getter. Reading it throws, which a payload can do. */
function throwingSession(): object {
  const payload = {};
  Object.defineProperty(payload, "sessionID", {
    enumerable: true,
    get() {
      throw new Error("sessionID");
    }
  });
  return payload;
}

/**
 * A generated bridge source written with the child_process import replaced by the fake, so each forwarded payload is
 * kept in order with whether the bridge waited for it.
 */
async function bridgeModule<T>(home: TestHome, source: string, name: string): Promise<{ log: PayloadLog; module: T }> {
  expect(source).toContain(SPAWN_IMPORT);
  const fake = home.path("fake-spawn.mjs");
  home.write("fake-spawn.mjs", FAKE_SPAWN);
  home.write(
    name,
    source.replace(SPAWN_IMPORT, `import { spawn, spawnSync } from ${JSON.stringify(pathToFileURL(fake).href)}`)
  );
  const fakeModule = (await import(pathToFileURL(fake).href)) as {
    readonly sends: { payload: unknown; waited: boolean }[];
    hold(): void;
    exitAll(): void;
  };
  const module = (await import(pathToFileURL(home.path(name)).href)) as T;
  const log: PayloadLog = {
    get payloads() {
      return fakeModule.sends.map((send) => send.payload);
    },
    get waited() {
      return fakeModule.sends.map((send) => send.waited);
    },
    hold: () => fakeModule.hold(),
    exitAll: () => fakeModule.exitAll()
  };
  return { log, module };
}

/** The generated plugin, with spawn replaced so each forwarded payload is kept in order. */
async function forwardedBridge(
  home: TestHome,
  events: readonly string[] = ["session.created", "file.edited", "message.updated", "session.error"]
): Promise<ForwardedBridge> {
  const [artifact] = opencodeInstallAdapter.renderHooks(
    "native-plugin",
    events.map((event) => ({
      event,
      command: "hook",
      agents: ["opencode"]
    })),
    { owner: "demo-app", version: "1", digest: "d" },
    { home: home.home, env: home.env }
  );
  // ArtifactContent is a union; the bridge renders as one file's text.
  if (typeof artifact?.content !== "string") {
    throw new Error("opencode bridge did not render a file");
  }
  const { log, module } = await bridgeModule<OpencodePlugin>(home, artifact.content, "bridge.mjs");
  expect(typeof module.AgentKitHooks).toBe("function");
  return { hooksFor: (directory) => module.AgentKitHooks({ directory }), log };
}

/** The generated Pi extension, with the child_process import replaced like the opencode plugin's. */
async function forwardedPi(
  home: TestHome,
  events: readonly string[]
): Promise<{ handlers: Map<string, (event: object, ctx: object) => Promise<void>>; log: PayloadLog }> {
  const [artifact] = piInstallAdapter.renderHooks(
    "native-plugin",
    events.map((event) => ({ event, command: "hook", agents: ["pi"] })),
    { owner: "demo-app", version: "1", digest: "d" },
    { home: home.home, env: home.env }
  );
  if (typeof artifact?.content !== "string") {
    throw new Error("Pi bridge did not render a file");
  }
  const { log, module } = await bridgeModule<{ default: (pi: object) => void }>(home, artifact.content, "extension.ts");
  const handlers = new Map<string, (event: object, ctx: object) => Promise<void>>();
  module.default({
    on: (name: string, handler: (event: object, ctx: object) => Promise<void>) => handlers.set(name, handler)
  });
  return { handlers, log };
}

/** A Pi handler's outcome: the bridge is fail-open, so a payload that throws while it is read still resolves. */
async function outcomeOf(callback: Promise<void>): Promise<string> {
  try {
    await callback;
    return "resolved";
  } catch (error) {
    return error instanceof Error ? `rejected: ${error.message}` : "rejected";
  }
}

describe("S111: the opencode bridge carries the current session id", () => {
  it("remembers the latest named session for events that name none, per plugin instance", async () => {
    const home = testHome();
    const { hooksFor, log } = await forwardedBridge(home);
    const work = await hooksFor("/u/me/work");
    const other = await hooksFor("/u/me/other");

    await work.event({ event: { type: "file.edited", properties: { file: "/u/me/work/a.ts" } } });
    await work.event({
      event: { type: "session.created", properties: { info: { id: "A", directory: "/u/me/work" } } }
    });
    await work.event({ event: { type: "file.edited", properties: { file: "/u/me/work/a.ts" } } });
    await work.event({
      event: { type: "session.error", properties: { error: { name: "APIError", data: {} } } }
    });
    await work.event({
      event: { type: "message.updated", properties: { info: { id: "msg_1", sessionID: "B" } } }
    });
    await work.event({ event: { type: "file.edited", properties: { file: "/u/me/work/b.ts" } } });
    await other.event({ event: { type: "file.edited", properties: { file: "/u/me/other/c.ts" } } });

    const [before, created, edited, errored, named, after, elsewhere] = log.payloads;
    expect(readHookEvent("opencode", before, {}, { providers: { hooks: testHooks } }).sessionId).toBeUndefined();
    expect(before).not.toHaveProperty("currentSessionId");
    expect(readHookEvent("opencode", created, {}, { providers: { hooks: testHooks } })).toEqual(
      expect.objectContaining({ phase: "start", scope: "session", sessionId: "A", cwd: "/u/me/work" })
    );
    expect(created).toEqual({
      type: "session.created",
      properties: { info: { id: "A", directory: "/u/me/work" } },
      directory: "/u/me/work"
    });
    expect(readHookEvent("opencode", edited, {}, { providers: { hooks: testHooks } }).sessionId).toBe("A");
    expect(edited).toEqual({
      type: "file.edited",
      properties: { file: "/u/me/work/a.ts" },
      directory: "/u/me/work",
      currentSessionId: "A"
    });
    expect(readHookEvent("opencode", errored, {}, { providers: { hooks: testHooks } })).toEqual(
      expect.objectContaining({ phase: "finish", scope: "turn", outcome: "failed", sessionId: "A" })
    );
    expect(readHookEvent("opencode", named, {}, { providers: { hooks: testHooks } }).sessionId).toBe("B");
    expect(named).toEqual({
      type: "message.updated",
      properties: { info: { id: "msg_1", sessionID: "B" } },
      directory: "/u/me/work"
    });
    expect(readHookEvent("opencode", after, {}, { providers: { hooks: testHooks } }).sessionId).toBe("B");
    expect(after).toMatchObject({ currentSessionId: "B" });
    expect(readHookEvent("opencode", elsewhere, {}, { providers: { hooks: testHooks } }).sessionId).toBeUndefined();
    expect(elsewhere).not.toHaveProperty("currentSessionId");
  });

  it("resolves when an event or a tool input has a sessionID getter that throws", async () => {
    const home = testHome();
    const { hooksFor } = await forwardedBridge(home, ["session.error", "tool.execute.before"]);
    const work = await hooksFor("/u/me/work");

    const settled = async (callback: Promise<void>): Promise<string> => {
      try {
        await callback;
        return "resolved";
      } catch (error) {
        return error instanceof Error ? error.message : "rejected";
      }
    };
    expect([
      await settled(work.event({ event: { type: "session.error", properties: throwingSession() } })),
      await settled(work["tool.execute.before"](throwingSession()))
    ]).toEqual(["resolved", "resolved"]);
  });

  it("lets an unregistered message.updated replace the remembered session", async () => {
    const home = testHome();
    const { hooksFor, log } = await forwardedBridge(home, ["session.created", "file.edited"]);
    const work = await hooksFor("/u/me/work");

    await work.event({
      event: { type: "session.created", properties: { info: { id: "A", directory: "/u/me/work" } } }
    });
    await work.event({
      event: { type: "message.updated", properties: { info: { id: "msg_1", sessionID: "B" } } }
    });
    await work.event({ event: { type: "file.edited", properties: { file: "/u/me/work/a.ts" } } });

    const [created, edited] = log.payloads;
    expect(log.payloads).toHaveLength(2);
    expect(readHookEvent("opencode", created, {}, { providers: { hooks: testHooks } }).sessionId).toBe("A");
    expect(created).not.toHaveProperty("currentSessionId");
    expect(readHookEvent("opencode", edited, {}, { providers: { hooks: testHooks } }).sessionId).toBe("B");
    expect(edited).toMatchObject({ type: "file.edited", currentSessionId: "B" });
  });

  it("seeds the remembered session from a session.created it does not forward", async () => {
    const home = testHome();
    const { hooksFor, log } = await forwardedBridge(home, ["file.edited"]);
    const work = await hooksFor("/u/me/work");

    await work.event({
      event: { type: "session.created", properties: { info: { id: "A", directory: "/u/me/work" } } }
    });
    await work.event({ event: { type: "file.edited", properties: { file: "/u/me/work/a.ts" } } });

    expect(log.payloads).toHaveLength(1);
    const [edited] = log.payloads;
    expect(readHookEvent("opencode", edited, {}, { providers: { hooks: testHooks } }).sessionId).toBe("A");
    expect(edited).toMatchObject({ type: "file.edited", currentSessionId: "A" });
  });

  it("remembers a session named by a tool input it does not forward", async () => {
    const home = testHome();
    const { hooksFor, log } = await forwardedBridge(home, ["file.edited"]);
    const work = await hooksFor("/u/me/work");

    await work["tool.execute.before"]({ tool: "read", sessionID: "C", callID: "c1" });
    await work.event({ event: { type: "file.edited", properties: { file: "/u/me/work/a.ts" } } });

    expect(log.payloads).toHaveLength(1);
    const [edited] = log.payloads;
    expect(readHookEvent("opencode", edited, {}, { providers: { hooks: testHooks } }).sessionId).toBe("C");
    expect(edited).toMatchObject({ currentSessionId: "C" });
  });
});

describe("S113: the opencode bridge remembers only session ids and forgets a deleted session", () => {
  it("never takes a terminal's info.id from pty events as the session", async () => {
    const home = testHome();
    const { hooksFor, log } = await forwardedBridge(home, ["file.edited", "session.error"]);
    const work = await hooksFor("/u/me/work");

    await work["tool.execute.before"]({ tool: "bash", sessionID: "ses_A", callID: "c1" });
    await work.event({ event: { type: "pty.created", properties: { info: { id: "pty_456", cwd: "/u/me/work" } } } });
    await work.event({ event: { type: "pty.updated", properties: { info: { id: "pty_123" } } } });
    await work.event({ event: { type: "file.edited", properties: { file: "/u/me/work/a.ts" } } });
    await work.event({ event: { type: "session.error", properties: { error: { name: "APIError", data: {} } } } });

    expect(log.payloads).toHaveLength(2);
    const [edited, errored] = log.payloads;
    expect(edited).toMatchObject({ type: "file.edited", currentSessionId: "ses_A" });
    expect(readHookEvent("opencode", edited, {}, { providers: { hooks: testHooks } }).sessionId).toBe("ses_A");
    expect(readHookEvent("opencode", errored, {}, { providers: { hooks: testHooks } })).toEqual(
      expect.objectContaining({ phase: "finish", outcome: "failed", sessionId: "ses_A" })
    );
  });

  it("takes the session from the Session info of session events", async () => {
    const home = testHome();
    const { hooksFor, log } = await forwardedBridge(home, ["file.edited"]);
    const work = await hooksFor("/u/me/work");

    await work["tool.execute.before"]({ tool: "bash", sessionID: "ses_A", callID: "c1" });
    await work.event({
      event: { type: "session.updated", properties: { info: { id: "ses_B", directory: "/u/me/work" } } }
    });
    await work.event({ event: { type: "file.edited", properties: { file: "/u/me/work/a.ts" } } });

    const [edited] = log.payloads;
    expect(readHookEvent("opencode", edited, {}, { providers: { hooks: testHooks } }).sessionId).toBe("ses_B");
  });

  it("forgets the remembered session when it is deleted, and keeps it when another one is", async () => {
    const home = testHome();
    const { hooksFor, log } = await forwardedBridge(home, ["file.edited", "session.deleted"]);
    const work = await hooksFor("/u/me/work");
    const created = (id: string) =>
      work.event({ event: { type: "session.created", properties: { sessionID: id, info: { id } } } });
    const deleted = (id: string) =>
      work.event({ event: { type: "session.deleted", properties: { sessionID: id, info: { id } } } });
    const edit = () => work.event({ event: { type: "file.edited", properties: { file: "/u/me/work/a.ts" } } });

    await created("A");
    await created("B");
    await deleted("A");
    await edit();
    await deleted("B");
    await edit();

    const [deletedA, editedB, deletedB, editedNone] = log.payloads;
    expect(readHookEvent("opencode", deletedA, {}, { providers: { hooks: testHooks } })).toEqual(
      expect.objectContaining({ phase: "finish", scope: "session", sessionId: "A" })
    );
    expect(readHookEvent("opencode", editedB, {}, { providers: { hooks: testHooks } }).sessionId).toBe("B");
    expect(readHookEvent("opencode", deletedB, {}, { providers: { hooks: testHooks } })).toEqual(
      expect.objectContaining({ phase: "finish", scope: "session", sessionId: "B" })
    );
    expect(editedNone).not.toHaveProperty("currentSessionId");
    expect(readHookEvent("opencode", editedNone, {}, { providers: { hooks: testHooks } }).sessionId).toBeUndefined();
  });
});

describe("S115: bridges deliver the dialect's finish events before the next event", () => {
  /**
   * A hook command that appends each payload it gets on stdin to `payloads.log`; the finish event's payload is
   * appended only after a delay, before the command exits, so an asynchronous send loses the ordering.
   */
  function orderCommand(home: TestHome, finish: string): string {
    home.command(
      "order",
      `const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  const payload = Buffer.concat(chunks).toString();
  const record = () => require("node:fs").appendFileSync(${JSON.stringify(home.path("payloads.log"))}, payload + "\\n");
  if (JSON.parse(payload).type === ${JSON.stringify(finish)}) {
    setTimeout(record, 400);
  } else {
    record();
  }
});`
    );
    return `${home.shellCommand("order")} --agent {agent}`;
  }

  /** A child the bridge started, as the recorder saw it end. */
  interface Spawned {
    readonly pid: number | undefined;
    exit: number | null | undefined;
    signal: string | null | undefined;
  }

  /**
   * A generated bridge source with its cutoff shortened to `timeoutMs` and its child_process import replaced by a
   * recorder of every child it starts, which still spawns for real: the pid and how the child ended prove what the
   * cutoff did.
   */
  async function cutoffBridgeModule<T>(
    home: TestHome,
    source: string,
    name: string,
    timeoutMs: number
  ): Promise<{ module: T; children: Spawned[] }> {
    expect(source).toContain(SHIPPED_TIMEOUT);
    expect(source).toContain(SPAWN_IMPORT);
    home.write(
      "record-spawn.mjs",
      `import { spawn as nativeSpawn, spawnSync } from "node:child_process"
export { spawnSync }
export const children = []
export function spawn(command, options) {
  const child = nativeSpawn(command, options)
  const record = { pid: child.pid, exit: undefined, signal: undefined }
  child.on("exit", (exit, signal) => { record.exit = exit; record.signal = signal })
  children.push(record)
  return child
}
`
    );
    const recorder = pathToFileURL(home.path("record-spawn.mjs")).href;
    home.write(
      name,
      source
        .replace(SHIPPED_TIMEOUT, `TIMEOUT_MS = ${timeoutMs}`)
        .replace(SPAWN_IMPORT, `import { spawn, spawnSync } from ${JSON.stringify(recorder)}`)
    );
    const { children } = (await import(recorder)) as { children: Spawned[] };
    const module = (await import(pathToFileURL(home.path(name)).href)) as T;
    return { module, children };
  }

  /** The plugin file a bridge was installed to, with its extension swapped for `-short.<extension>`. */
  const shortFile = (file: string): string => file.replace(/(\.[jt]s)$/, "-short.$1");

  /**
   * Installs `command` as the only hook of `agent`, loads its bridge with a `timeoutMs` cutoff and runs its finish
   * event `event` once. Reports the children the bridge started and how long it held the event.
   */
  async function runFinish(
    home: TestHome,
    agent: "opencode" | "pi",
    command: string,
    event: string,
    timeoutMs: number
  ): Promise<{ children: Spawned[]; heldMs: number }> {
    await install(
      home,
      {
        owner: "demo-app",
        version: "1",
        digest: "d",
        artifacts: [{ type: "hooks", command, events: { [agent]: [event] } }]
      },
      agent
    );
    const file = agent === "opencode" ? ".config/opencode/plugins/demo-app.js" : ".pi/agent/extensions/demo-app.ts";
    const source = home.read(file);
    if (source === undefined) {
      throw new Error(`the ${agent} bridge was not installed`);
    }
    const { module, children } = await cutoffBridgeModule<OpencodePlugin | PiExtension>(
      home,
      source,
      shortFile(file),
      timeoutMs
    );
    const started = Date.now();
    const outcome =
      agent === "opencode"
        ? (module as OpencodePlugin)
            .AgentKitHooks({ directory: "/u/me/work" })
            .then((hooks) => hooks.event({ event: { type: event, properties: {} } }))
        : piHandlers(module as PiExtension).get(event)!({ type: event }, { cwd: "/u/me/work" });
    expect(
      await outcome.then(
        () => "resolved",
        (error: unknown) => `rejected: ${String(error)}`
      )
    ).toBe("resolved");
    return { children, heldMs: Date.now() - started };
  }

  /**
   * A hook command that starts a child outliving the cutoff and records both pids in `tree.json`. The child inherits
   * the command's stdio, as a shell's child does, and the command leaves the payload unread on stdin: on Windows
   * either keeps the stdin pipe open after the command itself is ended, which is what the cutoff has to outlive.
   */
  function spawnsChildCommand(home: TestHome): string {
    home.command(
      "spawns-child",
      `const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 9000)"], { stdio: "inherit" });
require("node:fs").writeFileSync(${JSON.stringify(home.path("tree.json"))}, JSON.stringify({ hook: process.pid, child: child.pid }));
setTimeout(() => {}, 9000);`
    );
    return `${home.shellCommand("spawns-child")} --agent {agent}`;
  }

  /** The pids `spawnsChildCommand` recorded: the command's and its child's. */
  function treeOf(home: TestHome): { hook: number; child: number } {
    const tree = home.read("tree.json");
    if (tree === undefined) {
      throw new Error("the hook did not record its process tree before the cutoff");
    }
    return JSON.parse(tree) as { hook: number; child: number };
  }

  /**
   * The cutoff's kill lands once the bridge has let go, so a killed process is awaited, not assumed. 2 s at most, so
   * an orphan that outlives the cutoff is reported within a case's budget.
   */
  async function expectGone(pid: number): Promise<void> {
    for (let tries = 0; tries < 40; tries += 1) {
      try {
        process.kill(pid, 0);
      } catch {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`process ${pid} outlived the cutoff`);
  }

  /**
   * The one shell a cutoff case started: ended by the cutoff, which never lets it exit on its own, and gone. POSIX
   * ends it with the bridge's signal; Windows has no signals, and taskkill ends it with a non-zero exit code.
   */
  async function expectCutOff(children: readonly Spawned[]): Promise<void> {
    expect(children).toHaveLength(1);
    const shell = children[0]!;
    const pid = shell.pid;
    if (pid === undefined) {
      throw new Error(`the bridge's spawn failed: exit ${String(shell.exit)}, signal ${String(shell.signal)}`);
    }
    for (let tries = 0; tries < 100 && shell.exit === undefined && shell.signal === undefined; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (process.platform === "win32") {
      expect(shell.signal).toBeNull();
      expect(shell.exit).toEqual(expect.any(Number));
      expect(shell.exit).not.toBe(0);
    } else {
      expect([shell.exit, shell.signal]).toEqual([null, "SIGTERM"]);
    }
    await expectGone(pid);
  }

  it("opencode: a finish event reaches the command before a start event that follows it", async () => {
    const home = testHome();
    await install(
      home,
      {
        owner: "demo-app",
        version: "1",
        digest: "d",
        artifacts: [
          {
            type: "hooks",
            command: orderCommand(home, "session.idle"),
            events: { opencode: ["session.idle", "session.created"] }
          }
        ]
      },
      "opencode"
    );
    const file = home.path(".config/opencode/plugins/demo-app.js");
    const module = (await import(pathToFileURL(file).href)) as Record<
      string,
      (input: object) => Promise<Record<string, (arg: object) => Promise<void>>>
    >;
    const hooks = await module.AgentKitHooks!({ directory: "/u/me/work" });
    await hooks.event!({ event: { type: "session.idle", properties: {} } });
    await hooks.event!({ event: { type: "session.created", properties: { info: { id: "ses_1" } } } });
    const events = await payloads(home, 2);
    expect(
      events.map((payload) => readHookEvent("opencode", payload, {}, { providers: { hooks: testHooks } }).nativeEvent)
    ).toEqual(["session.idle", "session.created"]);
  });

  it("Pi: agent_end reaches the command before a session_start that follows it", async () => {
    const home = testHome();
    await install(
      home,
      {
        owner: "demo-app",
        version: "1",
        digest: "d",
        artifacts: [
          {
            type: "hooks",
            command: orderCommand(home, "agent_end"),
            events: { pi: ["agent_end", "session_start"] }
          }
        ]
      },
      "pi"
    );
    const file = home.path(".pi/agent/extensions/demo-app.ts");
    const module = (await import(pathToFileURL(file).href)) as { default: (pi: object) => void };
    const handlers = new Map<string, (event: object, ctx: object) => Promise<void>>();
    module.default({
      on: (name: string, handler: (event: object, ctx: object) => Promise<void>) => handlers.set(name, handler)
    });
    const ctx = { cwd: "/u/me/work", sessionManager: { getSessionId: () => "pi-1" } };
    await handlers.get("agent_end")!({ type: "agent_end" }, ctx);
    await handlers.get("session_start")!({ type: "session_start" }, ctx);
    const events = await payloads(home, 2);
    expect(
      events.map((payload) => readHookEvent("pi", payload, {}, { providers: { hooks: testHooks } }).nativeEvent)
    ).toEqual(["agent_end", "session_start"]);
  });

  it("derives each event's finish selector from its dialect, every spelling included", () => {
    expect(finishSelectorsOf(piHookDialect.events)).toEqual({
      agent_end: null,
      agent_settled: null,
      session_shutdown: null
    });
    expect(finishSelectorsOf(opencodeHookDialect.events)).toEqual({
      "session.deleted": null,
      "session.error": null,
      "session.idle": null,
      // The switch is finish only for the field value its `idle` case maps; busy and retry keep the async send.
      "session.status": { path: ["properties", "status", "type"], values: ["idle"] }
    });
  });

  it("follows the dialect: finish events, aliases, finish cases and a finish otherwise join, a demoted one leaves", () => {
    const events: Record<string, HookEventSpec> = structuredClone(piHookDialect.events);
    events.turn_end = { lifecycle: { phase: "finish", scope: "turn" } };
    events.session_shutdown = { ...events.session_shutdown!, aliases: ["shutdown"] };
    events.agent_end = { lifecycle: { phase: "activity" } };
    // A switch whose `otherwise` is finish: a missing field or a value outside the cases stays finish.
    events.agent_settled = {
      lifecycle: {
        field: ["reason"],
        cases: { busy: { phase: "start" } },
        otherwise: { phase: "finish", scope: "turn" }
      }
    };
    // A switch with one finish case and a non-finish `otherwise`: only that case value is finish.
    events.ui_prompt_start = {
      lifecycle: {
        field: ["phase"],
        cases: { open: { phase: "start" }, close: { phase: "finish", scope: "turn" } },
        otherwise: { phase: "unknown" }
      }
    };
    expect(finishSelectorsOf(events)).toEqual({
      turn_end: null,
      session_shutdown: null,
      shutdown: null,
      agent_settled: { path: ["reason"], values: [], others: ["busy"], otherwise: true },
      ui_prompt_start: { path: ["phase"], values: ["close"] }
    });
  });

  it("hands the derived finish selectors to both generated bridges, whose shipped source pins the 5 s timeout", () => {
    const home = testHome();
    const context = { home: home.home, env: home.env };
    const registrations = (agent: "opencode" | "pi", events: readonly string[]) =>
      events.map((event) => ({ event, command: "hook", agents: [agent] }));
    const finishOf = (content: string): Record<string, unknown> => {
      const match = /^const FINISH = (\{.*\})$/m.exec(content);
      if (match === null) {
        throw new Error("the generated bridge has no FINISH record");
      }
      return JSON.parse(match[1]!) as Record<string, unknown>;
    };
    const [opencode] = opencodeInstallAdapter.renderHooks(
      "native-plugin",
      registrations("opencode", ["session.idle", "file.edited"]),
      { owner: "demo-app", version: "1", digest: "d" },
      context
    );
    const [pi] = piInstallAdapter.renderHooks(
      "native-plugin",
      registrations("pi", ["agent_end", "turn_start"]),
      { owner: "demo-app", version: "1", digest: "d" },
      context
    );
    if (typeof opencode?.content !== "string" || typeof pi?.content !== "string") {
      throw new Error("the bridges did not render files");
    }
    expect(finishOf(opencode.content)).toEqual(finishSelectorsOf(opencodeHookDialect.events));
    expect(finishOf(pi.content)).toEqual(finishSelectorsOf(piHookDialect.events));
    expect(opencode.content).toContain(SHIPPED_TIMEOUT);
    expect(pi.content).toContain(SHIPPED_TIMEOUT);
  });

  it("opencode: a switch event forwards busy and retry without waiting and waits for idle", async () => {
    const home = testHome();
    const { hooksFor, log } = await forwardedBridge(home, ["session.status", "file.edited"]);
    const work = await hooksFor("/u/me/work");
    await work.event({ event: { type: "file.edited", properties: {} } });
    await work.event({ event: { type: "session.status", properties: { status: { type: "idle" } } } });
    await work.event({ event: { type: "session.status", properties: { status: { type: "busy" } } } });
    await work.event({ event: { type: "session.status", properties: { status: { type: "retry" } } } });
    // A payload without the switch field reads as the `otherwise` mapping, which is not finish here.
    await work.event({ event: { type: "session.status", properties: {} } });
    expect(log.waited).toEqual([false, true, false, false, false]);
    expect(
      log.payloads.map(
        (payload) => readHookEvent("opencode", payload, {}, { providers: { hooks: testHooks } }).nativeEvent
      )
    ).toEqual(["file.edited", "session.status", "session.status", "session.status", "session.status"]);
  });

  it("Pi: forwards a non-finish event without waiting and waits for a finish one", async () => {
    const home = testHome();
    const { handlers, log } = await forwardedPi(home, ["agent_end", "session_start"]);
    const ctx = { cwd: "/u/me/work", sessionManager: { getSessionId: () => "pi-1" } };
    await handlers.get("session_start")!({ type: "session_start" }, ctx);
    await handlers.get("agent_end")!({ type: "agent_end" }, ctx);
    expect(log.waited).toEqual([false, true]);
  });

  it("Pi: a finish handler resolves once its command has exited, a non-finish one before that", async () => {
    const home = testHome();
    const { handlers, log } = await forwardedPi(home, ["agent_end", "session_start"]);
    log.hold();
    const ctx = { cwd: "/u/me/work" };
    let finished = false;
    const finish = handlers.get("agent_end")!({ type: "agent_end" }, ctx).then(() => (finished = true));
    await new Promise((resolve) => setImmediate(resolve));
    // The finish command has not exited, so its handler is still pending.
    expect(finished).toBe(false);
    await handlers.get("session_start")!({ type: "session_start" }, ctx);
    expect(finished).toBe(false);
    expect(log.payloads).toHaveLength(2);
    log.exitAll();
    expect(await finish).toBe(true);
  });

  it("opencode: a finish command holds back the sends after it, a tool hook's included, without holding the tool hook up", async () => {
    const home = testHome();
    const { hooksFor, log } = await forwardedBridge(home, ["session.idle", "tool.execute.before", "file.edited"]);
    log.hold();
    const work = await hooksFor("/u/me/work");
    const idle = work.event({ event: { type: "session.idle", properties: {} } });
    await new Promise((resolve) => setImmediate(resolve));
    // opencode does not await an event hook, so the bridge itself keeps the later sends back, and it awaits a tool
    // hook on the tool's own path, so that hook resolves at once while only its send waits.
    const before = await Promise.race([
      work["tool.execute.before"]({ tool: "bash" }).then(
        () => "resolved",
        (error: unknown) => `rejected: ${String(error)}`
      ),
      new Promise((resolve) => setTimeout(() => resolve("held by the finish command"), 500))
    ]);
    expect(before).toBe("resolved");
    const edited = work.event({ event: { type: "file.edited", properties: {} } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(log.payloads.map((payload) => (payload as { type: string }).type)).toEqual(["session.idle"]);
    log.exitAll();
    await Promise.all([idle, edited]);
    expect(log.payloads.map((payload) => (payload as { type: string }).type)).toEqual([
      "session.idle",
      "tool.execute.before",
      "file.edited"
    ]);
    expect(log.waited).toEqual([true, false, false]);
  });

  it("Pi: a payload that throws while the handler builds it still resolves the handler", async () => {
    const home = testHome();
    // A synthetic switch selector, as the built-in Pi dialect has none: any field read must stay fail-open too.
    const source = piBridgeSource("demo-app", "hook", ["poll_end"], {
      poll_end: { path: ["result"], values: [], others: ["ok"], otherwise: true }
    });
    const { log, module } = await bridgeModule<{ default: (pi: object) => void }>(home, source, "extension.ts");
    const handlers = new Map<string, (event: object, ctx: object) => Promise<void>>();
    module.default({
      on: (name: string, handler: (event: object, ctx: object) => Promise<void>) => handlers.set(name, handler)
    });
    const throwingResult = {};
    Object.defineProperty(throwingResult, "result", {
      enumerable: true,
      get() {
        throw new Error("result");
      }
    });
    const outcome = await outcomeOf(handlers.get("poll_end")!(throwingResult, { cwd: "/u/me/work" }));
    expect(outcome).toBe("resolved");
    expect(log.payloads).toEqual([]);
  });

  it("opencode: an otherwise-finish switch waits off its listed values and not on them", async () => {
    const home = testHome();
    const source = opencodeBridgeSource("demo-app", "hook", ["poll_end"], {
      poll_end: { path: ["properties", "result"], values: ["done"], others: ["ok"], otherwise: true }
    });
    const { log, module } = await bridgeModule<OpencodePlugin>(home, source, "bridge.mjs");
    const work = await module.AgentKitHooks({ directory: "/u/me/work" });
    // A listed non-finish case value keeps the unwaited send; anything else reads as the finish `otherwise`.
    await work.event({ event: { type: "poll_end", properties: { result: "ok" } } });
    await work.event({ event: { type: "poll_end", properties: { result: "done" } } });
    await work.event({ event: { type: "poll_end", properties: { result: "weird" } } });
    await work.event({ event: { type: "poll_end", properties: {} } });
    expect(log.waited).toEqual([false, true, true, true]);
  });

  it("Pi: an otherwise-finish switch waits off its listed values and not on them", async () => {
    const home = testHome();
    const source = piBridgeSource("demo-app", "hook", ["poll_end"], {
      poll_end: { path: ["result"], values: ["done"], others: ["ok"], otherwise: true }
    });
    const { log, module } = await bridgeModule<{ default: (pi: object) => void }>(home, source, "extension.ts");
    const handlers = new Map<string, (event: object, ctx: object) => Promise<void>>();
    module.default({
      on: (name: string, handler: (event: object, ctx: object) => Promise<void>) => handlers.set(name, handler)
    });
    const ctx = { cwd: "/u/me/work", sessionManager: { getSessionId: () => "pi-1" } };
    await handlers.get("poll_end")!({ type: "poll_end", result: "ok" }, ctx);
    await handlers.get("poll_end")!({ type: "poll_end", result: "done" }, ctx);
    await handlers.get("poll_end")!({ type: "poll_end", result: "weird" }, ctx);
    await handlers.get("poll_end")!({ type: "poll_end" }, ctx);
    expect(log.waited).toEqual([false, true, true, true]);
  });

  it("opencode: a waited-for send whose command exits non-zero still resolves the callback", async () => {
    const home = testHome();
    // A command that cannot start takes the same path: under `shell: true` the shell exits 127.
    home.command("exit3", 'process.stdin.resume(); process.stdin.on("end", () => process.exit(3));');
    await install(
      home,
      {
        owner: "demo-app",
        version: "1",
        digest: "d",
        artifacts: [
          {
            type: "hooks",
            command: `${home.shellCommand("exit3")} --agent {agent}`,
            events: { opencode: ["session.idle"] }
          }
        ]
      },
      "opencode"
    );
    const module = (await import(pathToFileURL(home.path(".config/opencode/plugins/demo-app.js")).href)) as Record<
      string,
      (input: object) => Promise<Record<string, (arg: object) => Promise<void>>>
    >;
    const hooks = await module.AgentKitHooks!({ directory: "/u/me/work" });
    const outcome = await hooks.event!({ event: { type: "session.idle", properties: {} } }).then(
      () => "resolved",
      (error: unknown) => `rejected: ${String(error)}`
    );
    expect(outcome).toBe("resolved");
  });

  it(
    "opencode: the cutoff ends a finish command that never exits",
    async () => {
      const home = testHome();
      const { children, heldMs } = await runFinish(home, "opencode", NEVER_EXITS, "session.idle", SHORT_TIMEOUT_MS);
      // Held for the whole timeout, so no later event overtakes it, and no longer than the cutoff's kill takes.
      expect(heldMs).toBeGreaterThanOrEqual(SHORT_TIMEOUT_MS - 50);
      expect(heldMs).toBeLessThan(SHORT_TIMEOUT_MS + CUTOFF_SLACK_MS);
      await expectCutOff(children);
    },
    CUTOFF_MS
  );

  it(
    "opencode: the cutoff ends a finish command's whole process tree",
    async () => {
      const home = testHome();
      const { children, heldMs } = await runFinish(
        home,
        "opencode",
        spawnsChildCommand(home),
        "session.idle",
        TREE_TIMEOUT_MS
      );
      expect(heldMs).toBeGreaterThanOrEqual(TREE_TIMEOUT_MS - 50);
      expect(heldMs).toBeLessThan(TREE_TIMEOUT_MS + CUTOFF_SLACK_MS);
      // Neither the command nor the child it started outlives the cutoff.
      const tree = treeOf(home);
      await expectGone(tree.hook);
      await expectGone(tree.child);
      await expectCutOff(children);
    },
    TREE_TIMEOUT_MS + CUTOFF_MS
  );

  it("Pi: a waited-for send whose command exits non-zero still resolves the handler", async () => {
    const home = testHome();
    // A command that cannot start takes the same path: under `shell: true` the shell exits 127.
    home.command("exit3", 'process.stdin.resume(); process.stdin.on("end", () => process.exit(3));');
    await install(
      home,
      {
        owner: "demo-app",
        version: "1",
        digest: "d",
        artifacts: [
          { type: "hooks", command: `${home.shellCommand("exit3")} --agent {agent}`, events: { pi: ["agent_end"] } }
        ]
      },
      "pi"
    );
    const module = (await import(pathToFileURL(home.path(".pi/agent/extensions/demo-app.ts")).href)) as {
      default: (pi: object) => void;
    };
    const handlers = new Map<string, (event: object, ctx: object) => Promise<void>>();
    module.default({
      on: (type: string, handler: (event: object, ctx: object) => Promise<void>) => handlers.set(type, handler)
    });
    const outcome = await handlers.get("agent_end")!({ type: "agent_end" }, { cwd: "/u/me/work" }).then(
      () => "resolved",
      (error: unknown) => `rejected: ${String(error)}`
    );
    expect(outcome).toBe("resolved");
  });

  it(
    "Pi: the cutoff ends a finish command that never exits",
    async () => {
      const home = testHome();
      const { children, heldMs } = await runFinish(home, "pi", NEVER_EXITS, "agent_end", SHORT_TIMEOUT_MS);
      expect(heldMs).toBeGreaterThanOrEqual(SHORT_TIMEOUT_MS - 50);
      expect(heldMs).toBeLessThan(SHORT_TIMEOUT_MS + CUTOFF_SLACK_MS);
      await expectCutOff(children);
    },
    CUTOFF_MS
  );

  it(
    "Pi: the cutoff ends a finish command's whole process tree",
    async () => {
      const home = testHome();
      const { children, heldMs } = await runFinish(home, "pi", spawnsChildCommand(home), "agent_end", TREE_TIMEOUT_MS);
      expect(heldMs).toBeGreaterThanOrEqual(TREE_TIMEOUT_MS - 50);
      expect(heldMs).toBeLessThan(TREE_TIMEOUT_MS + CUTOFF_SLACK_MS);
      // Neither the command nor the child it started outlives the cutoff.
      const tree = treeOf(home);
      await expectGone(tree.hook);
      await expectGone(tree.child);
      await expectCutOff(children);
    },
    TREE_TIMEOUT_MS + CUTOFF_MS
  );
});
