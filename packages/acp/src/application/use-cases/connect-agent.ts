import { definedFields, requireService, type ServiceTable, type CodingAgentId } from "@rivus/agent-kit-catalog/public";
import type { Env, ExitStatus } from "@rivus/agent-kit-platform/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";

import { permissionOutcome } from "../../domain/acp-session/services/permission-default.js";
import { type AcpProfile } from "../../domain/acp-session/spi/acp-profile.js";
import { type McpServerConfig } from "../../domain/acp-session/value-objects/mcp-server.js";
import {
  type AgentUnavailable,
  type AuthMethodInfo,
  type ConnectionClosed,
  type HandshakeFailed,
  invalidOption
} from "../errors.js";
import type { AcpPlatform } from "../platform.js";
import { SessionBindingStore, type SessionBindingStoreShape } from "../ports.js";
import { readClientFile, writeClientFile } from "../services/client-fs.js";
import {
  type ConnectionState,
  connectionClosed,
  markClosed,
  type PermissionCallback,
  shutdown
} from "../services/connection.js";
import { type AcpSessionHandle, answerPermission, deliverUpdate } from "../services/live-session.js";
import {
  loadSession,
  type LoadSessionError,
  type LoadSessionTarget,
  newSession,
  type NewSessionError,
  type NewSessionOptions,
  type SessionOptions
} from "../services/session-open.js";
import {
  type AcpWire,
  type AgentFeatures,
  type AgentInfo,
  ClientFileError,
  openWire,
  PROTOCOL_VERSION,
  type WireHandlers
} from "../services/wire.js";

export type { LoadSessionError, LoadSessionTarget, NewSessionError, NewSessionOptions, SessionOptions };

export interface ConnectAgentOptions {
  /** The agent's working directory, and the directory of sessions that name none. */
  readonly cwd: string;
  /**
   * The agent's complete environment; nothing is inherited. `agentEnv` picks what a profile lists from another one.
   * Windows is the exception: libuv copies the variables it requires there, such as `PATH` and `USERPROFILE`, from
   * this process into the agent when `env` lacks them (`SpawnOptions.env`).
   */
  readonly env: Env;
  /** Answers permission requests; without it, or without an answer, every request is denied. */
  readonly onPermission?: PermissionCallback;
  /** MCP servers of every session that names none. */
  readonly mcpServers?: readonly McpServerConfig[];
  /**
   * Offers the agent client file reads or writes, limited to each session's directory after links are resolved.
   * Off by default: agents read and write files themselves.
   */
  readonly fileSystem?: { readonly read?: boolean; readonly write?: boolean };
  readonly providers: { readonly acp: ServiceTable<AcpProfile> };
  readonly clientInfo?: { readonly name: string; readonly version: string };
  /** How long the agent may take to start and answer `initialize`; 30 s by default. */
  readonly handshakeTimeoutMs?: number;
  /** How long `session/new`, `session/load` and `session/resume` may take; 30 s by default. */
  readonly requestTimeoutMs?: number;
  /** How long a cancel may take, from sending `session/cancel` to the end of the turn; 5 s by default. */
  readonly cancelTimeoutMs?: number;
  /**
   * What a cancel that does not settle within `cancelTimeoutMs` invalidates: the whole connection with its process
   * (`"connection"`, the default), or only the session that cancelled (`"session"`), which closes it — with
   * `session/close` when the agent supports it — removes its bindings, and keeps the other sessions running.
   */
  readonly unsettledCancel?: "connection" | "session";
  /**
   * How long the agent may take to exit after the abort that stops it sends SIGTERM, before SIGKILL; 2 s by default. A
   * host that terminates on its own schedule sets a shorter one so its escalation does not wait out the platform's. It
   * never elapses on Windows, where SIGTERM already terminates the agent (`SpawnOptions.killGraceMs`).
   */
  readonly killGraceMs?: number;
  /**
   * Receives the agent's stderr as decoded text arrives, in order, so a host can log a running agent. It may return a
   * promise; neither it nor the reading awaits it, and one that throws or rejects does not affect the connection.
   */
  readonly onStderr?: (text: string) => void | Promise<void>;
}

export type ConnectError = AgentUnavailable | HandshakeFailed;

