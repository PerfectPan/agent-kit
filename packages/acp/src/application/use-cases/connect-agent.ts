import { definedFields, requireService, type ServiceTable, type CodingAgentId } from "@rivus/agent-kit-catalog/public";
import type { Env, ExitStatus } from "@rivus/agent-kit-platform/public";
import { createStreamFolder } from "@rivus/agent-kit-sessions/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";

import type { AcpPlatform } from "../platform.js";
import { type AcpProfile } from "../../domain/acp-session/spi/acp-profile.js";
import { AcpSession } from "../../domain/acp-session/aggregates/acp-session.js";
import { SessionBinding } from "../../domain/acp-session/value-objects/session-binding.js";
import { firstPromptBlocks, sessionMeta, type SessionSetup } from "../../domain/acp-session/services/session-setup.js";
import { type McpServerConfig } from "../../domain/acp-session/value-objects/mcp-server.js";
import { permissionOutcome } from "../../domain/acp-session/services/permission-default.js";
import { type PromptBlock } from "../../domain/acp-session/value-objects/prompt-block.js";
import { readClientFile, sessionRoot, writeClientFile } from "../services/client-fs.js";
import {
  type ConnectionState,
  connectionClosed,
  type LiveSession,
  type LoadFailure,
  markClosed,
  type PermissionCallback,
  requestError,
  shutdown,
  step
} from "../services/connection.js";
import {
  type AcpRequestFailed,
  type AcpTimeout,
  type AgentUnavailable,
  type AuthMethodInfo,
  type AuthRequired,
  type BindingNotFound,
  type ConnectionClosed,
  type HandshakeFailed,
  invalidOption,
  type LoadUnsupported,
  type TurnActive
} from "../errors.js";
import { type AcpSessionHandle, answerPermission, deliverUpdate, sessionHandle } from "../services/live-session.js";
import { SessionBindingStore, type SessionBindingStoreFailure, type SessionBindingStoreShape } from "../ports.js";
import {
  type AcpWire,
  type AgentFeatures,
  type AgentInfo,
  ClientFileError,
  openWire,
  PROTOCOL_VERSION,
  type WireFailure,
  type WireHandlers
} from "../services/wire.js";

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

export interface SessionOptions extends SessionSetup {
  /** The session's directory; the connection's `cwd` by default. */
  readonly cwd?: string;
  /** The connection's `mcpServers` by default. */
  readonly mcpServers?: readonly McpServerConfig[];
}

export interface NewSessionOptions extends SessionOptions {
  /** Binds this key to the new session in the `SessionBindingStore`, so a later connection can load it. */
  readonly sessionKey?: string;
}

/** The session to open: the one bound to a key, or one by id, optionally binding a key to it. */
export type LoadSessionTarget =
  | { readonly sessionKey: string }
  | { readonly sessionId: string; readonly sessionKey?: string };

export type ConnectError = AgentUnavailable | HandshakeFailed;

export type NewSessionError =
  | ConnectionClosed
  | AuthRequired
  | AcpRequestFailed
  | AcpTimeout
  | TurnActive
  | SessionBindingStoreFailure;

export type LoadSessionError = NewSessionError | LoadUnsupported | BindingNotFound;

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

/** MCP servers for one session: its own list, else the connection default, else none. */
function sessionMcpServers(
  options: { readonly mcpServers?: readonly McpServerConfig[] },
  defaults: ConnectAgentOptions
): readonly McpServerConfig[] {
  return options.mcpServers ?? defaults.mcpServers ?? [];
}

function metaOf(profile: AcpProfile, setup: SessionSetup): { meta?: Record<string, unknown> } {
  const meta = sessionMeta(profile, setup);
  return definedFields({ meta });
}

