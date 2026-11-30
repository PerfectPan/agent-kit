import { type ChildProcess, spawn as spawnChild } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { Readable, Writable } from "node:stream";

import type {
  ChildHandle,
  Env,
  ExitStatus,
  OperatingSystem,
  PlatformProcess,
  ProcessIdentity,
  RunOptions,
  RunResult,
  SpawnOptions
} from "@rivus/agent-kit-platform/public";

import { createIdentify } from "./process-identity.js";
import { parseNpmNodeShim } from "./npm-shim.js";

/** How long an aborted or timed-out child may take to exit after SIGTERM before it gets SIGKILL, without a setting. */
const KILL_GRACE_MS = 2_000;
/** Per stream. `run` is for short commands, so more output than this fails the run instead of being truncated. */
const MAX_RUN_OUTPUT_BYTES = 4 * 1024 * 1024;
/** Node's own code for the same failure in `execFile`, so callers can tell it from a failure to start. */
const OUTPUT_LIMIT_CODE = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
/** How long a `run` grandchild that inherited stdout or stderr may hold them open after the child exits. */
const STDIO_DRAIN_MS = 1_000;
/** Larger `setTimeout` delays overflow and fire at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

function isRunning(child: ChildProcess): boolean {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

function terminate(child: ChildProcess, graceMs: number): void {
  if (!isRunning(child)) {
    return;
  }
  child.kill("SIGTERM");
  const escalation = setTimeout(
    () => {
      if (isRunning(child)) {
        child.kill("SIGKILL");
      }
    },
    Math.min(graceMs, MAX_TIMER_MS)
  );
  child.once("exit", () => clearTimeout(escalation));
}

function collect(stream: Readable, onOverflow: () => void): () => string {
  const chunks: Buffer[] = [];
  let size = 0;
  stream.on("data", (chunk: Buffer) => {
    size += chunk.byteLength;
    if (size > MAX_RUN_OUTPUT_BYTES) {
      onOverflow();
    } else {
      chunks.push(chunk);
    }
  });
  return () => Buffer.concat(chunks).toString("utf8");
}

async function run(
  command: string,
  args: readonly string[],
  options: RunOptions,
  defaultEnv: Env,
  os: OperatingSystem
): Promise<RunResult> {
  const { signal } = options;
  signal?.throwIfAborted();
  if (os === "win32" && /\.(?:cmd|bat)$/i.test(command)) {
    const target = isAbsolute(command)
      ? parseNpmNodeShim(
          await readFile(command, { encoding: "utf8", signal }).catch((error: unknown) => {
            signal?.throwIfAborted();
            throw error;
          })
        )
      : undefined;
    if (target === undefined) {
      throw Object.assign(new Error(`Unsupported Windows shim: ${command}; expected an absolute npm Node shim`), {
        code: "EINVAL"
      });
    }
    // Why: a shell would expand percent variables and reinterpret metacharacters in arguments. Use this host's
    // Node, not PATH or a shim-local node.exe; pass every caller argument separately, with Node's native quoting.
    args = [resolve(dirname(command), target.replaceAll("\\", "/")), ...args];
    command = process.execPath;
    signal?.throwIfAborted();
  }
  return new Promise((resolve, reject) => {
    const child = spawnChild(command, args, {
      cwd: options.cwd,
      env: options.env ?? defaultEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    let failure: unknown;
    let timedOut = false;
    let stopped = false;
    let drain: NodeJS.Timeout | undefined;
    const stop = () => {
      if (!stopped) {
        stopped = true;
        terminate(child, KILL_GRACE_MS);
      }
    };
    const overflow = (stream: string) => () => {
      failure ??= Object.assign(new Error(`${command} wrote more than ${MAX_RUN_OUTPUT_BYTES} bytes to ${stream}`), {
        code: OUTPUT_LIMIT_CODE
      });
      stop();
    };
    const stdout = collect(child.stdout, overflow("stdout"));
    const stderr = collect(child.stderr, overflow("stderr"));
    const timer = setTimeout(
      () => {
        timedOut = true;
        stop();
      },
      Math.min(options.timeoutMs, MAX_TIMER_MS)
    );
    signal?.addEventListener("abort", stop, { once: true });

    // A spawn failure emits "error" and then "close", without "exit".
    child.on("error", (error) => {
      failure ??= error;
    });
    child.once("exit", () => {
      clearTimeout(timer);
      drain = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, STDIO_DRAIN_MS);
    });
    child.once("close", (code, exitSignal) => {
      clearTimeout(timer);
      clearTimeout(drain);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted === true) {
        reject(signal.reason);
      } else if (failure !== undefined) {
        reject(failure);
      } else {
        resolve({ code, signal: exitSignal, stdout: stdout(), stderr: stderr(), timedOut });
      }
    });
  });
}

function spawn(command: string, args: readonly string[], options: SpawnOptions): ChildHandle {
  const { signal } = options;
  const killGraceMs = options.killGraceMs ?? KILL_GRACE_MS;
  const child = spawnChild(command, args, { cwd: options.cwd, env: options.env, stdio: "pipe", windowsHide: true });
  const exited = new Promise<ExitStatus>((resolve, reject) => {
    child.on("error", (error) => {
      if (child.pid === undefined) {
        reject(error);
      }
    });
    child.once("exit", (code, exitSignal) => resolve({ code, signal: exitSignal }));
  });
  // A caller that never awaits `exited` must not get an unhandled rejection for a failed spawn.
  exited.catch(() => undefined);
  if (signal !== undefined) {
    const abort = () => terminate(child, killGraceMs);
    if (signal.aborted) {
      abort();
    } else {
      signal.addEventListener("abort", abort, { once: true });
      child.once("close", () => signal.removeEventListener("abort", abort));
    }
  }
  // The casts are for compilations that include lib.dom, whose stream types @types/node declares separately.
  return {
    stdin: Writable.toWeb(child.stdin) as ChildHandle["stdin"],
    stdout: Readable.toWeb(child.stdout) as ChildHandle["stdout"],
    stderr: Readable.toWeb(child.stderr) as ChildHandle["stderr"],
    exited,
    kill(killSignal = "SIGTERM") {
      if (isRunning(child)) {
        child.kill(killSignal);
      }
    }
  };
}

export function createNodeProcess(env: Env, os: OperatingSystem): PlatformProcess {
  const identify = createIdentify(os);
  let self: ProcessIdentity | undefined;
  return {
    run: (command, args, options) => run(command, args, options, env, os),
    spawn,
    get self() {
      self ??= identify(process.pid);
      if (self === undefined) {
        throw new Error(`Could not identify the current process ${process.pid}`);
      }
      return self;
    },
    identify
  };
}