/** A running ACP agent process after the handshake. It belongs to the Scope `connectAgent` ran in. */
export interface AcpConnection {
  readonly agent: CodingAgentId;
  readonly agentInfo?: AgentInfo;
  readonly features: AgentFeatures;
  /** How the agent says one can log in; offered by agents that are logged in too, so it is not a login state. */
  readonly authMethods: readonly AuthMethodInfo[];
  /** `session/new`; fails with `AuthRequired` when the agent needs a login first. */
  newSession(options?: NewSessionOptions): Effect.Effect<AcpSessionHandle, NewSessionError>;
  /**
   * Opens an existing session with `session/load`, or `session/resume` when the agent supports only that. The agent's
   * replay of the session's history is not streamed. A session already open on this connection is returned as is.
   */
  loadSession(target: LoadSessionTarget, options?: SessionOptions): Effect.Effect<AcpSessionHandle, LoadSessionError>;
  /** Succeeds, with why, once the connection has ended. */
  readonly ended: Effect.Effect<ConnectionClosed>;
  /**
   * Closes every session and stops the process: SIGTERM, then SIGKILL after the platform's grace period. On Windows
   * the first signal ends the agent at once, so it cannot save its sessions or stop the processes it started
   * (`SpawnOptions.signal`).
   */
  close(): Effect.Effect<void>;
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 30_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_CANCEL_TIMEOUT_MS = 5_000;
/** How long closing waits for the agent to exit after the abort, past the SIGTERM-to-SIGKILL grace a caller may set. */
const CLOSE_WAIT_MS = 10_000;
/** How long a connection whose stream closed waits for the process's exit status. */
const EXIT_STATUS_WAIT_MS = 1_000;
const STDERR_TAIL_CHARS = 8 * 1024;
const CLIENT_INFO = { name: "@rivus/agent-kit", version: "1" } as const;

interface Timeouts {
  readonly handshakeTimeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly cancelTimeoutMs: number;
}

/**
 * Reads a stream to its end, keeping its last characters, so a chatty agent never blocks on a full pipe. `onText` sees
 * the decoded text as it arrives, whole characters even when a chunk ends mid-one, and is neither awaited nor let to
 * fail the reading.
 */
function drainTail(stream: ReadableStream<Uint8Array>, onText?: (text: string) => void | Promise<void>): () => string {
  let tail = "";
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  const read = (): Promise<void> =>
    reader.read().then(({ done, value }) => {
      if (!done) {
        const text = decoder.decode(value, { stream: true });
        if (onText !== undefined && text !== "") {
          try {
            const delivered = onText(text);
            if (delivered instanceof Promise) {
              delivered.catch(() => undefined);
            }
          } catch {
            // A callback that throws or rejects is the caller's problem, never the connection's.
          }
        }
        tail = `${tail}${text}`.slice(-STDERR_TAIL_CHARS);
        return read();
      }
      return undefined;
    });
  read().catch(() => undefined);
  return () => tail.trim();
}

function timeoutsOf(options: ConnectAgentOptions): Timeouts {
  const timeouts = {
    handshakeTimeoutMs: options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
    requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    cancelTimeoutMs: options.cancelTimeoutMs ?? DEFAULT_CANCEL_TIMEOUT_MS
  };
  for (const [name, value] of Object.entries(timeouts)) {
    if (!Number.isFinite(value) || value <= 0) {
      throw invalidOption(`${name} must be a positive number of milliseconds, got ${value}`);
    }
  }
  const { killGraceMs } = options;
  // Zero is a valid grace: the abort escalates to SIGKILL at once. Anything negative or non-finite would make the
  // close wait shorter than the process stop needs, and a nonsensical one says the caller meant something else.
  if (killGraceMs !== undefined && (!Number.isFinite(killGraceMs) || killGraceMs < 0)) {
    throw invalidOption(`killGraceMs must be a non-negative number of milliseconds, got ${killGraceMs}`);
  }
  return timeouts;
}

function unsettledCancelOf(options: ConnectAgentOptions): "connection" | "session" {
  // `unknown` keeps both comparisons live for a caller that ignores the types.
  const scope: unknown = options.unsettledCancel ?? "connection";
  if (scope !== "connection" && scope !== "session") {
    throw invalidOption(`unsettledCancel must be "connection" or "session", got ${String(scope)}`);
  }
  return scope;
}

function open(
  agent: CodingAgentId,
  profile: AcpProfile,
  options: ConnectAgentOptions,
  timeouts: Timeouts,
  unsettledCancel: "connection" | "session",
  platform: AcpPlatform,
  bindings: Option.Option<SessionBindingStoreShape>,
  scope: Scope.Closeable
): Effect.Effect<AcpConnection, ConnectError> {
  return Effect.gen(function* () {
    // The grace is captured once: the spawn passes it to the platform and the close wait covers it, so a caller
    // that reuses and mutates its options object cannot make the two disagree.
    const killGraceMs = options.killGraceMs;
    const unavailable = (cause: unknown): AgentUnavailable => ({
      _tag: "AgentUnavailable",
      agent,
      command: profile.command,
      message: cause instanceof Error ? cause.message : String(cause)
    });
    const controller = new AbortController();
    let conn: ConnectionState | undefined;
    let wire: AcpWire | undefined;
    let exitStatus: ExitStatus | undefined;
    // Spawning and registering the finalizer that stops the process form one step, so the process is never unowned.
    const { child, exited } = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const spawned = yield* Effect.try({
          try: () =>
            platform.process.spawn(
              profile.command,
              profile.args,
              definedFields({
                cwd: options.cwd,
                env: options.env,
                signal: controller.signal,
                killGraceMs
              })
            ),
          catch: unavailable
        });
        const settled: Promise<ExitStatus | Error> = spawned.exited.then(
          (status) => {
            exitStatus = status;
            return status;
          },
          (error: unknown) => (error instanceof Error ? error : new Error(String(error)))
        );
        yield* Scope.addFinalizer(
          scope,
          Effect.suspend(() => {
            if (conn === undefined) {
              wire?.close();
              controller.abort();
            } else {
              shutdown(conn, "closed");
            }
            // The wait must cover the grace the caller set: an agent that ignores SIGTERM does not exit until the
            // platform's SIGKILL lands, which is `killGraceMs` after the abort, so a long grace needs a longer wait.
            return Effect.promise(() => settled).pipe(Effect.timeoutOption(CLOSE_WAIT_MS + (killGraceMs ?? 0)));
          })
        );
        return { child: spawned, exited: settled };
      })
    );
    const stderr = drainTail(child.stderr, options.onStderr);
    const fileSystem = { read: options.fileSystem?.read === true, write: options.fileSystem?.write === true };