/** A session request bounded by the connection's request timeout. */
function request<A>(
  conn: ConnectionState,
  method: string,
  effect: Effect.Effect<A, WireFailure>
): Effect.Effect<A, ConnectionClosed | AuthRequired | AcpRequestFailed | AcpTimeout> {
  return Effect.suspend(() => (conn.closed === undefined ? effect : Effect.fail<WireFailure>({ kind: "closed" }))).pipe(
    Effect.mapError((failure) => requestError(conn, method, failure)),
    Effect.timeoutOrElse({
      duration: conn.requestTimeoutMs,
      orElse: () => Effect.fail<AcpTimeout>({ _tag: "AcpTimeout", method, timeoutMs: conn.requestTimeoutMs })
    })
  );
}

function storeFor(
  conn: ConnectionState,
  sessionKey: string
): Effect.Effect<SessionBindingStoreShape, SessionBindingStoreFailure> {
  if (sessionKey === "") {
    return Effect.die(invalidOption("sessionKey must not be empty"));
  }
  return Option.isSome(conn.bindings)
    ? Effect.succeed(conn.bindings.value)
    : Effect.fail({
        _tag: "SessionBindingStoreFailure",
        sessionKey,
        reason: "unavailable",
        message: "no SessionBindingStore is provided, so a sessionKey cannot be bound or loaded"
      });
}

/** Adds an opened session to the connection; its directory is resolved only when client file calls are on. */
function register(
  conn: ConnectionState,
  method: string,
  sessionId: string,
  cwd: string,
  sessionKey: string | undefined,
  pendingBlocks: readonly PromptBlock[]
): Effect.Effect<LiveSession, ConnectionClosed | AcpRequestFailed> {
  return Effect.gen(function* () {
    const root =
      conn.fileSystem.read || conn.fileSystem.write
        ? yield* Effect.promise(() => sessionRoot(conn.platform.fs, cwd).catch(() => undefined))
        : undefined;
    if (conn.closed !== undefined) {
      return yield* Effect.fail(conn.closed);
    }
    const created = AcpSession.create(definedFields({ agent: conn.agent, sessionKey }));
    if (!created.ok) {
      return yield* Effect.die(invalidOption(created.error.message));
    }
    const opened = created.value.opened(sessionId);
    if (!opened.ok) {
      return yield* Effect.fail<AcpRequestFailed>({
        _tag: "AcpRequestFailed",
        method,
        message: `the agent named an invalid session id "${sessionId}"`
      });
    }
    const live: LiveSession = definedFields({
      sessionId,
      cwd,
      keys: new Set(sessionKey === undefined ? [] : [sessionKey]),
      session: opened.value.state,
      pendingBlocks,
      idleUpdates: [],
      toolState: { tools: new Map(), ended: new Set(), closed: new Set() },
      folder: createStreamFolder(),
      root
    } satisfies LiveSession);
    conn.sessions.set(sessionId, live);
    return live;
  });
}

/** Drops a session whose binding could not be written; the agent keeps it, the caller never got a handle. */
function forget(conn: ConnectionState, live: LiveSession): void {
  step(live, { ok: true, value: live.session.close("closed") });
  conn.sessions.delete(live.sessionId);
}

/**
 * The open session with this id: the one already on the connection, the one a concurrent call is loading, or one
 * loaded now. The load runs in the connection's Scope, so a caller that stops waiting does not fail the others.
 */
/**
 * Claims the connection for opening a session, in one synchronous step against a turn start (`beginTurn`): a
 * `"single"`-session agent closes the connection's other sessions mid-open, and a turn still running there settles
 * only on the agent's answer, which the closed session never sends — so refuse while one runs, and count the open,
 * so a turn that would start while it runs can refuse. The session being opened itself is exempt.
 */
function claimOpen(conn: ConnectionState, keep: string | undefined): TurnActive | undefined {
  if (conn.profile.sessions !== "single") {
    return undefined;
  }
  for (const live of conn.sessions.values()) {
    if (live.sessionId !== keep && live.turn !== undefined) {
      return { _tag: "TurnActive", agent: conn.agent, sessionId: live.sessionId };
    }
  }
  conn.opens += 1;
  return undefined;
}

