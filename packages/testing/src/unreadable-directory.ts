import type { ByteRange } from "@rivus/agent-kit-platform/public";
import type { SessionPlatform } from "@rivus/agent-kit-sessions/public";

/** What an `unreadableDirectory` view denies of its directory, as permission bits do on POSIX. */
export interface DirectoryDenial {
  /** `list` of the directory rejects with `EACCES`, as it does without read permission. */
  readonly list: boolean;
  /** Reaching anything below the directory rejects with `EACCES`, as it does without execute permission. */
  readonly enter: boolean;
}

/** The error the Node platform's file system calls throw for a path they may not touch. */
function denied(syscall: "stat" | "scandir" | "open", path: string): Error {
  return Object.assign(new Error(`EACCES: permission denied, ${syscall} '${path}'`), { code: "EACCES", path });
}

/**
 * A view of `platform` on which `dir` denies what `deniedBy` names: listing it, reaching anything below it (its
 * `stat`, `list` and `read`, and a database open), or both. `stat` of `dir` itself still answers, as it does for a
 * directory without permissions, which is what a `discover` sees when a session root is `chmod 000` — a case a
 * Windows test cannot produce with the file system itself. `beforeFailure` runs once, before the first rejection.
 */
export function unreadableDirectory(
  platform: SessionPlatform,
  dir: string,
  deniedBy: DirectoryDenial,
  beforeFailure?: () => void
): SessionPlatform {
  const { fs, sqlite } = platform;
  let failed = false;
  // The promise-returning calls reject, as the Node platform's do; a `read` generator and a database open throw.
  const deny = (syscall: "stat" | "scandir" | "open", path: string): Error => {
    if (!failed) {
      failed = true;
      beforeFailure?.();
    }
    return denied(syscall, path);
  };
  const below = (path: string): boolean => path.startsWith(`${dir}/`);
  return {
    fs: {
      stat: (path, options) => {
        if (deniedBy.enter && below(path)) {
          return Promise.reject(deny("stat", path));
        }
        return fs.stat(path, options);
      },
      list: (target) => {
        if ((deniedBy.list && target === dir) || (deniedBy.enter && below(target))) {
          return Promise.reject(deny("scandir", target));
        }
        return fs.list(target);
      },
      async *read(path: string, range?: ByteRange) {
        if (deniedBy.enter && below(path)) {
          throw deny("open", path);
        }
        yield* fs.read(path, range);
      }
    },
    sqlite:
      sqlite === undefined
        ? undefined
        : {
            open: (path, options) => {
              if (deniedBy.enter && below(path)) {
                throw deny("open", path);
              }
              return sqlite.open(path, options);
            }
          },
    decompress: platform.decompress,
    os: platform.os
  };
}