    const rootOf = (sessionId: string) => {
      const root = conn?.sessions.get(sessionId)?.root;
      if (root === undefined) {
        throw new ClientFileError("refused", `session ${sessionId} has no directory for client file calls`);
      }
      return root;
    };
    const opened = openWire(
      child,
      options.clientInfo?.name ?? CLIENT_INFO.name,
      definedFields({
        onUpdate: (sessionId, update) => {
          const live = conn?.sessions.get(sessionId);
          if (conn !== undefined && live !== undefined) {
            deliverUpdate(conn, live, update);
          }
        },
        onPermission: (request, signal) =>
          conn === undefined
            ? Promise.resolve(permissionOutcome(request, undefined, false))
            : answerPermission(conn, request, signal),
        readTextFile: fileSystem.read
          ? (request) => readClientFile(platform.fs, rootOf(request.sessionId), request)
          : undefined,
        writeTextFile: fileSystem.write
          ? (request) => writeClientFile(platform.fs, rootOf(request.sessionId), request)
          : undefined
      } satisfies WireHandlers)
    );
    wire = opened;

    const handshakeFailed = (reason: HandshakeFailed["reason"], message: string): HandshakeFailed => {
      const tail = stderr();
      return definedFields({
        _tag: "HandshakeFailed",
        agent,
        reason,
        message,
        exit: exitStatus,
        stderr: tail
      } satisfies HandshakeFailed);
    };
    const ended = Effect.promise(() => exited).pipe(
      Effect.flatMap((result) =>
        Effect.fail(
          result instanceof Error
            ? unavailable(result)
            : handshakeFailed("exited", "the agent exited before completing the handshake")
        )
      )
    );
    const handshake = yield* Effect.raceFirst(
      opened
        .initialize(options.clientInfo ?? CLIENT_INFO, fileSystem)
        .pipe(
          Effect.catch((failure) =>
            failure.kind === "closed" ? ended : Effect.fail(handshakeFailed("error", failure.message))
          )
        ),
      ended
    ).pipe(
      Effect.timeoutOrElse({
        duration: timeouts.handshakeTimeoutMs,
        orElse: () =>
          Effect.fail(handshakeFailed("timeout", `initialize took longer than ${timeouts.handshakeTimeoutMs} ms`))
      })
    );
    if (handshake.protocolVersion !== PROTOCOL_VERSION) {
      return yield* Effect.fail(
        handshakeFailed(
          "protocol-version",
          `the agent speaks ACP version ${handshake.protocolVersion}, this client ${PROTOCOL_VERSION}`
        )
      );
    }

