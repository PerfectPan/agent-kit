import { describe, expect, it } from "vite-plus/test";

import type { SessionPlatform } from "../../spi.js";
import { EDGE_BYTES, edgeRecords, headRecords, readEdges, readEdgesResult } from "./edges.js";

function bytesPlatform(file: Uint8Array, reads: { start: number; end: number }[] = []): SessionPlatform {
  return {
    fs: {
      async stat() {
        return { kind: "file", size: file.length, mtimeMs: 0 };
      },
      async list() {
        return [];
      },
      async *read(_path, range) {
        const start = range?.start ?? 0;
        const end = range?.end ?? file.length;
        reads.push({ start, end });
        yield file.slice(start, end);
      }
    }
  };
}

function paddedLine(n: number, bytes: number): string {
  const base = `{"n":${n},"pad":""}`;
  return `{"n":${n},"pad":"${"x".repeat(bytes - 1 - base.length)}"}`;
}

/** JSONL lines of `{"n":i,"pad":"…"}` up to `size` bytes; one line ends exactly at byte `boundary`. */
function jsonl(size: number, boundary: number): { file: Uint8Array; count: number } {
  const lines: string[] = [];
  let length = 0;
  for (; length + 1000 <= boundary; length += 1000) {
    lines.push(paddedLine(lines.length, 1000));
  }
  lines.push(paddedLine(lines.length, boundary - length));
  for (length = boundary; length + 1000 <= size; length += 1000) {
    lines.push(paddedLine(lines.length, 1000));
  }
  return { file: new TextEncoder().encode(`${lines.join("\n")}\n`), count: lines.length };
}

describe("readEdges", () => {
  it("reads 64 KB from each end when the file is between 64 KB and 128 KB", async () => {
    const { file } = jsonl(90 * 1024, EDGE_BYTES);
    const reads: { start: number; end: number }[] = [];
    const edges = await readEdges(bytesPlatform(file, reads), "session.jsonl");
    expect(edges?.whole).toBe(false);
    expect(reads).toEqual([
      { start: 0, end: EDGE_BYTES },
      { start: file.length - EDGE_BYTES, end: file.length }
    ]);
  });

  it("keeps every line of a 90 KB file whose line boundary is exactly at 64 KB", async () => {
    const { file, count } = jsonl(90 * 1024, EDGE_BYTES);
    expect(new TextDecoder().decode(file.subarray(0, EDGE_BYTES)).endsWith("\n")).toBe(true);
    const edges = await readEdges(bytesPlatform(file), "session.jsonl");
    expect(edgeRecords(edges!).map((record) => record.n)).toEqual(Array.from({ length: count }, (_, index) => index));
  });

  it("drops the partial first line of a tail that does not overlap the head", async () => {
    const { file, count } = jsonl(300 * 1024, 100 * 1024);
    const numbers = edgeRecords((await readEdges(bytesPlatform(file), "session.jsonl"))!).map((record) => record.n);
    expect(numbers[0]).toBe(0);
    expect(numbers.at(-1)).toBe(count - 1);
    expect(numbers).toEqual(numbers.toSorted((a, b) => Number(a) - Number(b)));
  });

  it("reads a file of at most 64 KB once", async () => {
    const reads: { start: number; end: number }[] = [];
    const edges = await readEdges(bytesPlatform(new TextEncoder().encode('{"n":0}\n'), reads), "session.jsonl");
    expect(edges?.whole).toBe(true);
    expect(reads).toEqual([{ start: 0, end: 8 }]);
    expect(edgeRecords(edges!)).toEqual([{ n: 0 }]);
  });

  it("leaves lines out that are not JSON or not JSON objects", async () => {
    const text = ['{"n":0}', "[0]", "5", '"s"', "null", "{cut", ""].join("\n");
    const edges = await readEdges(bytesPlatform(new TextEncoder().encode(text)), "session.jsonl");
    expect(edgeRecords(edges!)).toEqual([{ n: 0 }]);
  });
});