/**
 * Ends an open that `claimOpen` counted, however it ended. An open the agent answered — with a session, a refusal
 * or an error — leaves the remote operation finished, so the claim releases. A request timeout or an interrupted
 * caller leaves it unaccounted: pi-acp can still complete it later and close the connection's other sessions
 * mid-turn, and ACP has no request cancellation, so the connection itself ends and every session settles instead
 * of stranding a turn.
 */
function endOpen(conn: ConnectionState, exit: Exit.Exit<unknown, unknown>): void {
  if (conn.profile.sessions !== "single") {
    return;
  }
  const answered =
    Exit.isSuccess(exit) ||
    (() => {
      const failure = Cause.findErrorOption(exit.cause);
      return Option.isSome(failure) && (failure.value as { readonly _tag?: string })._tag !== "AcpTimeout";
    })();
  if (!answered && conn.closed === undefined) {
    shutdown(conn, "open-unsettled");
  }
  conn.opens -= 1;
}

function openLoaded(
  conn: ConnectionState,
  defaults: ConnectAgentOptions,
  sessionId: string,
  sessionKey: string | undefined,
  options: SessionOptions & { readonly cwd: string }
): Effect.Effect<LiveSession, LoadFailure | LoadUnsupported | TurnActive> {
  return Effect.suspend((): Effect.Effect<LiveSession, LoadFailure | LoadUnsupported | TurnActive> => {
    const existing = conn.sessions.get(sessionId);
    if (existing !== undefined && existing.session.toSnapshot().state !== "closed") {
      return Effect.succeed(existing);
    }
    const loading = conn.loading.get(sessionId);
    if (loading !== undefined) {
      return Deferred.await(loading);
    }
    if (conn.closed !== undefined) {
      return Effect.fail(conn.closed);
    }
    const method = conn.features.loadSession
      ? "session/load"
      : conn.features.resumeSession
        ? "session/resume"
        : undefined;
    if (method === undefined) {
      return Effect.fail<LoadUnsupported>({ _tag: "LoadUnsupported", agent: conn.agent, sessionId });
    }
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        // The claim and the cleanup that ends it are registered in one uninterruptible step, so an interrupt
        // cannot land between claiming an open and arming its `endOpen`; it defers to the `restore` below, where
        // the wait runs interruptible and the observer owns the claim's end.
        const active = claimOpen(conn, sessionId);
        if (active !== undefined) {
          return yield* Effect.fail(active);
        }
        const done = Deferred.makeUnsafe<LiveSession, LoadFailure>();
        conn.loading.set(sessionId, done);
        // A detached session's unsent first-block prompt goes out with the reload's first prompt, as it would have
        // with the original session's.
        const detachedBlocks = conn.detachedPromptBlocks.get(sessionId);
        const load = request(
          conn,
          method,
          conn.wire.loadSession(method, sessionId, {
            cwd: options.cwd,
            mcpServers: sessionMcpServers(options, defaults),
            ...metaOf(conn.profile, options)
          })
        ).pipe(
          Effect.andThen(register(conn, method, sessionId, options.cwd, sessionKey, detachedBlocks ?? [])),
          // The stash is dropped only once the reload registered the session: a failed or interrupted load keeps
          // it, so the retried load still sends the unsent first-block prompt.
          Effect.tap(() =>
            Effect.sync(() => {
              if (detachedBlocks !== undefined) {
                conn.detachedPromptBlocks.delete(sessionId);
              }
            })
          )
        );
        // An observer of the fiber settles the shared result however the fiber ends, also when a closing Scope
        // interrupts it before it runs. The open's claim ends with the fiber: a caller that stops waiting leaves
        // the request running in the connection's Scope, so the claim holds until the remote operation is known
        // to have stopped.
        yield* load.pipe(
          Effect.forkIn(conn.scope),
          Effect.flatMap((fiber) =>
            Effect.sync(() =>
              fiber.addObserver((exit) => {
                conn.loading.delete(sessionId);
                const interrupted = Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause);
                Deferred.doneUnsafe(
                  done,
                  interrupted ? Effect.fail(conn.closed ?? connectionClosed(conn, "closed")) : exit
                );
                endOpen(conn, exit);
              })
            )
          )
        );
        return yield* restore(Deferred.await(done));
      })
    );
  });
}

