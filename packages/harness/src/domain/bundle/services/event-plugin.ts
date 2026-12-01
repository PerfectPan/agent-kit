import type { HookRegistration } from "./hook-registrations.js";
import {
  aliasesOf,
  type FieldPath,
  type FinishSelector,
  type HookDialect,
  type HookEventSpec
} from "../../lifecycle/spi/hook-dialect.js";

/** The registered events with every spelling the dialect accepts for them. */
export function bridgedEvents(dialect: HookDialect, registrations: readonly HookRegistration[]): readonly string[] {
  return [...new Set(registrations.flatMap(({ event }) => [event, ...aliasesOf(dialect.events, event)]))].toSorted();
}

const spellings = (dialect: HookDialect, name: string): readonly string[] => [name, ...aliasesOf(dialect.events, name)];

/**
 * The paths the dialect reads an event's session id from, without the field the bridge adds: the bridge remembers
 * only an id the dialect would read as that event's own session, so neither another object's `id` nor its own field
 * becomes the memory.
 */
function namedSessionPaths(
  dialect: HookDialect,
  currentSessionField: string,
  spec: HookEventSpec | undefined
): readonly FieldPath[] {
  const source = spec?.fields?.sessionId ?? dialect.fields.sessionId;
  return (source?.paths ?? []).filter((path) => path.length !== 1 || path[0] !== currentSessionField);
}

/** Each spelling of an event whose session id paths replace the dialect's, with those paths. */
function eventSessionPaths(
  dialect: HookDialect,
  currentSessionField: string
): Readonly<Record<string, readonly FieldPath[]>> {
  return Object.fromEntries(
    Object.entries(dialect.events).flatMap(([name, spec]) =>
      spec.fields?.sessionId === undefined
        ? []
        : spellings(dialect, name).map((event): [string, readonly FieldPath[]] => [
            event,
            namedSessionPaths(dialect, currentSessionField, spec)
          ])
    )
  );
}

/** Each spelling of an event that ends the session it names. */
function sessionEndEvents(dialect: HookDialect): readonly string[] {
  return Object.entries(dialect.events).flatMap(([name, { lifecycle }]) =>
    // A switch picks its mapping per payload, so only a fixed mapping ends the session on every payload.
    !("cases" in lifecycle) && lifecycle.phase === "finish" && lifecycle.scope === "session"
      ? spellings(dialect, name)
      : []
  );
}

/**
 * Why: event callbacks are not awaited by this plugin API, while tool callbacks are. Queue forwarding so a bounded
 * finish command delays later sends without blocking tools. Keep every callback fail-open, including serialization.
 * The provider supplies native session paths and event mappings; the generated plugin has no kit dependency.
 */
export function eventPluginBridgeSource({
  dialect,
  currentSessionField,
  owner,
  command,
  events,
  finish
}: {
  readonly dialect: HookDialect;
  readonly currentSessionField: string;
  readonly owner: string;
  readonly command: string;
  readonly events: readonly string[];
  readonly finish: Readonly<Record<string, FinishSelector>>;
}): string {
  return `// Generated for ${owner} by @rivus/agent-kit: forwards ${dialect.agent} events to its hook command.
// Reinstalling overwrites this file; uninstalling removes it.
import { spawn, spawnSync } from "node:child_process"

const COMMAND = ${JSON.stringify(command)}
const EVENTS = new Set(${JSON.stringify(events)})
const FINISH = ${JSON.stringify(finish)}
const SESSION_PATHS = ${JSON.stringify(namedSessionPaths(dialect, currentSessionField, undefined))}
const EVENT_SESSION_PATHS = ${JSON.stringify(eventSessionPaths(dialect, currentSessionField))}
const SESSION_ENDS = new Set(${JSON.stringify(sessionEndEvents(dialect))})
const CURRENT_SESSION = ${JSON.stringify(currentSessionField)}
// A finish event waits for its command this long; the cutoff then ends the command's whole process tree.
const TIMEOUT_MS = 5000

function namedSessionId(payload, type) {
  const paths = Object.hasOwn(EVENT_SESSION_PATHS, type) ? EVENT_SESSION_PATHS[type] : SESSION_PATHS
  for (const path of paths) {
    let value = payload
    for (const key of path) value = value != null && Object.hasOwn(value, key) ? value[key] : undefined
    if (typeof value === "string" && value !== "") return value
  }
  return undefined
}

// A switch event is finish only for the field values its dialect maps to finish.
function isFinish(payload, type) {
  const selector = Object.hasOwn(FINISH, type) ? FINISH[type] : undefined
  if (selector === undefined) return false
  if (selector === null) return true
  let value = payload
  for (const key of selector.path) value = value != null && Object.hasOwn(value, key) ? value[key] : undefined
  return selector.values.includes(value) || (selector.otherwise === true && !selector.others.includes(value))
}

// A finish command leads its own process group (a session on POSIX), which the cutoff ends as a whole.
function start(payload, finish) {
  const child = spawn(COMMAND, { shell: true, detached: finish && process.platform !== "win32", stdio: ["pipe", "ignore", "ignore"] })
  child.on("error", () => {})
  child.stdin.on("error", () => {})
  child.stdin.end(payload)
  return child
}

// Ends the command's process tree, the shell and every process it started. Windows ends the tree with taskkill, which
// gets the bridge's bound too, so a stuck one cannot hold the agent for good; POSIX signals the command's process group
// through the negative pid. It runs from a timer, outside every callback's try/catch, so it must not throw.
function cutOff(child) {
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true, timeout: TIMEOUT_MS })
    } else {
      process.kill(-child.pid, "SIGTERM")
    }
  } catch {}
}

// Resolves when the command exits, or at the cutoff once its tree is being ended.
function waitFor(child) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cutOff(child)
      resolve()
    }, TIMEOUT_MS)
    child.on("exit", () => {
      clearTimeout(timer)
      resolve()
    })
    child.on("error", () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

async function send(payload, finish) {
  const child = start(JSON.stringify(payload), finish)
  if (finish) await waitFor(child)
}

export const AgentKitHooks = async ({ directory }) => {
  let currentSessionId
  // The sends of this plugin instance, one after another: a finish command's wait holds back the sends that follow
  // it, and a send that fails does not break the chain.
  let sends = Promise.resolve()
  function accept(payload, type) {
    const named = namedSessionId(payload, type)
    if (SESSION_ENDS.has(type)) {
      if (named === currentSessionId) currentSessionId = undefined
    } else if (named !== undefined) {
      currentSessionId = named
    }
    if (!EVENTS.has(type)) return
    const body = named === undefined && currentSessionId !== undefined ? { ...payload, [CURRENT_SESSION]: currentSessionId } : payload
    sends = sends
      .then(() => send(body, isFinish(body, type)))
      .catch(() => {})
    return sends
  }
  return {
    event: async (input) => {
      try {
        const event = input?.event
        await accept({ ...event, directory }, event?.type)
      } catch {}
    },
    // The host awaits a tool hook on the tool's own path, so the hook only queues its send: the chain forwards it
    // after a finish command, without holding the tool up for that command.
    "tool.execute.before": async (input) => {
      try {
        accept({ type: "tool.execute.before", properties: input, directory }, "tool.execute.before")
      } catch {}
    },
    "tool.execute.after": async (input) => {
      try {
        accept({ type: "tool.execute.after", properties: input, directory }, "tool.execute.after")
      } catch {}
    }
  }
}
`;
}
