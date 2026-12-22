import { describe, expect, it } from "vite-plus/test";
import type { ByteRange, FileIdentity } from "@rivus/agent-kit-platform/public";

import type { SessionPlatform } from "../../spi.js";
import {
  CHECKPOINT_PREFIX_BYTES,
  CHECKPOINT_TAIL_BYTES,
  advanceFileCheckpoint,
  checkpointFromBytes,
  readJsonlDelta,
  sameFileIdentity,
  verifyFileCheckpoint
} from "./checkpoint.js";

const encoder = new TextEncoder();

function memoryFs(initial: Record<string, string>): {
  readonly platform: SessionPlatform;
  set(path: string, text: string, identity?: FileIdentity): void;
  remove(path: string): void;
} {
  let nextIno = 1n;
  const files = new Map<string, { bytes: Uint8Array; identity?: FileIdentity }>();
  for (const [path, text] of Object.entries(initial)) {
    files.set(path, { bytes: encoder.encode(text), identity: { dev: 1n, ino: nextIno++, birthtimeNs: 1000n } });
  }
  const platform: SessionPlatform = {
    fs: {
      stat: async (path) => {
        const entry = files.get(path);
        if (entry === undefined) {
          return undefined;
        }
        return {
          kind: "file" as const,
          size: entry.bytes.byteLength,
          mtimeMs: 1000,
          ...(entry.identity ? { identity: entry.identity } : {})
        };
      },
      list: async () => [],
      async *read(path: string, range?: ByteRange) {
        const entry = files.get(path);
        if (entry === undefined) {
          throw new Error(`ENOENT: ${path}`);
        }
        const start = range?.start ?? 0;
        const end = range?.end ?? entry.bytes.byteLength;
        if (end > start) {
          yield entry.bytes.subarray(start, end);
        }
      }
    }
  };
  return {
    platform,
    set(path, text, identity) {
      files.set(path, { bytes: encoder.encode(text), identity });
    },
    remove(path) {
      files.delete(path);
    }
  };
}

describe("FileCheckpoint", () => {
  it("verifies unchanged and appended files while detecting truncation, identity replacement, and in-place rewrites", async () => {
    const initial = `${"a".repeat(400)}\n${"b".repeat(120)}\n`;
    const initialBytes = encoder.encode(initial);
    const store = memoryFs({ "/log.jsonl": initial });
    const stat = (await store.platform.fs.stat("/log.jsonl"))!;
    const cp = checkpointFromBytes("/log.jsonl", initialBytes, initialBytes.byteLength, stat.size, stat.identity);

    expect(cp.prefix.byteLength).toBe(CHECKPOINT_PREFIX_BYTES);
    expect(cp.tail.byteLength).toBe(CHECKPOINT_TAIL_BYTES);
    expect((await verifyFileCheckpoint(store.platform, cp)).status).toBe("ok");

    // Offset in the overlap band (CHECKPOINT_PREFIX_BYTES < offset < CHECKPOINT_PREFIX_BYTES + CHECKPOINT_TAIL_BYTES).
    const overlap = `${"m".repeat(280)}\n`;
    const overlapBytes = encoder.encode(overlap);
    store.set("/overlap.jsonl", overlap, { dev: 1n, ino: 42n, birthtimeNs: 1000n });
    const overlapStat = (await store.platform.fs.stat("/overlap.jsonl"))!;
    const overlapCp = checkpointFromBytes(
      "/overlap.jsonl",
      overlapBytes,
      overlapBytes.byteLength,
      overlapStat.size,
      overlapStat.identity
    );
    expect((await verifyFileCheckpoint(store.platform, overlapCp)).status).toBe("ok");

    // Replacing the file with a new inode/identity -> changed.
    store.set("/log.jsonl", `${initial}more\n`, { dev: 1n, ino: 99n, birthtimeNs: 2000n });
    expect((await verifyFileCheckpoint(store.platform, cp)).status).toBe("changed");

    // Removing the file -> missing.
    store.remove("/log.jsonl");
    expect((await verifyFileCheckpoint(store.platform, cp)).status).toBe("missing");
  });

  it("detects truncation, prefix rewrite, and tail rewrite even when file identity is unavailable", async () => {
    const line1 = `${JSON.stringify({ type: "first", pad: "x".repeat(300) })}\n`;
    const line2 = `${JSON.stringify({ type: "second", pad: "y".repeat(100) })}\n`;
    let content = `${line1}${line2}`;
    const store = memoryFs({});
    store.set("/log.jsonl", content, undefined);

    const initialBytes = encoder.encode(content);
    const cp = checkpointFromBytes(
      "/log.jsonl",
      initialBytes,
      initialBytes.byteLength,
      initialBytes.byteLength,
      undefined
    );
    expect((await verifyFileCheckpoint(store.platform, cp)).status).toBe("ok");

    // Append works and advances tail without re-reading.
    const extra = `${JSON.stringify({ type: "third" })}\n`;
    content = `${content}${extra}`;
    store.set("/log.jsonl", content, undefined);
    expect((await verifyFileCheckpoint(store.platform, cp)).status).toBe("ok");
    const extraBytes = encoder.encode(extra);
    const advanced = advanceFileCheckpoint(
      cp,
      extraBytes,
      cp.offset + extraBytes.byteLength,
      encoder.encode(content).byteLength,
      undefined
    );
    expect((await verifyFileCheckpoint(store.platform, advanced)).status).toBe("ok");

    // Same size, modified prefix -> changed.
    store.set("/log.jsonl", `Z${content.slice(1)}`, undefined);
    expect((await verifyFileCheckpoint(store.platform, advanced)).status).toBe("changed");

    // Restore prefix, modify tail -> changed.
    store.set("/log.jsonl", `${line1}${line2}${extra.slice(0, -2)}Z\n`, undefined);
    expect((await verifyFileCheckpoint(store.platform, advanced)).status).toBe("changed");

    // Truncate below offset -> changed.
    store.set("/log.jsonl", line1, undefined);
    expect((await verifyFileCheckpoint(store.platform, advanced)).status).toBe("changed");
  });

  it("compares file identities strictly", () => {
    expect(sameFileIdentity(undefined, undefined)).toBe(true);
    expect(sameFileIdentity({ dev: 1n, ino: 2n, birthtimeNs: 3n }, undefined)).toBe(false);
    expect(sameFileIdentity({ dev: 1n, ino: 2n, birthtimeNs: 3n }, { dev: 1n, ino: 2n, birthtimeNs: 3n })).toBe(true);
    expect(sameFileIdentity({ dev: 1n, ino: 2n, birthtimeNs: 3n }, { dev: 1n, ino: 9n, birthtimeNs: 3n })).toBe(false);
  });
});

