import { posix } from "node:path";
import type { ByteRange, Decompress, DirEntry, FileIdentity, FileStat } from "@rivus/agent-kit-platform/public";
import type { SessionPlatform } from "@rivus/agent-kit-sessions/public";

const encoder = new TextEncoder();

interface StoredFile {
  bytes: Uint8Array;
  mtimeMs: number;
  identity: FileIdentity;
}

interface RecordedRead {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly bytes: number;
}

export interface MutableSessionFs {
  readonly platform: SessionPlatform;
  readonly reads: RecordedRead[];
  bytesRead(): number;
  resetReads(): void;
  set(path: string, content: string | Uint8Array, options?: { mtimeMs?: number; replaceIdentity?: boolean }): void;
  append(path: string, chunk: string | Uint8Array, mtimeMs?: number): void;
  remove(path: string): void;
  bytes(path: string): Uint8Array;
}

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? encoder.encode(content) : Uint8Array.from(content);
}

function normalize(rawPath: string): string {
  const normalized = posix.normalize(rawPath.startsWith("/") ? rawPath : `/${rawPath}`);
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

function enoent(path: string): Error {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
}

/**
 * In-memory mutable `SessionPlatform` for incremental transcript tests. Preserves `FileIdentity` across appends and
 * in-place rewrites unless `replaceIdentity: true` is passed, and records every `fs.read` byte range.
 */
export function createMutableSessionFs(
  initial: Readonly<Record<string, string | Uint8Array>> = {},
  options: { readonly decompress?: Decompress; readonly baseTimeMs?: number } = {}
): MutableSessionFs {
  const files = new Map<string, StoredFile>();
  const reads: RecordedRead[] = [];
  let nextIno = 1n;
  let tick = options.baseTimeMs ?? 1_700_000_000_000;

  const newIdentity = (): FileIdentity => {
    const ino = nextIno;
    nextIno += 1n;
    return { dev: 1n, ino, birthtimeNs: BigInt(tick) * 1_000_000n };
  };

  const set = (
    rawPath: string,
    content: string | Uint8Array,
    opts?: { mtimeMs?: number; replaceIdentity?: boolean }
  ): void => {
    const path = normalize(rawPath);
    tick += 10;
    const prev = files.get(path);
    const identity = prev === undefined || opts?.replaceIdentity ? newIdentity() : prev.identity;
    files.set(path, {
      bytes: toBytes(content),
      mtimeMs: opts?.mtimeMs ?? tick,
      identity
    });
  };

  for (const [path, content] of Object.entries(initial)) {
    set(path, content);
  }

  const hasDir = (dir: string): boolean => {
    const prefix = dir === "/" ? "/" : `${dir}/`;
    for (const filePath of files.keys()) {
      if (filePath.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  };

  const fs: SessionPlatform["fs"] = {
    async stat(rawPath: string): Promise<FileStat | undefined> {
      const path = normalize(rawPath);
      const file = files.get(path);
      if (file !== undefined) {
        return { kind: "file", size: file.bytes.byteLength, mtimeMs: file.mtimeMs, identity: file.identity };
      }
      if (hasDir(path)) {
        return { kind: "dir", size: 0, mtimeMs: tick };
      }
      return undefined;
    },
    async list(rawDir: string): Promise<DirEntry[]> {
      const dir = normalize(rawDir);
      const prefix = dir === "/" ? "/" : `${dir}/`;
      const seen = new Map<string, "file" | "dir">();
      for (const filePath of files.keys()) {
        if (!filePath.startsWith(prefix)) {
          continue;
        }
        const rest = filePath.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash === -1) {
          seen.set(rest, "file");
        } else {
          seen.set(rest.slice(0, slash), "dir");
        }
      }
      if (seen.size === 0) {
        throw enoent(dir);
      }
      return [...seen.entries()]
        .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, kind]) => ({ name, kind }));
    },
    async *read(rawPath: string, range?: ByteRange): AsyncIterable<Uint8Array> {
      const path = normalize(rawPath);
      const file = files.get(path);
      if (file === undefined) {
        if (hasDir(path)) {
          throw Object.assign(new Error(`EISDIR: ${path}`), { code: "EISDIR" });
        }
        throw enoent(path);
      }
      const start = range?.start ?? 0;
      const end = Math.min(range?.end ?? file.bytes.byteLength, file.bytes.byteLength);
      const slice = start < end ? file.bytes.slice(start, end) : new Uint8Array(0);
      reads.push({ path, start, end, bytes: slice.byteLength });
      if (slice.byteLength > 0) {
        yield slice;
      }
    }
  };
  const platform: SessionPlatform = options.decompress === undefined ? { fs } : { fs, decompress: options.decompress };

  return {
    platform,
    reads,
    bytesRead: () => reads.reduce((total, entry) => total + entry.bytes, 0),
    resetReads: () => {
      reads.length = 0;
    },
    set,
    append(rawPath: string, chunk: string | Uint8Array, mtimeMs?: number): void {
      const path = normalize(rawPath);
      const prev = files.get(path);
      const extra = toBytes(chunk);
      if (prev === undefined) {
        set(path, extra, mtimeMs === undefined ? undefined : { mtimeMs });
        return;
      }
      const next = new Uint8Array(prev.bytes.byteLength + extra.byteLength);
      next.set(prev.bytes, 0);
      next.set(extra, prev.bytes.byteLength);
      set(path, next, mtimeMs === undefined ? undefined : { mtimeMs });
    },
    remove(rawPath: string): void {
      files.delete(normalize(rawPath));
    },
    bytes(rawPath: string): Uint8Array {
      const file = files.get(normalize(rawPath));
      if (file === undefined) {
        throw enoent(normalize(rawPath));
      }
      return file.bytes;
    }
  };
}
