export type Env = Readonly<Record<string, string | undefined>>;

export type OperatingSystem = "darwin" | "linux" | "win32";

/** `other` covers sockets, FIFOs and devices. Windows has no filesystem sockets or FIFOs, so the kind is rare there. */
export type FileKind = "file" | "dir" | "symlink" | "other";

/**
 * The identity of one file on one device. A replacement at the same path gets a new identity, and the birth time at
 * nanosecond resolution keeps the identity of a freed inode from recurring when its number is reused, so comparing the
 * identities of two `stat` readings tells whether the second names the file the first saw. A filesystem with a coarse
 * birth-time clock narrows this to a residual window, never widens it.
 */
export interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly birthtimeNs: bigint;
}

export interface FileStat {
  readonly kind: FileKind;
  readonly size: number;
  readonly mtimeMs: number;
  /** The file's identity, when the platform knows one; a use case that must tell a replacement from the file it saw reads it. */
  readonly identity?: FileIdentity;
}

export interface DirEntry {
  readonly name: string;
  readonly kind: FileKind;
}

/** Byte range of a file read; `end` is exclusive, like `Blob.slice`. */
export interface ByteRange {
  readonly start: number;
  readonly end?: number;
}

export interface PlatformFs {
  /**
   * Does not follow a symlink at `path` unless `followSymlinks` is set (lstat semantics). Resolves to `undefined`
   * when nothing is at `path`, a dangling symlink followed included, instead of rejecting with `ENOENT`: a session
   * adapter tells a missing root (`RootMissing`) by it, and a platform that rejects there reports every root the
   * user does not have as unreadable (`ReadFailed`).
   */
  stat(path: string, options?: { readonly followSymlinks?: boolean }): Promise<FileStat | undefined>;
  /** Resolves to `undefined` when the target does not exist; path checks then resolve the nearest existing parent. */
  realpath(path: string): Promise<string | undefined>;
  /**
   * Lists entries without following symlinks. Rejects when `dir` does not exist or is not a directory; callers that
   * may see a missing directory call `stat` first.
   */
  list(dir: string): Promise<DirEntry[]>;
  /** Raw chunks; split them with `splitLines`, which tracks byte offsets. */
  read(path: string, range?: ByteRange): AsyncIterable<Uint8Array>;
  /**
   * Writes a temp file next to `path` and renames it over `path`. Without `mode`, an existing file keeps its mode.
   * A symlink at `path` is replaced by a regular file, not written through, so callers `realpath` first. `mode` is
   * POSIX permission bits. Windows has none: Node's `fs.stat` reports 0o666 for a writable file and 0o444 for a
   * read-only one, while this port's `stat` carries no mode. There `chmod` looks only at the owner write bit 0o200:
   * a `mode` without it sets the read-only attribute, and nothing else follows from the bits. That attribute is not
   * without effect, though: libuv renames with `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING)`, which fails with
   * `EPERM` over a read-only `path`, where POSIX `rename(2)` replaces a read-only file. A `writeAtomic` on a file a
   * caller made read-only, an agent configuration for one, therefore fails on Windows only.
   */
  writeAtomic(path: string, data: Uint8Array | string, options?: { readonly mode?: number }): Promise<void>;
  /** Creates an empty file only if `path` does not exist; resolves to `false` when it already exists. */
  createExclusive(path: string): Promise<boolean>;
  /**
   * Creates a directory and its missing parents, like `mkdir -p`; resolves when it already exists. Rejects when
   * `path` or one of its parents is a file.
   */
  mkdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /**
   * Removes a file, a symlink (not its target) or an empty directory. Resolves when nothing is at `path`; rejects for a
   * non-empty directory.
   */
  remove(path: string): Promise<void>;
}

export interface ExitStatus {
  readonly code: number | null;
  readonly signal: string | null;
}

export interface RunOptions {
  readonly cwd?: string;
  /**
   * The complete child environment; defaults to `Platform.env`, never the live process environment. On Windows,
   * libuv copies `HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `PATH`, `SYSTEMDRIVE`, `SYSTEMROOT`, `TEMP`, `USERDOMAIN`,
   * `USERNAME`, `USERPROFILE` and `WINDIR` from the parent process when this one lacks them, so the child may carry
   * these whatever `env` says.
   */
  readonly env?: Env;
  /**
   * When it elapses, the child gets SIGTERM, then SIGKILL after a grace period, and the result has `timedOut`. On
   * Windows, where a signal terminates the child at once, SIGTERM ends it and the grace period never runs.
   */
  readonly timeoutMs: number;
  /** Aborting stops the child the same way and rejects with `signal.reason`. */
  readonly signal?: AbortSignal;
}