describe("readJsonlDelta", () => {
  it("holds committed offset before an unterminated malformed trailing line and parses cleanly once completed", async () => {
    let text = '{"a":1}\n{"b":';
    const store = memoryFs({ "/s.jsonl": text });

    const first = await readJsonlDelta(
      store.platform,
      "/s.jsonl",
      { offset: 0, line: 1, awaitingNewline: false },
      encoder.encode(text).byteLength
    );
    expect(first.status).toBe("ok");
    if (first.status !== "ok") {
      return;
    }
    expect(first.records).toHaveLength(1);
    expect(first.records[0]?.value).toEqual({ a: 1 });
    expect(first.skipped).toEqual([]);
    expect(first.trailingSkip?.reason).toBe("invalid-json");
    expect(first.trailingSkip?.source.line).toBe(2);
    // Offset stays right after line 1's newline so line 2 can be re-read cleanly.
    expect(first.position).toEqual({ offset: 8, line: 2, awaitingNewline: false });

    // Complete line 2 and append line 3.
    text = '{"a":1}\n{"b":2}\n{"c":3}\n';
    store.set("/s.jsonl", text, undefined);
    const second = await readJsonlDelta(store.platform, "/s.jsonl", first.position, encoder.encode(text).byteLength);
    expect(second.status).toBe("ok");
    if (second.status !== "ok") {
      return;
    }
    expect(second.records.map((r) => ({ line: r.line, offset: r.offset, value: r.value }))).toEqual([
      { line: 2, offset: 8, value: { b: 2 } },
      { line: 3, offset: 16, value: { c: 3 } }
    ]);
    expect(second.trailingSkip).toBeUndefined();
    expect(second.position).toEqual({ offset: 24, line: 4, awaitingNewline: false });
  });

  it("handles an unterminated valid JSON line followed by newline or CRLF, and rejects same-line mutation", async () => {
    let text = '{"a":1}';
    const store = memoryFs({ "/s.jsonl": text });

    const first = await readJsonlDelta(
      store.platform,
      "/s.jsonl",
      { offset: 0, line: 1, awaitingNewline: false },
      encoder.encode(text).byteLength
    );
    expect(first.status).toBe("ok");
    if (first.status !== "ok") {
      return;
    }
    expect(first.records).toHaveLength(1);
    expect(first.position).toEqual({ offset: 7, line: 1, awaitingNewline: true });

    // Appending CRLF + line 2 advances line number accurately.
    text = '{"a":1}\r\n{"b":2}\r\n';
    store.set("/s.jsonl", text, undefined);
    const second = await readJsonlDelta(store.platform, "/s.jsonl", first.position, encoder.encode(text).byteLength);
    expect(second.status).toBe("ok");
    if (second.status !== "ok") {
      return;
    }
    expect(second.records.map((r) => ({ line: r.line, offset: r.offset, value: r.value }))).toEqual([
      { line: 2, offset: 9, value: { b: 2 } }
    ]);
    expect(second.position).toEqual({ offset: 18, line: 3, awaitingNewline: false });

    // Non-newline bytes appended to an unterminated valid JSON line trigger `changed`.
    text = '{"a":1}extra';
    store.set("/s.jsonl", text, undefined);
    const mutated = await readJsonlDelta(store.platform, "/s.jsonl", first.position, encoder.encode(text).byteLength);
    expect(mutated.status).toBe("changed");

    // Split CRLF direction A: lone CR appended to unterminated JSON line triggers `changed` (splitLines keeps CR).
    text = '{"a":1}\r';
    store.set("/s.jsonl", text, undefined);
    const loneCr = await readJsonlDelta(store.platform, "/s.jsonl", first.position, encoder.encode(text).byteLength);
    expect(loneCr.status).toBe("changed");

    // Split CRLF direction B: unterminated JSON line ending in bare CR followed by LF triggers `changed`.
    const withCr = await readJsonlDelta(
      store.platform,
      "/s.jsonl",
      { offset: 0, line: 1, awaitingNewline: false },
      encoder.encode(text).byteLength
    );
    expect(withCr.status).toBe("ok");
    if (withCr.status !== "ok") {
      return;
    }
    expect(withCr.position.trailingCarriageReturn).toBe(true);
    text = '{"a":1}\r\n';
    store.set("/s.jsonl", text, undefined);
    const completedCrlf = await readJsonlDelta(
      store.platform,
      "/s.jsonl",
      withCr.position,
      encoder.encode(text).byteLength
    );
    expect(completedCrlf.status).toBe("changed");

    // Concurrent truncation between stat and read returns `changed`.
    const truncated = await readJsonlDelta(
      store.platform,
      "/s.jsonl",
      { offset: 0, line: 1, awaitingNewline: false },
      encoder.encode(text).byteLength + 10
    );
    expect(truncated.status).toBe("changed");
  });
});
