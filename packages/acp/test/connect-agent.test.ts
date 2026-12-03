import { describe, expect, it } from "@effect/vitest";
import { isAgentKitError } from "@rivus/agent-kit-catalog/public";
import { foldStreamParts, type TranscriptStreamPart } from "@rivus/agent-kit-sessions/public";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { afterEach } from "vite-plus/test";

import { connectAgent, optionOfKind, type PromptBlock } from "../src/public.js";
import { connectFake, eventTexts, removeWorkDirs, TestLive, text, untilState, workDir } from "./support.js";

afterEach(() => {
  removeWorkDirs();
});

const run = (parts: Stream.Stream<TranscriptStreamPart, unknown>) => Stream.runCollect(parts);

/**
 * The variables libuv copies from the parent process into every Windows child whose environment lacks them, so the
 * agent carries them whatever environment it is given. See `SpawnOptions.env` in `@rivus/agent-kit-platform`.
 */
const WINDOWS_REQUIRED_ENV = new Set([
  "HOMEDRIVE",
  "HOMEPATH",
  "LOGONSERVER",
  "PATH",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "USERDOMAIN",
  "USERNAME",
  "USERPROFILE",
  "WINDIR"
]);

/** The parts a turn delivered before its outcome, and whether the prompt failed. */
const collectTurn = (parts: Stream.Stream<TranscriptStreamPart, unknown>) =>
  Effect.gen(function* () {
    const collected: TranscriptStreamPart[] = [];
    const exit = yield* Effect.exit(
      Stream.runForEach(
        Stream.tap(parts, (part) => Effect.sync(() => collected.push(part))),
        () => Effect.void
      )
    );
    return { parts: collected, failed: Exit.isFailure(exit) };
  });

