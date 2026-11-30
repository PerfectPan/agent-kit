import { homeFromRule } from "@rivus/agent-kit-catalog/spi";
import {
  type InstallAdapter,
  type InstallContext,
  type BundleRef,
  type FinishSelector,
  ownerSlug,
  renderBridgeHook,
  renderSharedSkill,
  sharedAgentsDir,
  finishSelectorsOf
} from "@rivus/agent-kit-harness/spi";
import { piHookDialect } from "./hooks.js";
import {
  PI_ID,
  PI_HOME,
  PI_EXTENSIONS_DIR,
  PI_SETTINGS_FILE,
  PI_EXTENSIONS_POINTER,
  PI_EXTENSION_SUFFIXES,
  PI_EXTENSION_SUFFIX
} from "./facts.js";

// https://github.com/earendil-works/pi/blob/75a9972/packages/coding-agent/src/core/extensions/loader.ts: every `*.ts` or `*.js` file in
// `~/.pi/agent/extensions/` loads as an extension, `export default function (pi) { pi.on(...) }`, and handlers get
// `ctx.cwd` and `ctx.sessionManager.getSessionId()`.
function piHome(context: InstallContext): string {
  return homeFromRule(PI_ID, PI_HOME, context).path;
}

function piExtensionsDir(context: InstallContext): string {
  return `${piHome(context)}/${PI_EXTENSIONS_DIR}`;
}

function piExtensionFile(context: InstallContext, bundle: BundleRef): string {
  return `${piExtensionsDir(context)}/${ownerSlug(bundle.owner)}${PI_EXTENSION_SUFFIX}`;
}

/**
 * The extension that forwards Pi's events to the hook command, in the payload shape the Pi HookDialect reads: the
 * event with its name as `type`, plus `sessionId` and `cwd` from the handler's context. The payloads `finish` marks
 * (the dialect's finish-phase events, a switch only for its finish field values) wait for the command to exit, at
 * most 5 s, so Pi, which awaits each handler, cannot forward the next event before them; the command runs through
 * the shell with the payload on stdin, and a failure never reaches Pi. Exported for the bridge tests, which render
 * sources with selector records the built-in dialect has none of.
 */
export function bridgeSource(
  owner: string,
  command: string,
  events: readonly string[],
  finish: Readonly<Record<string, FinishSelector>>
): string {
  return `// Generated for ${owner} by @rivus/agent-kit: forwards Pi events to its hook command.
// Reinstalling overwrites this file; uninstalling removes it.
import { spawn, spawnSync } from "node:child_process"
import type { ChildProcess } from "node:child_process"

const COMMAND = ${JSON.stringify(command)}
const EVENTS: string[] = ${JSON.stringify(events)}
const FINISH = ${JSON.stringify(finish)}
// A finish event waits for its command this long; the cutoff then ends the command's whole process tree.
const TIMEOUT_MS = 5000

// A switch event is finish only for the field values its dialect maps to finish.
function isFinish(payload: any, type: string): boolean {
  const selector = Object.hasOwn(FINISH, type) ? FINISH[type] : undefined
  if (selector === undefined) return false
  if (selector === null) return true
  let value: any = payload
  for (const key of selector.path) value = value != null && Object.hasOwn(value, key) ? value[key] : undefined
  return selector.values.includes(value) || (selector.otherwise === true && !selector.others.includes(value))
}

// A finish command leads its own process group (a session on POSIX), which the cutoff ends as a whole.
function start(payload: string, finish: boolean): ChildProcess {
  const child = spawn(COMMAND, { shell: true, detached: finish && process.platform !== "win32", stdio: ["pipe", "ignore", "ignore"] })
  child.on("error", () => {})
  child.stdin.on("error", () => {})
  child.stdin.end(payload)
  return child
}

// Ends the command's process tree, the shell and every process it started. Windows ends the tree with taskkill, which
// gets the bridge's bound too, so a stuck one cannot hold the agent for good; POSIX signals the command's process group
// through the negative pid. It runs from a timer, outside the handler's try/catch, so it must not throw.
function cutOff(child: ChildProcess): void {
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true, timeout: TIMEOUT_MS })
    } else {
      process.kill(-child.pid, "SIGTERM")
    }
  } catch {}
}

// Resolves when the command exits, or at the cutoff once its tree is being ended.
function waitFor(child: ChildProcess): Promise<void> {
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

async function forward(type: string, payload: string, finish: boolean): Promise<void> {
  try {
    const child = start(payload, finish)
    if (finish) await waitFor(child)
  } catch {}
}

export default function (pi: any) {
  for (const type of EVENTS) {
    pi.on(type, async (event: any, ctx: any) => {
      let sessionId: string | undefined
      try {
        sessionId = ctx?.sessionManager?.getSessionId?.()
      } catch {}
      // The payload read, its stringify, the finish check and the finish wait share forward's fail-open boundary.
      try {
        const payload = { ...event, type, sessionId, cwd: ctx?.cwd }
        await forward(type, JSON.stringify(payload), isFinish(payload, type))
      } catch {}
    })
  }
}
`;
}

/** Hooks reach Pi through a bridge extension in its extensions directory, which Pi loads without configuration. */
export const piInstallAdapter: InstallAdapter = {
  specificationVersion: "harness-v1",
  agent: PI_ID,
  hookStrategies: ["native-plugin"],
  skillStrategies: ["scan-directory"],
  roots: (context) => [piHome(context), sharedAgentsDir(context)],
  hookFile: (_strategy, bundle) =>
    `${piExtensionsDir({ home: "~", env: {} })}/${ownerSlug(bundle.owner)}${PI_EXTENSION_SUFFIX}`,
  renderHooks: (strategy, registrations, bundle, context) =>
    renderBridgeHook(strategy, registrations, piExtensionFile(context, bundle), (command) =>
      bridgeSource(
        bundle.owner,
        command,
        [...new Set(registrations.map(({ event }) => event))].toSorted(),
        finishSelectorsOf(piHookDialect.events)
      )
    ),
  renderSkill: renderSharedSkill,
  legacySources: (context) => [
    { kind: "files", dir: piExtensionsDir(context), extensions: PI_EXTENSION_SUFFIXES },
    {
      kind: "entries",
      format: "json",
      path: `${piHome(context)}/${PI_SETTINGS_FILE}`,
      pointer: PI_EXTENSIONS_POINTER,
      memberIn: "element"
    }
  ],
  bridgeSources: (context) => [
    {
      dir: piExtensionsDir(context),
      extensions: PI_EXTENSION_SUFFIXES,
      events: Object.keys(piHookDialect.events).toSorted()
    }
  ]
};