    const runPromise = yield* FiberSet.makeRuntimePromise<never>().pipe(Scope.provide(scope));
    const state: ConnectionState = definedFields({
      agent,
      profile,
      platform,
      cwd: options.cwd,
      wire: opened,
      bindings,
      sessions: new Map(),
      loading: new Map(),
      detachedPromptBlocks: new Map(),
      opens: 0,
      features: handshake.features,
      authMethods: handshake.authMethods,
      onPermission: options.onPermission,
      fileSystem,
      requestTimeoutMs: timeouts.requestTimeoutMs,
      cancelTimeoutMs: timeouts.cancelTimeoutMs,
      unsettledCancel,
      scope,
      ended: Deferred.makeUnsafe<ConnectionClosed>(),
      kill: () => controller.abort(),
      stderr,
      exit: () => exitStatus,
      runPromise
    });
    conn = state;
    // The process exit carries the exit status; a stream that closes first waits a little for it.
    yield* Effect.promise(() => exited).pipe(
      Effect.flatMap(() => Effect.sync(() => markClosed(state, connectionClosed(state, "exited")))),
      Effect.forkIn(scope)
    );
    yield* Effect.promise(() => opened.closed).pipe(
      Effect.andThen(Effect.promise(() => exited).pipe(Effect.timeoutOption(EXIT_STATUS_WAIT_MS))),
      Effect.flatMap(() => Effect.sync(() => markClosed(state, connectionClosed(state, "exited")))),
      Effect.forkIn(scope)
    );

    // Registered last, so it runs first when the Scope closes: from then on new requests fail with ConnectionClosed.
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => markClosed(state, connectionClosed(state, "closed")))
    );

    return definedFields({
      agent,
      agentInfo: handshake.agentInfo,
      features: handshake.features,
      authMethods: handshake.authMethods,
      newSession: (sessionOptions) => newSession(state, options, sessionOptions ?? {}),
      loadSession: (target, sessionOptions) => loadSession(state, options, target, sessionOptions ?? {}),
      ended: Deferred.await(state.ended),
      close: () => Scope.close(scope, Exit.void)
    } satisfies AcpConnection);
  });
}

/**
 * Starts `agent`'s ACP program with exactly `options.env` as its environment, except on Windows for the variables
 * `ConnectAgentOptions.env` describes, and completes the ACP handshake. The connection belongs to the caller's Scope:
 * closing that Scope closes every session and stops the process. Throws an `AgentKitError` (as a defect) for an agent
 * without a profile or an option out of range.
 */
export function connectAgent(
  agent: CodingAgentId,
  options: ConnectAgentOptions
): Effect.Effect<AcpConnection, ConnectError, PlatformService | Scope.Scope> {
  return Effect.gen(function* () {
    const profile = yield* Effect.sync(() => requireService(agent, options.providers.acp, "has no ACP profile"));
    const timeouts = yield* Effect.sync(() => timeoutsOf(options));
    const unsettledCancel = yield* Effect.sync(() => unsettledCancelOf(options));
    const platform = yield* PlatformService;
    const bindings = yield* Effect.serviceOption(SessionBindingStore);
    const scope = yield* Scope.fork(yield* Effect.scope, "sequential");
    return yield* open(agent, profile, options, timeouts, unsettledCancel, platform, bindings, scope).pipe(
      Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : Scope.close(scope, exit)))
    );
  });
}