describe("headRecords", () => {
  it("returns all JSON object records for a whole file", async () => {
    const text = '{"n":0}\n{"n":1}';
    const edges = await readEdges(bytesPlatform(new TextEncoder().encode(text)), "session.jsonl");
    expect(edges?.whole).toBe(true);
    expect(headRecords(edges!)).toEqual([{ n: 0 }, { n: 1 }]);
  });

  it("returns only complete head records for a truncated file and ignores tail records", async () => {
    const { file } = jsonl(300 * 1024, 100 * 1024);
    const edges = await readEdges(bytesPlatform(file), "session.jsonl");
    expect(edges?.whole).toBe(false);
    const head = headRecords(edges!);
    const both = edgeRecords(edges!);
    expect(head.length).toBeGreaterThan(0);
    expect(head.length).toBeLessThan(both.length);
    expect(head[0]?.n).toBe(0);
    expect(head.at(-1)?.n).toBe(64);
    expect(both.at(-1)?.n).not.toBe(head.at(-1)?.n);
  });

  it("returns an empty list when the first line spans past the head buffer", async () => {
    const file = new TextEncoder().encode(`${paddedLine(0, EDGE_BYTES + 1000)}\n{"n":1}\n`);
    const edges = await readEdges(bytesPlatform(file), "session.jsonl");
    expect(edges?.whole).toBe(false);
    expect(headRecords(edges!)).toEqual([]);
  });
});

describe("readEdges cancellation", () => {
  it("does not start the tail read when the signal aborts at the end of the head", async () => {
    const controller = new AbortController();
    const { file } = jsonl(90 * 1024, EDGE_BYTES);
    const reads: { start: number; end: number }[] = [];
    const platform = bytesPlatform(file, reads);
    const read = platform.fs.read;
    const aborting: SessionPlatform = {
      fs: {
        ...platform.fs,
        async *read(path, range) {
          yield* read(path, range);
          controller.abort(new Error("stop"));
        }
      }
    };
    await expect(readEdges(aborting, "session.jsonl", { signal: controller.signal })).rejects.toThrow("stop");
    expect(reads).toEqual([{ start: 0, end: EDGE_BYTES }]);
  });
});

describe("readEdgesResult", () => {
  const file = new TextEncoder().encode('{"n":0}\n');
  const denied = Object.assign(new Error("EACCES: permission denied, stat 'session.jsonl'"), { code: "EACCES" });

  it("is ok with the edges of a file, and ok with undefined when nothing is at the path", async () => {
    expect(await readEdgesResult(bytesPlatform(file), "session.jsonl", undefined)).toEqual({
      ok: true,
      value: expect.objectContaining({ size: file.length })
    });
    const absent: SessionPlatform = { fs: { ...bytesPlatform(file).fs, stat: () => Promise.resolve(undefined) } };
    expect(await readEdgesResult(absent, "session.jsonl", undefined)).toEqual({ ok: true, value: undefined });
  });

  it("is err with the ReadFailed of the path when it cannot be read, and rejects with signal.reason once aborted", async () => {
    const failing: SessionPlatform = { fs: { ...bytesPlatform(file).fs, stat: () => Promise.reject(denied) } };
    expect(await readEdgesResult(failing, "session.jsonl", undefined)).toEqual({
      ok: false,
      error: {
        _tag: "ReadFailed",
        path: "session.jsonl",
        message: "EACCES: permission denied, stat 'session.jsonl'",
        cause: denied
      }
    });
    const controller = new AbortController();
    const reason = new Error("stop");
    const aborting: SessionPlatform = {
      fs: {
        ...bytesPlatform(file).fs,
        stat: () => {
          controller.abort(reason);
          return Promise.reject(denied);
        }
      }
    };
    await expect(readEdgesResult(aborting, "session.jsonl", controller.signal)).rejects.toBe(reason);
  });

  it("is ok with undefined for a file gone since, and rejects for an error that is not one of the file system", async () => {
    const gone: SessionPlatform = {
      fs: {
        ...bytesPlatform(file).fs,
        read: () => {
          throw Object.assign(new Error("ENOENT: no such file, open 'session.jsonl'"), { code: "ENOENT" });
        }
      }
    };
    expect(await readEdgesResult(gone, "session.jsonl", undefined)).toEqual({ ok: true, value: undefined });
    const defect: SessionPlatform = {
      fs: {
        ...bytesPlatform(file).fs,
        read: () => {
          throw new TypeError("not a buffer");
        }
      }
    };
    await expect(readEdgesResult(defect, "session.jsonl", undefined)).rejects.toThrow("not a buffer");
  });
});
