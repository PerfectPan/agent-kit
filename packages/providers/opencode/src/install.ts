import {
  type HookRegistration,
  type InstallAdapter,
  type BundleRef,
  type InstallContext,
  ownerSlug,
  renderBridgeHook,
  renderSharedSkill,
  sharedAgentsDir,
  configHome,
  aliasesOf,
  finishSelectorsOf,
  type FieldPath,
  type FinishSelector,
  type HookDialect,
  type HookEventSpec
} from "@rivus/agent-kit-harness/spi";
import { opencodeHookDialect } from "./hooks.js";
import {
  OPENCODE_CURRENT_SESSION_FIELD as opencodeCurrentSessionField,
  OPENCODE_ID,
  OPENCODE_PLUGINS_DIR,
  OPENCODE_CONFIG_FILE,
  OPENCODE_PLUGINS_POINTER,
  OPENCODE_PLUGIN_SUFFIX,
  OPENCODE_PLUGIN_SUFFIXES
} from "./facts.js";

// https://opencode.ai/docs/plugins: every `{plugin,plugins}/*.{js,ts}` file in the configuration directory loads at
// start, and every export of a plugin module must be a plugin function. Checked against packages/opencode/src/config
// at a697115.

/** opencode's configuration directory: `$XDG_CONFIG_HOME/opencode`, or `~/.config/opencode`. */
function opencodeConfigDir(context: InstallContext): string {
  return `${configHome(context)}/${OPENCODE_ID}`;
}

function opencodePluginsDir(context: InstallContext): string {
  return `${opencodeConfigDir(context)}/${OPENCODE_PLUGINS_DIR}`;
}

function opencodePluginFile(context: InstallContext, bundle: BundleRef): string {
  return `${opencodePluginsDir(context)}/${ownerSlug(bundle.owner)}${OPENCODE_PLUGIN_SUFFIX}`;
}

/** The registered events with every spelling the dialect accepts for them. */
export function bridgedEvents(dialect: HookDialect, registrations: readonly HookRegistration[]): readonly string[] {
  return [...new Set(registrations.flatMap(({ event }) => [event, ...aliasesOf(dialect.events, event)]))].toSorted();
}

const spellings = (name: string): readonly string[] => [name, ...aliasesOf(opencodeHookDialect.events, name)];

/**
 * The paths the dialect reads an event's session id from, without the field the bridge adds: the bridge remembers
 * only an id the dialect would read as that event's own session, so neither another object's `id` nor its own field
 * becomes the memory.
 */
function namedSessionPaths(spec: HookEventSpec | undefined): readonly FieldPath[] {
  const source = spec?.fields?.sessionId ?? opencodeHookDialect.fields.sessionId;
  return (source?.paths ?? []).filter((path) => path.length !== 1 || path[0] !== opencodeCurrentSessionField);
}

/** Each spelling of an event whose session id paths replace the dialect's, with those paths. */
function eventSessionPaths(): Readonly<Record<string, readonly FieldPath[]>> {
  return Object.fromEntries(
    Object.entries(opencodeHookDialect.events).flatMap(([name, spec]) =>
      spec.fields?.sessionId === undefined
        ? []
        : spellings(name).map((event): [string, readonly FieldPath[]] => [event, namedSessionPaths(spec)])
    )
  );
}

/** Each spelling of an event that ends the session it names. */
function sessionEndEvents(): readonly string[] {
  return Object.entries(opencodeHookDialect.events).flatMap(([name, { lifecycle }]) =>
    // A switch picks its mapping per payload, so only a fixed mapping ends the session on every payload.
    !("cases" in lifecycle) && lifecycle.phase === "finish" && lifecycle.scope === "session" ? spellings(name) : []
  );
}

/**
 * The plugin that forwards opencode's events to the hook command, in the payload shape, `currentSessionId`
 * included, that the opencode HookDialect describes. Each callback runs inside one try/catch, so a payload that throws
 * while it is read, waited on or forwarded never rejects the callback into opencode. opencode calls an event hook
 * without awaiting it, so the sends of one plugin instance are chained: a finish command, which the bridge waits for,
 * holds back the sends that follow it. A tool hook, which opencode awaits on the tool's own path, only queues its
 * send. The plugin cannot import the kit, so the path walk is inlined. Exported for the bridge tests, which render
 * sources with selector records the built-in dialect has none of.
 */
export function bridgeSource(
  owner: string,
  command: string,
  events: readonly string[],
  finish: Readonly<Record<string, FinishSelector>>
): string {
  return `// Generated for ${owner} by @rivus/agent-kit: forwards opencode events to its hook command.
// Reinstalling overwrites this file; uninstalling removes it.
import { spawn, spawnSync } from "node:child_process"

const COMMAND = ${JSON.stringify(command)}
const EVENTS = new Set(${JSON.stringify(events)})
const FINISH = ${JSON.stringify(finish)}
const SESSION_PATHS = ${JSON.stringify(namedSessionPaths(undefined))}
const EVENT_SESSION_PATHS = ${JSON.stringify(eventSessionPaths())}
const SESSION_ENDS = new Set(${JSON.stringify(sessionEndEvents())})
const CURRENT_SESSION = ${JSON.stringify(opencodeCurrentSessionField)}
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
    // opencode awaits a tool hook on the tool's own path, so the hook only queues its send: the chain forwards it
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

/** Hooks reach opencode through a bridge plugin in its plugins directory, which opencode loads without configuration. */
export const opencodeInstallAdapter: InstallAdapter = {
  specificationVersion: "harness-v1",
  agent: OPENCODE_ID,
  hookStrategies: ["native-plugin"],
  skillStrategies: ["scan-directory"],
  roots: (context) => [opencodeConfigDir(context), sharedAgentsDir(context)],
  hookFile: (_strategy, bundle) =>
    `${opencodePluginsDir({ home: "~", env: {} })}/${ownerSlug(bundle.owner)}${OPENCODE_PLUGIN_SUFFIX}`,
  renderHooks: (strategy, registrations, bundle, context) =>
    renderBridgeHook(strategy, registrations, opencodePluginFile(context, bundle), (command) =>
      bridgeSource(
        bundle.owner,
        command,
        bridgedEvents(opencodeHookDialect, registrations),
        finishSelectorsOf(opencodeHookDialect.events)
      )
    ),
  renderSkill: renderSharedSkill,
  legacySources: (context) => [
    { kind: "files", dir: opencodePluginsDir(context), extensions: OPENCODE_PLUGIN_SUFFIXES },
    {
      kind: "entries",
      format: "json",
      path: `${opencodeConfigDir(context)}/${OPENCODE_CONFIG_FILE}`,
      pointer: OPENCODE_PLUGINS_POINTER,
      memberIn: "element"
    }
  ],
  bridgeSources: (context) => [
    {
      dir: opencodePluginsDir(context),
      extensions: OPENCODE_PLUGIN_SUFFIXES,
      events: Object.keys(opencodeHookDialect.events).toSorted()
    }
  ]
};
