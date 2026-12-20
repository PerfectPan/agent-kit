import { definedFields } from "@rivus/agent-kit-catalog/public";
import { createStreamFolder } from "@rivus/agent-kit-sessions/public";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import { AcpSession } from "../../domain/acp-session/aggregates/acp-session.js";
import { firstPromptBlocks, sessionMeta, type SessionSetup } from "../../domain/acp-session/services/session-setup.js";
import { type AcpProfile } from "../../domain/acp-session/spi/acp-profile.js";
import { type McpServerConfig } from "../../domain/acp-session/value-objects/mcp-server.js";
import { type PromptBlock } from "../../domain/acp-session/value-objects/prompt-block.js";
import { SessionBinding } from "../../domain/acp-session/value-objects/session-binding.js";
import {
  type AcpRequestFailed,
  type AcpTimeout,
  type AuthRequired,
  type BindingNotFound,
  type ConnectionClosed,
  invalidOption,
  type LoadUnsupported,
  type TurnActive
} from "../errors.js";
import { type SessionBindingStoreFailure, type SessionBindingStoreShape } from "../ports.js";
import { sessionRoot } from "./client-fs.js";
import {
  type ConnectionState,
  connectionClosed,
  type LiveSession,
  type LoadFailure,
  requestError,
  shutdown,
  step
} from "./connection.js";
import { type AcpSessionHandle, sessionHandle } from "./live-session.js";
import { type WireFailure } from "./wire.js";

export interface SessionDefaults {
  readonly mcpServers?: readonly McpServerConfig[];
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

export type NewSessionError =
  | ConnectionClosed
  | AuthRequired
  | AcpRequestFailed
  | AcpTimeout
  | TurnActive
  | SessionBindingStoreFailure;

export type LoadSessionError = NewSessionError | LoadUnsupported | BindingNotFound;

/** MCP servers for one session: its own list, else the connection default, else none. */
function sessionMcpServers(
  options: { readonly mcpServers?: readonly McpServerConfig[] },
  defaults: SessionDefaults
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

/**
 * The open session with this id: the one already on the connection, the one a concurrent call is loading, or one
 * loaded now. The load runs in the connection's Scope, so a caller that stops waiting does not fail the others.
 */
function openLoaded(
  conn: ConnectionState,
  defaults: SessionDefaults,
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

export function newSession(
  conn: ConnectionState,
  defaults: SessionDefaults,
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

export function loadSession(
  conn: ConnectionState,
  defaults: SessionDefaults,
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