describe("connectAgent", () => {
  it.effect("completes the handshake and reports the agent", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      expect(connection.agentInfo).toEqual({ name: "fake-agent", version: "1.2.3" });
      expect(connection.features).toMatchObject({ loadSession: false, image: true, mcpHttp: true, mcpSse: false });
      expect(connection.authMethods).toEqual([{ id: "fake-login", name: "Fake login" }]);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("S80: the agent receives only the environment it is given", () =>
    Effect.gen(function* () {
      process.env.ACP_TEST_LEAK = "parent";
      const connection = yield* connectFake({ fake: { FAKE_ACP_MARK: "given" } });
      const session = yield* connection.newSession();
      const parts = yield* run(session.prompt([text("inspect")]));
      const report = JSON.parse(eventTexts(parts)[0] ?? "{}") as { env: string[] };
      const names = report.env.filter((name) => process.platform !== "win32" || !WINDOWS_REQUIRED_ENV.has(name));
      expect(names).toContain("FAKE_ACP_MARK");
      expect(names).not.toContain("ACP_TEST_LEAK");
      expect(names).not.toContain("PATH");
    }).pipe(
      Effect.scoped,
      Effect.provide(TestLive),
      Effect.ensuring(Effect.sync(() => delete process.env.ACP_TEST_LEAK))
    )
  );

  it.effect("streams a running tool call's output so far as tool-output-partial parts", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const session = yield* connection.newSession();
      const parts = yield* run(session.prompt([text("partial")]));
      const deltas = parts.filter((part) => part.type !== "event");
      expect(deltas.map((part) => part.type)).toEqual([
        "tool-input-start",
        "tool-input-available",
        "tool-output-partial",
        "tool-output-partial",
        "tool-output-available",
        "finish"
      ]);
      expect(deltas.filter((part) => part.type === "tool-output-partial").map((part) => part.output)).toEqual([
        "compiled src",
        "linked"
      ]);
      expect(
        deltas.flatMap((part) =>
          part.type === "tool-output-partial"
            ? [["partial", part.output]]
            : part.type === "tool-output-available"
              ? [["final", part.output]]
              : []
        )
      ).toEqual([
        ["partial", "compiled src"],
        ["partial", "linked"],
        ["final", "linked bin/app"]
      ]);
      // Folding the deltas completes the call and its result once; the partials complete no event.
      const events = parts.flatMap((part) => (part.type === "event" ? [part.event.kind] : []));
      expect(events.filter((kind) => kind.startsWith("tool"))).toEqual(["tool_call", "tool_result"]);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("S81: a turn streams deltas and completed events, and folding the deltas gives the same events", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const session = yield* connection.newSession();
      const parts = yield* run(session.prompt([text("echo hello world")]));
      const deltas = parts.filter((part) => part.type !== "event");
      expect(deltas.map((part) => part.type)).toEqual([
        "reasoning-start",
        "reasoning-delta",
        "reasoning-end",
        "text-start",
        "text-delta",
        "text-delta",
        "text-end",
        "tool-input-start",
        "tool-input-available",
        "tool-output-available",
        "update",
        "text-start",
        "text-delta",
        "text-end",
        "finish"
      ]);
      const events = parts.flatMap((part) => (part.type === "event" ? [part.event] : []));
      expect(events.map((event) => [event.kind, event.payload])).toEqual([
        ["reasoning", { text: "thinking about it" }],
        ["assistant", { text: "hello world" }],
        ["tool_call", { callId: "call-1", name: "read_file", args: { path: "a.txt" } }],
        ["tool_result", { callId: "call-1", isError: false, output: "file body" }],
        ["system", { type: "plan" }],
        ["assistant", { text: "done" }],
        [
          "request",
          {
            granularity: "turn",
            finishReason: "end_turn",
            usage: {
              inputTokens: 14,
              outputTokens: 7,
              totalTokens: 21,
              cacheReadTokens: 4,
              reasoningTokens: 2
            }
          }
        ]
      ]);
      expect(events.map((event) => event.seq)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      // Each completed event comes right after the part that completed it.
      const completing = parts.flatMap((part, index) => (part.type === "event" ? [parts[index - 1]?.type] : []));
      expect(completing).toEqual([
        "reasoning-end",
        "text-end",
        "tool-output-available",
        "event",
        "update",
        "text-end",
        "finish"
      ]);
      const timeless = (event: (typeof events)[number]) => ({ ...event, ts: 0 });
      expect(foldStreamParts(deltas).map(timeless)).toEqual(events.map(timeless));
      expect((yield* session.snapshot).state).toBe("ready");
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("runs turns one after another and keeps part ids unique across them", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const session = yield* connection.newSession();
      const first = yield* run(session.prompt([text("first")]));
      const second = yield* run(session.prompt([text("second")]));
      expect(eventTexts(first)).toEqual(["turn 1: first"]);
      expect(eventTexts(second)).toEqual(["turn 2: second"]);
      const ids = [...first, ...second].flatMap((part) => (part.type === "event" ? [part.event.id] : []));
      expect(new Set(ids).size).toBe(ids.length);
      expect((yield* session.snapshot).turns).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  // The idle update is timed by the agent's own clock, so the test waits on the live one.
  it.live("S89: a call whose result lands between turns is emitted with the next turn's parts", () =>
    Effect.gen(function* () {
      const stderr: string[] = [];
      const connection = yield* connectFake({
        fake: { FAKE_ACP_STDERR_LOG: "1" },
        onStderr: (chunk) => {
          stderr.push(chunk);
        }
      });
      const session = yield* connection.newSession();
      const first = yield* collectTurn(session.prompt([text("background-idle")]));
      const callId = `call-bg-idle-${session.sessionId}`;
      expect(
        first.parts.flatMap((part) => (part.type === "event" && part.event.kind === "tool_result" ? [1] : []))
      ).toEqual([]);
      // The completion update goes out while no turn runs; wait until the agent sent it, and a little more for the
      // wire to deliver it, so the next prompt opens with the held update.
      for (let at = 0; at < 500 && !stderr.join("").includes("idle completion sent"); at += 1) {
        yield* Effect.sleep(10);
      }
      yield* Effect.sleep(100);
      const second = yield* collectTurn(session.prompt([text("background-idle")]));
      expect(second.parts.flatMap((part) => (part.type.startsWith("tool-") ? [part.type] : [])).slice(0, 3)).toEqual([
        "tool-input-start",
        "tool-input-available",
        "tool-output-available"
      ]);
      const events = [...first.parts, ...second.parts].flatMap((part) => (part.type === "event" ? [part.event] : []));
      expect(events.filter((event) => event.kind === "tool_call").map((event) => event.payload)).toEqual([
        { callId, name: "run_background", args: { command: "sleep 100" } }
      ]);
      expect(events.filter((event) => event.kind === "tool_result").map((event) => event.payload)).toEqual([
        { callId, isError: false, output: "background done" }
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("S89: a tool call updated after its turn ends is emitted once across the session", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const session = yield* connection.newSession();
      const first = yield* run(session.prompt([text("background")]));
      const second = yield* run(session.prompt([text("background")]));
      const callId = `call-bg-${session.sessionId}`;
      // The call starts in the first turn; the later turn repeats its start so its deltas stay self-contained.
      expect([...first].flatMap((part) => (part.type.startsWith("tool-") ? [part.type] : []))).toEqual([
        "tool-input-start",
        "tool-input-available"
      ]);
      expect([...second].flatMap((part) => (part.type.startsWith("tool-") ? [part.type] : []))).toEqual([
        "tool-input-start",
        "tool-input-available",
        "tool-output-available"
      ]);
      const events = [...first, ...second].flatMap((part) => (part.type === "event" ? [part.event] : []));
      expect(events.filter((event) => event.kind === "tool_call").map((event) => event.payload)).toEqual([
        { callId, name: "run_background", args: { command: "sleep 100" } }
      ]);
      expect(events.filter((event) => event.kind === "tool_result").map((event) => event.payload)).toEqual([
        { callId, isError: false, output: "background done" }
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("keeps the tool state of two sessions apart when both use one call id", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const turnsOf = (handle: {
        prompt: (blocks: readonly PromptBlock[]) => Stream.Stream<TranscriptStreamPart, unknown>;
      }) =>
        Effect.gen(function* () {
          const start = yield* collectTurn(handle.prompt([text("background-shared")]));
          const done = yield* collectTurn(handle.prompt([text("background-shared")]));
          return [...start.parts, ...done.parts];
        });
      const one = yield* connection.newSession();
      const two = yield* connection.newSession();
      // The fake agent names the call `call-bg-shared` in every session, so a tool state shared across sessions
      // would swallow the second session's completion.
      for (const parts of [yield* turnsOf(one), yield* turnsOf(two)]) {
        expect(
          parts.flatMap((part) =>
            part.type === "event" && part.event.kind === "tool_call" ? [part.event.payload] : []
          )
        ).toEqual([{ callId: "call-bg-shared", name: "run_background", args: { command: "sleep 100" } }]);
        expect(
          parts.flatMap((part) =>
            part.type === "event" && part.event.kind === "tool_result" ? [part.event.payload] : []
          )
        ).toEqual([{ callId: "call-bg-shared", isError: false, output: "background done" }]);
      }
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("S89: a failed turn's completed call is not emitted twice, and its event ids stay unique", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const session = yield* connection.newSession();
      const first = yield* collectTurn(session.prompt([text("background-fail")]));
      expect(first.failed).toBe(true);
      const second = yield* collectTurn(session.prompt([text("background-fail")]));
      expect(second.failed).toBe(false);
      // The call and its result went out in the failed turn: the late input update is one for an ended call, which
      // emits nothing.
      expect(second.parts.flatMap((part) => (part.type.startsWith("tool-") ? [part.type] : []))).toEqual([]);
      const callId = `call-bg-${session.sessionId}`;
      const events = [...first.parts, ...second.parts].flatMap((part) => (part.type === "event" ? [part.event] : []));
      expect(events.filter((event) => event.kind === "tool_call").map((event) => event.payload.callId)).toEqual([
        callId
      ]);
      expect(events.filter((event) => event.kind === "tool_result").map((event) => event.payload)).toEqual([
        { callId, isError: false, output: "background done" }
      ]);
      const ids = events.map((event) => event.id);
      expect(new Set(ids).size).toBe(ids.length);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("S89: a failed turn's open text is its own event, and a call left open completes at the next finish", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const session = yield* connection.newSession();
      const first = yield* collectTurn(session.prompt([text("background-text")]));
      expect(first.failed).toBe(true);
      // The partial text is the failed turn's event; the open call gets none.
      expect(
        first.parts.flatMap((part) => (part.type === "event" ? [[part.event.kind, part.event.payload]] : []))
      ).toEqual([["assistant", { text: "partial" }]]);
      const second = yield* collectTurn(session.prompt([text("background-text")]));
      expect(second.failed).toBe(false);
      // The next turn shows only its own text; the still-open call takes its start and input into this turn's deltas
      // before the finish closes it, so the deltas stay self-contained.
      expect(second.parts.flatMap((part) => (part.type.startsWith("tool-") ? [part.type] : []))).toEqual([
        "tool-input-start",
        "tool-input-available"
      ]);
      const callId = `call-bg-${session.sessionId}`;
      const events = [...first.parts, ...second.parts].flatMap((part) => (part.type === "event" ? [part.event] : []));
      expect(events.map((event) => [event.kind, event.payload])).toEqual([
        ["assistant", { text: "partial" }],
        ["assistant", { text: "b" }],
        ["tool_call", { callId, name: "run_background", args: { command: "sleep 100" } }],
        ["request", { granularity: "turn", finishReason: "end_turn" }]
      ]);
      // The whole session's fold still gives exactly its event parts.
      const deltas = [...first.parts, ...second.parts].filter((part) => part.type !== "event");
      const timeless = (event: (typeof events)[number]) => ({ ...event, ts: 0, seq: 0 });
      expect(foldStreamParts(deltas).map(timeless)).toEqual(events.map(timeless));
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("S89: a call its turn left open completes once, with its input, in the next turn", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const session = yield* connection.newSession();
      const first = yield* collectTurn(session.prompt([text("background-late")]));
      expect(first.failed).toBe(true);
      expect(first.parts.flatMap((part) => (part.type.startsWith("tool-") ? [part.type] : []))).toEqual([
        "tool-input-start",
        "tool-input-available"
      ]);
      const second = yield* collectTurn(session.prompt([text("background-late")]));
      expect(second.failed).toBe(false);
      expect(second.parts.flatMap((part) => (part.type.startsWith("tool-") ? [part.type] : []))).toEqual([
        "tool-input-start",
        "tool-input-available",
        "tool-output-available"
      ]);
      const callId = `call-bg-${session.sessionId}`;
      const events = [...first.parts, ...second.parts].flatMap((part) => (part.type === "event" ? [part.event] : []));
      expect(
        events.filter((event) => event.kind.startsWith("tool")).map((event) => [event.kind, event.payload])
      ).toEqual([
        ["tool_call", { callId, name: "run_background", args: { command: "sleep 100" } }],
        ["tool_result", { callId, isError: false, output: "background done" }]
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("S39: a session runs one turn at a time and denies permission by default", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const session = yield* connection.newSession();
      const hanging = yield* run(session.prompt([text("hang")])).pipe(Effect.forkChild);
      yield* untilState(session, "turn");
      const second = yield* Effect.exit(run(session.prompt([text("second")])));
      expect(Exit.isFailure(second) && Exit.findErrorOption(second)).toMatchObject({
        value: { _tag: "TurnInProgress", turn: 1 }
      });
      yield* session.cancel();
      yield* Fiber.join(hanging);
      const parts = yield* run(session.prompt([text("permission")]));
      expect(eventTexts(parts)).toEqual(['permission {"outcome":"selected","optionId":"reject"}']);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("passes permission requests to the caller and accepts only an option the agent offered", () =>
    Effect.gen(function* () {
      const asked: unknown[] = [];
      const allow = yield* connectFake({
        onPermission: (request) =>
          Effect.sync(() => {
            asked.push(request);
            return optionOfKind(request, "allow_once");
          })
      });
      const allowed = yield* run((yield* allow.newSession()).prompt([text("permission")]));
      expect(eventTexts(allowed)).toEqual(['permission {"outcome":"selected","optionId":"allow"}']);
      expect(asked).toEqual([
        {
          sessionId: "fake-session-1",
          toolCall: { callId: "call-p", title: "write_file", kind: "edit", rawInput: { path: "b.txt" } },
          options: [
            { optionId: "allow", name: "Allow once", kind: "allow_once" },
            { optionId: "reject", name: "Reject once", kind: "reject_once" }
          ]
        }
      ]);

      const invented = yield* connectFake({ onPermission: () => Effect.succeed({ optionId: "not-offered" }) });
      const denied = yield* run((yield* invented.newSession()).prompt([text("permission")]));
      expect(eventTexts(denied)).toEqual(['permission {"outcome":"selected","optionId":"reject"}']);

      const cancelled = yield* connectFake({ onPermission: () => Effect.succeed({ outcome: "cancelled" }) });
      const cancelledParts = yield* run((yield* cancelled.newSession()).prompt([text("permission")]));
      expect(eventTexts(cancelledParts)).toEqual(['permission {"outcome":"cancelled"}']);

      const broken = yield* connectFake({ onPermission: () => Effect.die("callback bug") });
      const deniedAgain = yield* run((yield* broken.newSession()).prompt([text("permission")]));
      expect(eventTexts(deniedAgain)).toEqual(['permission {"outcome":"selected","optionId":"reject"}']);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("puts the system prompt where the profile says and passes MCP servers and _meta through", () =>
    Effect.gen(function* () {
      const mcpServers = [
        { name: "tools", command: "/opt/tools", args: ["--stdio"], env: [{ name: "TOKEN", value: "x" }] },
        { type: "http" as const, name: "web", url: "http://127.0.0.1:9/mcp", headers: [] }
      ];
      const viaMeta = yield* connectFake({ mcpServers });
      const metaSession = yield* viaMeta.newSession({
        systemPrompt: "be brief",
        meta: { claudeCode: { options: {} } }
      });
      const metaReport = JSON.parse(eventTexts(yield* run(metaSession.prompt([text("inspect")])))[0] ?? "{}");
      expect(metaReport.meta).toEqual({ claudeCode: { options: {} }, systemPrompt: "be brief" });
      expect(metaReport.mcpServers).toEqual(mcpServers);
      expect(metaReport.prompt).toEqual([{ type: "text", text: "inspect" }]);

      const firstBlock = yield* connectFake({ profile: { systemPrompt: { in: "first-block" } } });
      const blockSession = yield* firstBlock.newSession({ systemPrompt: "be brief" });
      const first = JSON.parse(eventTexts(yield* run(blockSession.prompt([text("inspect")])))[0] ?? "{}");
      expect(first.meta).toBeNull();
      expect(first.prompt).toEqual([
        { type: "text", text: "be brief\n\n" },
        { type: "text", text: "inspect" }
      ]);
      const second = JSON.parse(eventTexts(yield* run(blockSession.prompt([text("inspect")])))[0] ?? "{}");
      expect(second.prompt).toEqual([{ type: "text", text: "inspect" }]);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("fails a turn the agent answers with an error and keeps the session usable", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake();
      const session = yield* connection.newSession();
      const failed = yield* Effect.exit(run(session.prompt([text("fail")])));
      expect(Exit.isFailure(failed) && Exit.findErrorOption(failed)).toMatchObject({
        value: { _tag: "AcpRequestFailed", method: "session/prompt" }
      });
      expect(eventTexts(yield* run(session.prompt([text("again")])))).toEqual(["turn 2: again"]);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("reports a missing login as AuthRequired", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake({ fake: { FAKE_ACP_AUTH: "required" } });
      const exit = yield* Effect.exit(connection.newSession());
      expect(Exit.isFailure(exit) && Exit.findErrorOption(exit)).toMatchObject({
        value: { _tag: "AuthRequired", authMethods: [{ id: "fake-login", name: "Fake login" }] }
      });
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("drains a chatty stderr without an observer", () =>
    Effect.gen(function* () {
      const connection = yield* connectFake({ fake: { FAKE_ACP_NOISY: "1" } });
      const session = yield* connection.newSession();
      expect(eventTexts(yield* run(session.prompt([text("hi")])))).toEqual(["turn 1: hi"]);
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("streams the agent's stderr to onStderr, in order and whole", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const connection = yield* connectFake({
        fake: { FAKE_ACP_STDERR_LOG: "1" },
        onStderr: (chunk) => {
          seen.push(chunk);
        }
      });
      const session = yield* connection.newSession();
      yield* run(session.prompt([text("hi")]));
      // The reader runs beside the turn; whatever chunking the pipe chose, the lines arrive in order and whole.
      for (let at = 0; at < 500 && !seen.join("").includes("stderr two 🦋 tail"); at += 1) {
        yield* Effect.sleep(10);
      }
      expect(seen.join("")).toContain("stderr one\nstderr two 🦋 tail\n");
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );

  it.effect("keeps the connection working when onStderr throws or rejects", () =>
    Effect.gen(function* () {
      const throwing = yield* Effect.exit(
        Effect.gen(function* () {
          const connection = yield* connectFake({
            fake: { FAKE_ACP_STDERR_LOG: "1" },
            onStderr: () => {
              throw new Error("callback throws");
            }
          });
          const session = yield* connection.newSession();
          return yield* run(session.prompt([text("hi")]));
        }).pipe(Effect.scoped)
      );
      expect(Exit.isSuccess(throwing)).toBe(true);
      const rejecting = yield* Effect.exit(
        Effect.gen(function* () {
          const connection = yield* connectFake({
            fake: { FAKE_ACP_STDERR_LOG: "1" },
            onStderr: () => Promise.reject(new Error("callback rejects"))
          });
          const session = yield* connection.newSession();
          return yield* run(session.prompt([text("hi")]));
        }).pipe(Effect.scoped)
      );
      expect(Exit.isSuccess(rejecting)).toBe(true);
    }).pipe(Effect.provide(TestLive))
  );

  it.effect("throws a branded error for an agent without a profile or a timeout out of range", () =>
    Effect.gen(function* () {
      const defectOf = (exit: Exit.Exit<unknown, unknown>) =>
        Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
      const unknown = defectOf(
        yield* Effect.exit(connectAgent("no-such-agent", { cwd: workDir(), env: {}, providers: { acp: {} } }))
      );
      expect(isAgentKitError(unknown) && unknown.code).toBe("capability-unsupported");
      const zero = defectOf(yield* Effect.exit(connectFake({ cancelTimeoutMs: 0 })));
      expect(isAgentKitError(zero) && zero.code).toBe("invalid-option");
    }).pipe(Effect.scoped, Effect.provide(TestLive))
  );
});
