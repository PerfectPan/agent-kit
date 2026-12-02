import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "@effect/vitest";
import type { TranscriptStreamPart } from "@rivus/agent-kit-sessions/public";
import { NodePlatformLive } from "@rivus/agent-kit-platform-node/public/effect";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { afterEach } from "vite-plus/test";

import { probeAgent, SessionBindingStore } from "../src/public.js";
import {
  connectFake,
  eventTexts,
  eventually,
  fakeProfile,
  removeWorkDirs,
  TestLive,
  text,
  workDir
} from "./support.js";

afterEach(() => {
  removeWorkDirs();
});

const run = (parts: Stream.Stream<TranscriptStreamPart, unknown>) => Stream.runCollect(parts);

describe("starting and stopping the agent", () => {
  it.effect("S87: a program that cannot start is AgentUnavailable", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(connectFake({ profile: { command: "/no/such/acp-agent", args: [] } }));
      expect(Exit.isFailure(exit) && Exit.findErrorOption(exit)).toMatchObject({
        value: { _tag: "AgentUnavailable", command: "/no/such/acp-agent" }
      });
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("S87: an agent that exits or speaks another protocol version fails the handshake", () =>
    Effect.gen(function* () {
      const exited = yield* Effect.exit(connectFake({ fake: { FAKE_ACP_INITIALIZE: "exit" } }));
      expect(Exit.isFailure(exited) && Exit.findErrorOption(exited)).toMatchObject({
        value: { _tag: "HandshakeFailed", reason: "exited" }
      });
      const version = yield* Effect.exit(connectFake({ fake: { FAKE_ACP_INITIALIZE: "protocol-2" } }));
      expect(Exit.isFailure(version) && Exit.findErrorOption(version)).toMatchObject({
        value: { _tag: "HandshakeFailed", reason: "protocol-version" }
      });
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("S87: the handshake deadline is the handshake timeout, on the Effect clock", () =>
    Effect.gen(function* () {
      const connecting = yield* connectFake({ fake: { FAKE_ACP_INITIALIZE: "hang" }, handshakeTimeoutMs: 2_000 }).pipe(
        Effect.exit,
        Effect.forkChild
      );
      yield* TestClock.adjust(1_999);
      expect(connecting.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(1);
      const exit = yield* Fiber.join(connecting);
      expect(Exit.isFailure(exit) && Exit.findErrorOption(exit)).toMatchObject({
        value: { _tag: "HandshakeFailed", reason: "timeout" }
      });
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("bounds session/new with the request timeout", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake({ fake: { FAKE_ACP_NEW: "hang" }, requestTimeoutMs: 1_000 });
      const opening = yield* connection.newSession().pipe(Effect.exit, Effect.forkChild);
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 100)));
      yield* TestClock.adjust(1_000);
      const exit = yield* Fiber.join(opening);
      expect(Exit.isFailure(exit) && Exit.findErrorOption(exit)).toMatchObject({
        value: { _tag: "AcpTimeout", method: "session/new", timeoutMs: 1_000 }
      });
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  const startTurn = (parts: Stream.Stream<TranscriptStreamPart, unknown>) =>
    Effect.gen(function* () {
      const collected: TranscriptStreamPart[] = [];
      const fiber = yield* Stream.runForEach(
        Stream.tap(parts, (part) => Effect.sync(() => collected.push(part))),
        () => Effect.void
      ).pipe(Effect.exit, Effect.forkChild);
      return { parts: collected, fiber };
    });

  const said = (parts: readonly TranscriptStreamPart[], words: string) => () =>
    parts.some((part) => part.type === "text-delta" && part.delta.includes(words));

  it.effect("refuses a session of a single-session agent while a turn runs elsewhere", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake({ profile: { sessions: "single" } });
      const busy = yield* connection.newSession();
      const turn = yield* startTurn(busy.prompt([text("hang")]));
      yield* eventually(said(turn.parts, "working"));
      const exit = yield* connection.newSession().pipe(Effect.exit);
      expect(Exit.isFailure(exit) && Exit.findErrorOption(exit)).toMatchObject({
        value: { _tag: "TurnActive", agent: "fake-agent", sessionId: busy.sessionId }
      });
      // Once the turn ends, a second session opens again.
      yield* busy.cancel();
      expect(yield* Fiber.join(turn.fiber)).toEqual(Exit.void);
      const second = yield* connection.newSession();
      expect(second.sessionId).not.toBe(busy.sessionId);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("keeps allowing a second session while a turn runs when sessions are multi", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const busy = yield* connection.newSession();
      const turn = yield* startTurn(busy.prompt([text("hang")]));
      yield* eventually(said(turn.parts, "working"));
      const second = yield* connection.newSession();
      expect(second.sessionId).not.toBe(busy.sessionId);
      yield* busy.cancel();
      expect(yield* Fiber.join(turn.fiber)).toEqual(Exit.void);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("refuses a turn that starts while a session opens on a single-session agent", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake({
        profile: { sessions: "single" },
        fake: { FAKE_ACP_NEW: "hang-later" },
        requestTimeoutMs: 1_000
      });
      const first = yield* connection.newSession();
      // The second open hangs until its timeout; pi-acp would close the first session's subprocess mid-open.
      const opening = yield* connection.newSession().pipe(Effect.exit, Effect.forkChild);
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 100)));
      const refused = yield* first.prompt([text("hang")]).pipe(Stream.runCollect, Effect.exit);
      expect(Exit.isFailure(refused) && Exit.findErrorOption(refused)).toMatchObject({
        value: { _tag: "TurnActive", agent: "fake-agent" }
      });
      yield* TestClock.adjust(1_000);
      expect(Exit.isFailure(yield* Fiber.join(opening))).toBe(true);
      // A timeout leaves the remote open unaccounted — pi-acp can still complete it and close the first session —
      // so the connection itself ends instead of risking a stranded turn.
      expect(yield* connection.ended).toMatchObject({ agent: "fake-agent", reason: "open-unsettled" });
      expect(Exit.isFailure(yield* first.prompt([text("next")]).pipe(Stream.runCollect, Effect.exit))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("releases the open claim when the agent supports no load", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake({ profile: { sessions: "single" } });
      const session = yield* connection.newSession();
      const refused = yield* connection.loadSession({ sessionId: "fake-session-9" }).pipe(Effect.exit);
      expect(Exit.isFailure(refused) && Exit.findErrorOption(refused)).toMatchObject({
        value: { _tag: "LoadUnsupported", agent: "fake-agent" }
      });
      // The claim never leaked: turns still start.
      expect(eventTexts(yield* Stream.runCollect(session.prompt([text("next")])))).toEqual(["turn 1: next"]);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("keeps the open claim while an interrupted load's request still runs", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake({
        profile: { sessions: "single" },
        fake: { FAKE_ACP_LOAD: "hang" },
        requestTimeoutMs: 1_000
      });
      const session = yield* connection.newSession();
      const loading = yield* connection.loadSession({ sessionId: "unknown-session" }).pipe(Effect.forkChild);
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 100)));
      yield* Fiber.interrupt(loading);
      // The load request still runs in the connection's scope, so a turn refuses until the open settles.
      const refused = yield* session.prompt([text("next")]).pipe(Stream.runCollect, Effect.exit);
      expect(Exit.isFailure(refused) && Exit.findErrorOption(refused)).toMatchObject({
        value: { _tag: "TurnActive", agent: "fake-agent" }
      });
      yield* TestClock.adjust(1_000);
      expect(yield* connection.ended).toMatchObject({ reason: "open-unsettled" });
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("ends the connection when an interrupted session open leaves the remote unaccounted", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake({
        profile: { sessions: "single" },
        fake: { FAKE_ACP_NEW: "hang" },
        requestTimeoutMs: 1_000
      });
      const opening = yield* connection.newSession().pipe(Effect.forkChild);
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 100)));
      yield* Fiber.interrupt(opening);
      expect(yield* connection.ended).toMatchObject({ reason: "open-unsettled" });
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );
});

describe("probeAgent", () => {
  it.effect("reports ready, needs-login or unavailable from a trial session", () =>
    Effect.gen(function* () {
      const probe = (options: { fake?: Record<string, string>; command?: string }) =>
        probeAgent("fake-agent", {
          cwd: workDir(),
          env: { ...options.fake },
          providers: {
            acp: { "fake-agent": fakeProfile(options.command === undefined ? {} : { command: options.command }) }
          }
        });
      expect(yield* probe({})).toMatchObject({
        status: "ready",
        agentInfo: { name: "fake-agent", version: "1.2.3" },
        features: { image: true }
      });
      expect(yield* probe({ fake: { FAKE_ACP_AUTH: "required" } })).toEqual({
        status: "needs-login",
        agentInfo: { name: "fake-agent", version: "1.2.3" },
        authMethods: [{ id: "fake-login", name: "Fake login" }]
      });
      expect(yield* probe({ command: "/no/such/acp-agent" })).toMatchObject({
        status: "unavailable",
        error: { _tag: "AgentUnavailable" }
      });
    }).pipe(Effect.provide(TestLive))
  );
});

describe("client file calls", () => {
  it.effect("S85: serve the session directory only, after links are resolved", () =>
    Effect.gen(function* () {
      const base = workDir();
      const root = join(base, "root");
      const outside = join(base, "outside");
      mkdirSync(root);
      mkdirSync(outside);
      writeFileSync(join(root, "inside.txt"), "line 1\nline 2\nline 3");
      writeFileSync(join(outside, "secret.txt"), "nothing to see");
      writeFileSync(join(root, "..notes.md"), "an ordinary name");
      symlinkSync(join(outside, "secret.txt"), join(root, "escape.txt"));
      symlinkSync(join(outside, "missing.txt"), join(root, "dangling.txt"));
      symlinkSync(outside, join(root, "out-dir"));
      mkdirSync(join(root, "sub"));
      const connection = yield* connectFake({ cwd: root, fileSystem: { read: true, write: true } });
      const session = yield* connection.newSession();
      const say = (command: string) =>
        Effect.map(run(session.prompt([text(command)])), (parts) => eventTexts(parts)[0]);
      const outsideOf = /^refused .*outside the session directory/;
      // Windows resolves `..` lexically, before the links before it, so `out-dir/..` and `missing/..` are the session
      // directory there, not the link target's parent or an unresolved directory. See `clientPathVerdict`.
      const lexicalDotDot = process.platform === "win32";

      expect(yield* say(`read ${root}/inside.txt`)).toBe("read line 1\nline 2\nline 3");
      expect(yield* say(`read ${root}/inside.txt 2 1`)).toBe("read line 2");
      expect(yield* say(`read ${root}/..notes.md`)).toBe("read an ordinary name");
      expect(yield* say(`read ${outside}/secret.txt`)).toMatch(outsideOf);
      expect(yield* say(`read ${root}/escape.txt`)).toMatch(outsideOf);
      expect(yield* say("read relative.txt")).toMatch(/^refused .*not an absolute path/);
      expect(yield* say(`read ${root}/nothing.txt`)).toMatch(/^refused .*Resource not found/);
      // `..` as sent, resolved the way the file system does: after the links before it, or lexically on Windows,
      // where `out-dir/..` names a missing file inside the session directory.
      expect(yield* say(`read ${root}/sub/../inside.txt`)).toBe("read line 1\nline 2\nline 3");
      expect(yield* say(`read ${root}/sub/../../outside/secret.txt`)).toMatch(outsideOf);
      expect(yield* say(`read ${root}/out-dir/../outside/secret.txt`)).toMatch(
        lexicalDotDot ? /^refused Resource not found/ : outsideOf
      );
      expect(yield* say(`read ${root}/out-dir/../root/inside.txt`)).toMatch(
        lexicalDotDot ? /^refused Resource not found/ : /^read line 1\nline 2\nline 3$/
      );

      expect(yield* say(`write ${root}/sub/new.txt fresh text`)).toBe("wrote");
      expect(readFileSync(join(root, "sub", "new.txt"), "utf8")).toBe("fresh text");
      expect(yield* say(`write ${root}/escape.txt overwrite`)).toMatch(outsideOf);
      expect(yield* say(`write ${root}/dangling.txt create`)).toMatch(/^refused .*link to a file that does not exist/);
      expect(yield* say(`write ${root}/out-dir/new.txt create`)).toMatch(outsideOf);
      // On Windows the next two target the session directory itself: its missing `outside` directory fails the first
      // write with a plain error, which the agent gets as `Internal error`, and the second creates the file inside.
      expect(yield* say(`write ${root}/out-dir/../outside/new.txt create`)).toMatch(
        lexicalDotDot ? /^refused Internal error$/ : outsideOf
      );
      expect(yield* say(`write ${root}/missing/../new.txt create`)).toMatch(
        lexicalDotDot ? /^wrote$/ : /^refused .*directory that does not exist/
      );
      expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("nothing to see");
      expect(existsSync(join(outside, "new.txt"))).toBe(false);
      expect(existsSync(join(root, "new.txt"))).toBe(lexicalDotDot);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("are not offered unless asked for", () =>
    Effect.gen(function* () {
      const root = workDir();
      writeFileSync(join(root, "inside.txt"), "text");
      const connection = yield* connectFake({ cwd: root });
      const session = yield* connection.newSession();
      const parts = yield* run(session.prompt([text(`read ${join(root, "inside.txt")}`)]));
      expect(eventTexts(parts)[0]).toMatch(/^refused .*Method not found/);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );
});

describe("session bindings", () => {
  it.effect("S86: a session bound to a key is loaded on a later connection, without its replay", () =>
    Effect.gen(function* () {
      const state = join(workDir(), "agent-state.json");
      const fake = { FAKE_ACP_LOAD: "load", FAKE_ACP_STATE: state };
      const cwd = workDir();
      const sessionId = yield* Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* connectFake({ fake, cwd });
          const session = yield* connection.newSession({ sessionKey: "chat:1" });
          yield* run(session.prompt([text("hello")]));
          return session.sessionId;
        })
      );
      const store = yield* SessionBindingStore;
      expect(yield* store.get("chat:1")).toEqual({ sessionKey: "chat:1", agent: "fake-agent", sessionId, cwd });

      const connection = yield* connectFake({ fake });
      const loaded = yield* connection.loadSession({ sessionKey: "chat:1" });
      expect(loaded.sessionId).toBe(sessionId);
      const parts = yield* run(loaded.prompt([text("inspect")]));
      expect(eventTexts(parts, "user")).toEqual([]);
      expect(JSON.parse(eventTexts(parts)[0] ?? "{}").cwd).toBe(cwd);
      expect(yield* connection.loadSession({ sessionKey: "chat:1" })).toMatchObject({ sessionId });

      const missing = yield* Effect.exit(connection.loadSession({ sessionKey: "chat:2" }));
      expect(Exit.isFailure(missing) && Exit.findErrorOption(missing)).toMatchObject({
        value: { _tag: "BindingNotFound", sessionKey: "chat:2" }
      });
      const unknown = yield* Effect.exit(connection.loadSession({ sessionId: "never-created" }));
      expect(Exit.isFailure(unknown) && Exit.findErrorOption(unknown)).toMatchObject({
        value: { _tag: "AcpRequestFailed", method: "session/load" }
      });
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("detach forgets an open session locally, so a reload sends session/load with new MCP servers", () =>
    Effect.gen(function* () {
      const mcpA = [{ name: "tools-a", command: "/opt/a", args: [], env: [] }];
      const mcpB = [{ name: "tools-b", command: "/opt/b", args: [], env: [] }];
      const stderr: string[] = [];
      const connection = yield* connectFake({
        fake: { FAKE_ACP_LOAD: "load" },
        mcpServers: mcpA,
        onStderr: (text) => {
          stderr.push(text);
        }
      });
      const session = yield* connection.newSession();
      const first = JSON.parse(eventTexts(yield* run(session.prompt([text("inspect")])))[0] ?? "{}");
      expect(first.mcpServers).toEqual(mcpA);

      yield* session.detach();
      expect((yield* session.snapshot).state).toBe("closed");
      // The agent kept the session and heard no session/close; the reload re-sent session/load, and the agent
      // recorded the new MCP servers of that call.
      const reloaded = yield* connection.loadSession({ sessionId: session.sessionId }, { mcpServers: mcpB });
      const report = JSON.parse(eventTexts(yield* run(reloaded.prompt([text("inspect")])))[0] ?? "{}");
      expect(report.mcpServers).toEqual(mcpB);
      expect(report.loads).toBe(1);
      expect(stderr.join("")).not.toContain(`closed ${session.sessionId}`);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("detach keeps the unsent first-block system prompt for the reload", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake({
        fake: { FAKE_ACP_LOAD: "load" },
        profile: { systemPrompt: { in: "first-block" } }
      });
      const session = yield* connection.newSession({ systemPrompt: "be brief" });
      yield* session.detach();
      const reloaded = yield* connection.loadSession({ sessionId: session.sessionId });
      const report = JSON.parse(eventTexts(yield* run(reloaded.prompt([text("inspect")])))[0] ?? "{}");
      // The prompt the session never sent goes out with the reload's first prompt, as it would have originally.
      expect(report.prompt).toEqual([
        { type: "text", text: "be brief\n\n" },
        { type: "text", text: "inspect" }
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("sends one session/load for concurrent loads of a session, which share it", () =>
    Effect.gen(function* () {
      const state = join(workDir(), "agent-state.json");
      const sessionId = yield* Effect.scoped(
        Effect.flatMap(connectFake({ fake: { FAKE_ACP_STATE: state } }), (connection) =>
          Effect.map(connection.newSession(), (session) => session.sessionId)
        )
      );
      const connection = yield* connectFake({ fake: { FAKE_ACP_LOAD: "load", FAKE_ACP_STATE: state } });
      const [first, second] = yield* Effect.all(
        [connection.loadSession({ sessionId }), connection.loadSession({ sessionId })],
        { concurrency: "unbounded" }
      );
      const report = JSON.parse(eventTexts(yield* run(first.prompt([text("inspect")])))[0] ?? "{}");
      expect(report.loads).toBe(1);
      expect((yield* second.snapshot).turns).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.live("fails a load during or after closing the connection with ConnectionClosed instead of waiting", () =>
    Effect.gen(function* () {
      const state = join(workDir(), "agent-state.json");
      const sessionId = yield* Effect.scoped(
        Effect.flatMap(connectFake({ fake: { FAKE_ACP_STATE: state } }), (connection) =>
          Effect.map(connection.newSession(), (session) => session.sessionId)
        )
      );
      const load = (connection: Effect.Success<ReturnType<typeof connectFake>>) =>
        connection.loadSession({ sessionId }).pipe(Effect.flip, Effect.timeoutOption(5_000));

      // The agent ignores SIGTERM, so closing waits for the platform's SIGKILL while the loads run.
      const closing = yield* connectFake({
        fake: { FAKE_ACP_LOAD: "load", FAKE_ACP_STATE: state, FAKE_ACP_IGNORE_SIGTERM: "1" }
      });
      const close = yield* closing.close().pipe(Effect.forkChild);
      yield* Effect.sleep(50);
      expect(yield* load(closing)).toMatchObject({ value: { _tag: "ConnectionClosed", reason: "closed" } });
      expect(yield* load(closing)).toMatchObject({ value: { _tag: "ConnectionClosed" } });
      yield* Fiber.join(close);
      expect(yield* load(closing)).toMatchObject({ value: { _tag: "ConnectionClosed" } });

      const closed = yield* connectFake({ fake: { FAKE_ACP_LOAD: "load", FAKE_ACP_STATE: state } });
      yield* closed.close();
      expect(yield* load(closed)).toMatchObject({ value: { _tag: "ConnectionClosed", reason: "closed" } });
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("binds a key to a session that is already open and returns a handle carrying it", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake({ fake: { FAKE_ACP_LOAD: "load" } });
      const opened = yield* connection.newSession();
      expect(opened.sessionKey).toBeUndefined();
      const keyed = yield* connection.loadSession({ sessionId: opened.sessionId, sessionKey: "chat:9" });
      expect(keyed.sessionKey).toBe("chat:9");
      expect(yield* (yield* SessionBindingStore).get("chat:9")).toMatchObject({ sessionId: opened.sessionId });
      expect((yield* connection.loadSession({ sessionKey: "chat:9" })).sessionKey).toBe("chat:9");
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("loads with session/resume when the agent only supports that, and refuses when it supports neither", () =>
    Effect.gen(function* () {
      const state = join(workDir(), "agent-state.json");
      const sessionId = yield* Effect.scoped(
        Effect.flatMap(connectFake({ fake: { FAKE_ACP_STATE: state } }), (connection) =>
          Effect.map(connection.newSession(), (session) => session.sessionId)
        )
      );
      const resuming = yield* connectFake({ fake: { FAKE_ACP_LOAD: "resume", FAKE_ACP_STATE: state } });
      expect((yield* resuming.loadSession({ sessionId })).sessionId).toBe(sessionId);
      const neither = yield* connectFake({ fake: { FAKE_ACP_STATE: state } });
      const refused = yield* Effect.exit(neither.loadSession({ sessionId }));
      expect(Exit.isFailure(refused) && Exit.findErrorOption(refused)).toMatchObject({
        value: { _tag: "LoadUnsupported", sessionId }
      });
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("refuses a session key without a binding store and opens the session without one", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const keyed = yield* Effect.exit(connection.newSession({ sessionKey: "chat:1" }));
      expect(Exit.isFailure(keyed) && Exit.findErrorOption(keyed)).toMatchObject({
        value: { _tag: "SessionBindingStoreFailure", reason: "unavailable" }
      });
      expect((yield* connection.newSession()).sessionId).toMatch(/^fake-session-/);
    }).pipe(Effect.scoped, Effect.provide(NodePlatformLive))
  );
});