function newSession(
  conn: ConnectionState,
  defaults: ConnectAgentOptions,
  options: NewSessionOptions
): Effect.Effect<AcpSessionHandle, NewSessionError> {
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      // The claim and the cleanup that ends it are registered in one uninterruptible step, like `openLoaded`'s;
      // the request below runs interruptible. `Effect.onExit` sits outside `restore`, so the cleanup is armed
      // before interruption returns — an interrupt pending at the mask's edge cannot land between the two.
      const active = claimOpen(conn, undefined);
      if (active !== undefined) {
        return yield* Effect.fail(active);
      }
      return yield* Effect.onExit(
        restore(
          Effect.gen(function* () {
            const { sessionKey } = options;
            const store = sessionKey === undefined ? undefined : yield* storeFor(conn, sessionKey);
            const cwd = options.cwd ?? conn.cwd;
            const sessionId = yield* request(
              conn,
              "session/new",
              conn.wire.newSession({
                cwd,
                mcpServers: sessionMcpServers(options, defaults),
                ...metaOf(conn.profile, options)
              })
            );
            const live = yield* register(
              conn,
              "session/new",
              sessionId,
              cwd,
              sessionKey,
              firstPromptBlocks(conn.profile, [], options)
            );
            if (store !== undefined && sessionKey !== undefined) {
              yield* store
                .set(SessionBinding.restore({ sessionKey, agent: conn.agent, sessionId, cwd }).toSnapshot())
                .pipe(Effect.tapError(() => Effect.sync(() => forget(conn, live))));
            }
            return sessionHandle(conn, live);
          })
        ),
        (exit) => Effect.sync(() => endOpen(conn, exit))
      );
    })
  );
}

function loadSession(
  conn: ConnectionState,
  defaults: ConnectAgentOptions,
  target: LoadSessionTarget,
  options: SessionOptions
): Effect.Effect<AcpSessionHandle, LoadSessionError> {
  return Effect.gen(function* () {
    const { sessionKey } = target;
    const store = sessionKey === undefined ? undefined : yield* storeFor(conn, sessionKey);
    let sessionId: string;
    let boundCwd: string | undefined;
    if ("sessionId" in target) {
      sessionId = target.sessionId;
    } else {
      const stored = yield* store?.get(target.sessionKey) ?? Effect.succeed(undefined);
      const binding = stored == null ? undefined : SessionBinding.restore(stored).forAgent(conn.agent);
      if (binding === undefined) {
        return yield* Effect.fail<BindingNotFound>({
          _tag: "BindingNotFound",
          agent: conn.agent,
          sessionKey: target.sessionKey
        });
      }
      sessionId = binding.sessionId;
      boundCwd = binding.cwd;
    }
    const live = yield* openLoaded(conn, defaults, sessionId, sessionKey, {
      ...options,
      cwd: options.cwd ?? boundCwd ?? conn.cwd
    });
    if (store !== undefined && sessionKey !== undefined) {
      // A session that is already open on this connection is shared, so a failed write keeps it open.
      if ("sessionId" in target) {
        yield* store.set(
          SessionBinding.restore({ sessionKey, agent: conn.agent, sessionId, cwd: live.cwd }).toSnapshot()
        );
      }
      live.keys.add(sessionKey);
    }
    return sessionHandle(conn, live, sessionKey);
  });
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

interface Timeouts {
  readonly handshakeTimeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly cancelTimeoutMs: number;
}
