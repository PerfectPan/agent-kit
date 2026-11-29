import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Platform } from "@rivus/agent-kit-platform/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import { createNodePlatform } from "@rivus/agent-kit-platform-node/public";
import * as Layer from "effect/Layer";

import { HarnessLive } from "../../src/infra/factories/harness-live.js";
import type { HarnessServices } from "../../src/application/use-cases/plan-install.js";

const homes: string[] = [];
const isWin = process.platform === "win32";
/** The harness resolves paths with forward separators on every platform; the home spells its paths the same way. */
const forward = (path: string): string => (isWin ? path.replaceAll("\\", "/") : path);

/**
 * A throwaway home with an explicit environment: HOME points at it, PATH holds only its own `bin` (empty unless a test
 * puts fake agent commands there), and nothing else from the real environment, so no test reads or writes a real
 * agent home.
 */
export interface TestHome {
  readonly home: string;
  readonly bin: string;
  readonly env: Readonly<Record<string, string>>;
  readonly platform: Platform;
  path(relative: string): string;
  write(relative: string, content: string): void;
  read(relative: string): string | undefined;
  /** A Node script on the home's PATH under `name`, as an agent CLI the harness runs. */
  command(name: string, script: string): void;
  /** Removes a command, as a CLI gone from PATH. */
  removeCommand(name: string): void;
  /** A hook command that runs the script `command` installed, for an agent that spawns hooks through a shell. */
  shellCommand(name: string): string;
  layer(platform?: Platform): Layer.Layer<HarnessServices>;
}

/**
 * Windows runs neither a shebang script nor a `.cmd` shim through `process.run`, and `findOnPath` takes `.exe` only:
 * each command gets an empty `.exe` for the lookup, and running that file starts Node on the script instead.
 */
function withScriptCommands(platform: Platform, bin: string): Platform {
  const base = platform.process.run.bind(platform.process);
  const run: Platform["process"]["run"] = (command, args, options) => {
    const script = command.startsWith(`${bin}/`) && command.endsWith(".exe") ? command.slice(0, -4) : undefined;
    return script === undefined ? base(command, args, options) : base(process.execPath, [script, ...args], options);
  };
  return {
    ...platform,
    // The rest is inherited: copying it would read `self`, which throws on Windows.
    process: Object.assign(Object.create(platform.process), { run })
  };
}

export function testHome(extraEnv: Readonly<Record<string, string>> = {}): TestHome {
  // realpath: macOS's temporary directory is behind a symlink, and planned paths are resolved; the native call also
  // expands the 8.3 short names of a Windows temporary directory, as the platform's realpath does.
  const home = forward(realpathSync.native(mkdtempSync(join(tmpdir(), "agent-kit-harness-"))));
  homes.push(home);
  const bin = `${home}/bin`;
  mkdirSync(bin);
  const env = { HOME: home, PATH: bin, ...extraEnv };
  const base = createNodePlatform({ env, home });
  const platform = isWin ? withScriptCommands(base, bin) : base;
  const path = (relative: string): string => (isWin ? `${home}/${relative}` : join(home, relative));
  return {
    home,
    bin,
    env,
    platform,
    path,
    write(relative, content) {
      mkdirSync(dirname(path(relative)), { recursive: true });
      writeFileSync(path(relative), content);
    },
    read(relative) {
      try {
        return readFileSync(path(relative), "utf8");
      } catch {
        return undefined;
      }
    },
    command(name, script) {
      writeFileSync(join(bin, name), `#!${process.execPath}\n${script}`);
      if (isWin) {
        writeFileSync(join(bin, `${name}.exe`), "");
        return;
      }
      chmodSync(join(bin, name), 0o755);
    },
    removeCommand(name) {
      for (const file of isWin ? [name, `${name}.exe`] : [name]) {
        rmSync(join(bin, file), { force: true });
      }
    },
    // A shell on Windows cannot run a shebang script: the command names Node, with the separators shell-quote keeps.
    shellCommand: (name) => (isWin ? `"${forward(process.execPath)}" ${bin}/${name}` : `${bin}/${name}`),
    layer: (override = platform) => HarnessLive.pipe(Layer.provideMerge(Layer.succeed(PlatformService, override)))
  };
}

export function removeTestHomes(): void {
  const left: unknown[] = [];
  for (const home of homes.splice(0)) {
    try {
      // On Windows a handle a test left open, such as a lock's database, keeps its files undeletable; the retries give
      // a process that is still exiting, such as a lock holder, time to let go.
      rmSync(home, { recursive: true, force: true, ...(isWin ? { maxRetries: 10, retryDelay: 100 } : {}) });
    } catch (error) {
      left.push(error);
    }
  }
  if (left.length > 0) {
    // The one place a leaked handle shows: a home that stays behind fails its test instead of lingering in the temp dir.
    throw new AggregateError(left, "a test home could not be removed");
  }
}