export interface RunResult extends ExitStatus {
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface SpawnOptions {
  readonly cwd: string;
  /**
   * The complete child environment; the parent environment is not inherited, except on Windows for the variables
   * named on `RunOptions.env`, which libuv copies from the parent process when this one lacks them.
   */
  readonly env: Env;
  /**
   * Aborting sends SIGTERM, then SIGKILL after a grace period. On Windows SIGTERM already terminates the child,
   * and `exited` reports the signal sent.
   */
  readonly signal?: AbortSignal;
  /**
   * How long an aborted child may take to exit after SIGTERM before it gets SIGKILL; 2 s by default. A host that
   * terminates on its own schedule sets a shorter one so its escalation does not wait out the platform's. It never
   * elapses on Windows, where SIGTERM already terminates the child.
   */
  readonly killGraceMs?: number;
}

export interface ChildHandle {
  readonly stdin: WritableStream<Uint8Array>;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<ExitStatus>;
  /** On Windows either signal terminates the child at once, and `exited` reports the one sent. */
  kill(signal?: "SIGTERM" | "SIGKILL"): void;
}

/** Not supported on win32, where `self` and `identify` throw. */
export interface ProcessIdentity {
  readonly host: string;
  readonly bootId: string;
  readonly pid: number;
  /** Compared for equality only: a reused pid has a different start time within the same boot. */
  readonly startTime: number;
}

export interface PlatformProcess {
  /**
   * Runs a short command without a shell and with stdin closed. A non-zero exit or a terminating signal resolves;
   * failing to start rejects with the spawn error (an errno `code`); writing more than 4 MiB to stdout or stderr rejects
   * with code `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`. Output stops being collected shortly
   * after the command exits, even if a grandchild keeps stdout open.
   * The Node adapter on Windows also accepts absolute paths to standard npm Node `.cmd` / `.bat` shims, executing
   * their script with the host's Node runtime. Other batch files reject with `EINVAL`; `spawn` does not resolve shims.
   */
  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult>;
  spawn(command: string, args: readonly string[], options: SpawnOptions): ChildHandle;
  readonly self: ProcessIdentity;
  identify(pid: number): ProcessIdentity | undefined;
}

export interface PlatformClock {
  now(): number;
  /** Lease expiry is judged with the observer's monotonic clock, never with wall-clock time from another process. */
  monotonic(): number;
}

export type SqliteValue = null | number | bigint | string | Uint8Array;

export interface SqliteRunResult {
  readonly changes: number | bigint;
  readonly lastInsertRowid: number | bigint;
}

export interface SqliteStatement {
  run(...params: SqliteValue[]): SqliteRunResult;
  get(...params: SqliteValue[]): Record<string, SqliteValue> | undefined;
  all(...params: SqliteValue[]): Record<string, SqliteValue>[];
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

export interface PlatformSqlite {
  /** Creates a missing database file, except with `readonly`, where opening a missing file throws. */
  open(path: string, options?: { readonly readonly?: boolean }): SqliteDatabase;
}

/** A byte compression an agent may store its session files in. */
export type Compression = "zstd";

/**
 * Decodes the available bytes of a compressed session source, including concatenated frames. An incomplete final
 * frame may yield partial output; a non-frame suffix after complete frames is normally ignored. Corrupt frames
 * still throw. On Node 23.10.0, 24.14.1 and 24.18.0, a non-frame suffix can also throw when the last complete
 * frame's decoded output is a positive multiple of 16384 bytes: zlib attempts to decode the suffix in the same
 * call, before the adapter can ignore it. The host supplies this capability when it has the codec.
 */
export type Decompress = (format: Compression, bytes: Uint8Array) => Uint8Array;

/** A plain HTTP request passed through `Platform.fetch`; avoids DOM types so plain ES2024 consumers type-check. */
export interface PlatformHttpRequest {
  readonly method?: "GET" | "POST";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

/** A plain HTTP response returned by `Platform.fetch` with lowercase header names. */
export interface PlatformHttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type PlatformFetch = (url: string, options: PlatformHttpRequest) => Promise<PlatformHttpResponse>;

/**
 * Host capabilities injected into use cases. A use case declares only the part it needs, for example
 * `Pick<Platform, "fs" | "env" | "home">`.
 */
export interface Platform {
  readonly env: Env;
  readonly home: string;
  readonly os: OperatingSystem;
  readonly fs: PlatformFs;
  readonly process: PlatformProcess;
  readonly clock: PlatformClock;
  readonly sqlite?: PlatformSqlite;
  /** Present when the host can decode a compressed session source; absent otherwise. */
  readonly decompress?: Decompress;
  /** Present when the host can perform outbound HTTP requests; absent otherwise. */
  readonly fetch?: PlatformFetch;
}
