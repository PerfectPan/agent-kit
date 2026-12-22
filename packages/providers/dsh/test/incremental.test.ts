import zlib from "node:zlib";

import { describe, expect, it, vi } from "vite-plus/test";

import { definedFields } from "@rivus/agent-kit-catalog/public";
import { createNodePlatform } from "@rivus/agent-kit-platform-node/public";
import {
  applyTranscriptUpdate,
  loadTranscriptIncremental,
  type SessionPlatform,
  type Transcript,
  type TranscriptCursor,
  type TranscriptUpdate
} from "@rivus/agent-kit-sessions/public";
import { dsh } from "../src/identity.js";
import { dshSessionAdapter } from "../src/sessions.js";

interface VirtualFile {
  bytes: Uint8Array;
  mtimeMs: number;
  dev: bigint;
  ino: bigint;
  birthtimeNs: bigint;
}

interface ReadCall {
  path: string;
  start: number;
  end: number | undefined;
}

function createVirtualFs() {
  const files = new Map<string, VirtualFile>();
  let nextIno = 1n;
  let clock = 1_700_000_000_000;
  const reads: ReadCall[] = [];

  function writeInPlace(path: string, bytes: Uint8Array, mtimeMs?: number): void {
    const existing = files.get(path);
    const nextTime = mtimeMs ?? ++clock;
    if (existing !== undefined) {
      existing.bytes = new Uint8Array(bytes);
      existing.mtimeMs = nextTime;
      return;
    }
    const ino = nextIno++;
    files.set(path, {
      bytes: new Uint8Array(bytes),
      mtimeMs: nextTime,
      dev: 1n,
      ino,
      birthtimeNs: BigInt(nextTime) * 1_000_000n
    });
  }

  function replaceFile(path: string, bytes: Uint8Array): void {
    const nextTime = ++clock;
    const ino = nextIno++;
    files.set(path, {
      bytes: new Uint8Array(bytes),
      mtimeMs: nextTime,
      dev: 1n,
      ino,
      birthtimeNs: BigInt(nextTime) * 1_000_000n
    });
  }

  function removeFile(path: string): void {
    files.delete(path);
  }

  function isDir(dir: string): boolean {
    const prefix = dir.endsWith("/") ? dir : `${dir}/`;
    for (const filePath of files.keys()) {
      if (filePath.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  }

  const fs: SessionPlatform["fs"] = {
    async stat(path) {
      const file = files.get(path);
      if (file !== undefined) {
        return {
          kind: "file",
          size: file.bytes.byteLength,
          mtimeMs: file.mtimeMs,
          identity: { dev: file.dev, ino: file.ino, birthtimeNs: file.birthtimeNs }
        };
      }
      if (isDir(path)) {
        return { kind: "dir", size: 0, mtimeMs: 0 };
      }
      return undefined;
    },
    async list(path) {
      const prefix = path.endsWith("/") ? path : `${path}/`;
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
      return [...seen.entries()].map(([name, kind]) => ({ name, kind }));
    },
    async *read(path, range) {
      const file = files.get(path);
      if (file === undefined) {
        throw new Error(`ENOENT: ${path}`);
      }
      const start = range?.start ?? 0;
      const end = range?.end;
      reads.push({ path, start, end });
      yield file.bytes.subarray(start, end);
    }
  };

  return {
    fs,
    reads,
    clearReads: () => {
      reads.length = 0;
    },
    writeInPlace,
    replaceFile,
    removeFile
  };
}

function makeLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function compressFrame(lines: readonly string[]): Buffer {
  return zlib.zstdCompressSync(lines.join(""));
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

const providers = { identity: { dsh }, sessions: { dsh: dshSessionAdapter } };

async function stepIncremental(
  platform: SessionPlatform,
  path: string,
  prev: Transcript | undefined,
  cursor: TranscriptCursor | undefined,
  options: { onProgress?: (bytes: number) => void } = {}
): Promise<{ update: TranscriptUpdate; transcript: Transcript; cursor: TranscriptCursor }> {
  const res = await loadTranscriptIncremental(
    platform,
    { agent: "dsh", path },
    definedFields({
      providers,
      from: cursor,
      onProgress: options.onProgress
    })
  );
  expect(res.ok).toBe(true);
  if (!res.ok) {
    throw new Error(`loadTranscriptIncremental failed: ${JSON.stringify(res.error)}`);
  }
  const transcript = applyTranscriptUpdate(prev, res.value);
  return { update: res.value, transcript, cursor: res.value.cursor };
}

async function assertMatchesFullLoad(platform: SessionPlatform, path: string, actual: Transcript): Promise<void> {
  const full = await dshSessionAdapter.load(platform, { agent: "dsh", path });
  expect(full.ok).toBe(true);
  if (!full.ok) {
    throw new Error(`load failed: ${JSON.stringify(full.error)}`);
  }
  expect(actual).toEqual(full.value);
}

describe("dsh incremental transcript reading", () => {
  it.skipIf(typeof zlib.zstdCompressSync !== "function")(
    "appends multi-frame zstd logs without re-reading or re-decompressing prior frames and preserves stateful context",
    async () => {
      const vfs = createVirtualFs();
      const nodeDecompress = createNodePlatform().decompress!;
      const decompress = vi.fn<NonNullable<SessionPlatform["decompress"]>>((codec, bytes) =>
        nodeDecompress(codec, bytes)
      );
      const platform: SessionPlatform = { fs: vfs.fs, decompress };
      const path = "/fake-home/sessions/--work--/s-zstd/session.v4.jsonl.zstd";

      const frame1 = compressFrame([
        makeLine({ type: "session", version: 4, id: "s-zstd", createdAt: 1000, cwd: "/work" }),
        makeLine({ type: "session/title", seq: 1, time: 1001, data: { title: "First title" } }),
        makeLine({
          type: "system/message",
          seq: 2,
          time: 1002,
          data: { message: { role: "system", content: [{ type: "text", text: "Be concise." }] } }
        }),
        makeLine({
          type: "request/header",
          seq: 3,
          time: 1003,
          data: {
            header: {
              config: { provider: "deepseek", model: "deepseek-reasoner" },
              tools: [{ name: "read_file" }]
            }
          }
        }),
        makeLine({ type: "step/start", seq: 4, time: 1010, data: { turn: 1, step: 1 } }),
        makeLine({
          type: "assistant/message",
          seq: 5,
          time: 1050,
          data: {
            turn: 1,
            step: 0,
            message: {
              role: "assistant",
              id: "msg-0",
              content: [{ type: "tool-call", id: "call-1", name: "read_file", arguments: '{"path":"a.ts"}' }]
            },
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            stream: [{ time: 1020 }, { time: 1050 }]
          }
        })
      ]);

      const frame2 = compressFrame([
        makeLine({
          type: "assistant/message",
          seq: 6,
          time: 1200,
          data: {
            turn: 1,
            step: 1,
            message: {
              role: "assistant",
              id: "msg-1",
              content: [{ type: "text", text: "Reading done." }]
            },
            usage: { inputTokens: 20, outputTokens: 8, totalTokens: 28 },
            stream: [{ time: 1100 }, { time: 1200 }]
          }
        }),
        makeLine({
          type: "tool/result",
          seq: 7,
          time: 1210,
          data: {
            message: { role: "tool", toolCallId: "call-1", content: [{ type: "text", text: "file body" }] }
          }
        }),
        makeLine({ type: "session/title", seq: 8, time: 1220, data: { title: "Updated title" } }),
        makeLine({ type: "future/custom-event", seq: 9, time: 1230, data: { extra: true } })
      ]);

      vfs.writeInPlace(path, frame1);
      const step1 = await stepIncremental(platform, path, undefined, undefined);
      expect(step1.update.kind).toBe("reset");
      await assertMatchesFullLoad(platform, path, step1.transcript);

      // No growth -> zero tail reads and zero decompression calls.
      vfs.clearReads();
      decompress.mockClear();
      const idle = await stepIncremental(platform, path, step1.transcript, step1.cursor);
      expect(idle.update.kind).toBe("append");
      if (idle.update.kind === "append") {
        expect(idle.update.events).toEqual([]);
      }
      expect(decompress).not.toHaveBeenCalled();
      expect(vfs.reads.every((call) => call.end !== undefined && call.end - call.start <= 256)).toBe(true);
      expect(vfs.reads.reduce((sum, call) => sum + ((call.end ?? 0) - call.start), 0)).toBeLessThanOrEqual(320);

      // Append frame 2 -> only frame 2 bytes read and decompressed!
      vfs.writeInPlace(path, concatBytes([frame1, frame2]));
      vfs.clearReads();
      decompress.mockClear();
      const progressValues: number[] = [];
      const step2 = await stepIncremental(platform, path, idle.transcript, idle.cursor, {
        onProgress: (bytes) => progressValues.push(bytes)
      });
      expect(step2.update.kind).toBe("append");
      expect(decompress).toHaveBeenCalledTimes(1);
      expect(decompress).toHaveBeenCalledWith("zstd", new Uint8Array(frame2));
      expect(
        vfs.reads.some((call) => call.start === frame1.byteLength && call.end === frame1.byteLength + frame2.byteLength)
      ).toBe(true);
      expect(progressValues).toEqual([frame2.byteLength]);

      // Stateful cross-frame fields: model from request/header, durationMs from step/start in frame 1,
      // non-orphan tool_result pairing with tool_call in frame 1, updated title, and unknown event type.
      const appendedReq = step2.transcript.events.find(
        (ev) => ev.kind === "request" && ev.payload.responseId === "msg-1"
      );
      expect(appendedReq?.kind).toBe("request");
      if (appendedReq?.kind === "request") {
        expect(appendedReq.payload.model).toBe("deepseek-reasoner");
        expect(appendedReq.payload.durationMs).toBe(1200 - 1010);
      }
      const toolResult = step2.transcript.events.find((ev) => ev.kind === "tool_result");
      expect(toolResult?.kind).toBe("tool_result");
      if (toolResult?.kind === "tool_result") {
        expect(toolResult.payload.orphan).toBeUndefined();
      }
      expect(step2.transcript.session.title).toBe("Updated title");
      expect(step2.transcript.session.systemPrompt).toBe("Be concise.");
      expect(step2.transcript.session.tools).toEqual([{ name: "read_file" }]);
      expect(step2.transcript.events.some((ev) => ev.kind === "unknown")).toBe(true);
      await assertMatchesFullLoad(platform, path, step2.transcript);

      // Mutating returned objects must not corrupt subsequent appends.
      const untouchedStep2 = structuredClone(step2.transcript);
      step2.transcript.capabilities.push("hooks");
      step2.transcript.agents[0]!.title = "mutated";
      step2.transcript.skipped.push({
        reason: "fake",
        source: { file: path, offset: 0, length: 0, line: 0 }
      });

      const frame3 = compressFrame([
        makeLine({
          type: "user/message",
          seq: 10,
          time: 1300,
          data: { role: "user", content: [{ type: "text", text: "follow up" }], source: { kind: "user" } }
        })
      ]);
      vfs.writeInPlace(path, concatBytes([frame1, frame2, frame3]));
      const step3 = await stepIncremental(platform, path, untouchedStep2, step2.cursor);
      expect(step3.update.kind).toBe("append");
      expect(step3.transcript.capabilities).not.toContain("hooks");
      expect(step3.transcript.agents[0]!.title).toBeUndefined();
      expect(step3.transcript.skipped.some((s) => s.reason === "fake")).toBe(false);
      await assertMatchesFullLoad(platform, path, step3.transcript);
    }
  );

  it.skipIf(typeof zlib.zstdCompressSync !== "function")(
    "handles 1-3 byte torn zstd magic prefix and partial frame body without resetting",
    async () => {
      const vfs = createVirtualFs();
      const platform: SessionPlatform = { fs: vfs.fs, decompress: createNodePlatform().decompress! };
      const path = "/fake-home/sessions/--work--/s-torn-zstd/session.v4.jsonl.zstd";

      const frame1 = compressFrame([
        makeLine({ type: "session", version: 4, id: "s-torn-zstd", createdAt: 100 }),
        makeLine({
          type: "user/message",
          seq: 1,
          time: 101,
          data: { role: "user", content: [{ type: "text", text: "one" }], source: { kind: "user" } }
        })
      ]);
      const frame2 = compressFrame([
        makeLine({
          type: "user/message",
          seq: 2,
          time: 102,
          data: { role: "user", content: [{ type: "text", text: "two" }], source: { kind: "user" } }
        })
      ]);

      vfs.writeInPlace(path, frame1);
      const s1 = await stepIncremental(platform, path, undefined, undefined);
      expect(s1.update.kind).toBe("reset");
      await assertMatchesFullLoad(platform, path, s1.transcript);

      // 2-byte magic prefix.
      vfs.writeInPlace(path, concatBytes([frame1, frame2.subarray(0, 2)]));
      const s2 = await stepIncremental(platform, path, s1.transcript, s1.cursor);
      expect(s2.update.kind).toBe("append");
      if (s2.update.kind === "append") {
        expect(s2.update.events).toEqual([]);
      }
      await assertMatchesFullLoad(platform, path, s2.transcript);

      // Partial frame body.
      vfs.writeInPlace(path, concatBytes([frame1, frame2.subarray(0, Math.floor(frame2.byteLength / 2))]));
      const s3 = await stepIncremental(platform, path, s2.transcript, s2.cursor);
      expect(s3.update.kind).toBe("append");
      if (s3.update.kind === "append") {
        expect(s3.update.events).toEqual([]);
      }
      await assertMatchesFullLoad(platform, path, s3.transcript);

      // Complete frame.
      vfs.writeInPlace(path, concatBytes([frame1, frame2]));
      const s4 = await stepIncremental(platform, path, s3.transcript, s3.cursor);
      expect(s4.update.kind).toBe("append");
      if (s4.update.kind === "append") {
        expect(s4.update.events).toHaveLength(1);
        expect(s4.update.events[0]!.source.line).toBe(3);
      }
      await assertMatchesFullLoad(platform, path, s4.transcript);
    }
  );

  it("handles plain .jsonl appends, torn bad JSON recovery, and unterminated valid JSON lines", async () => {
    const vfs = createVirtualFs();
    const platform: SessionPlatform = { fs: vfs.fs };
    const path = "/fake-home/sessions/--work--/s-plain/session.v4.jsonl";
    const enc = new TextEncoder();

    const header = makeLine({ type: "session", version: 4, id: "s-plain", createdAt: 100 });
    const msg1 = makeLine({
      type: "user/message",
      seq: 1,
      time: 101,
      data: { role: "user", content: [{ type: "text", text: "你好" }], source: { kind: "user" } }
    });
    const tornBad = '{"type":"user/message","seq":2,"time":102,"data":{"role":"user","content":[';
    const completedMsg2 = makeLine({
      type: "user/message",
      seq: 2,
      time: 102,
      data: { role: "user", content: [{ type: "text", text: "world" }], source: { kind: "user" } }
    });
    const msg3NoNewline = JSON.stringify({
      type: "user/message",
      seq: 3,
      time: 103,
      data: { role: "user", content: [{ type: "text", text: "no-nl" }], source: { kind: "user" } }
    });
    const msg4 = makeLine({
      type: "user/message",
      seq: 4,
      time: 104,
      data: { role: "user", content: [{ type: "text", text: "after-nl" }], source: { kind: "user" } }
    });

    // Start with header + msg1 (with UTF-8 multibyte text) + torn bad JSON.
    vfs.writeInPlace(path, enc.encode(header + msg1 + tornBad));
    const s1 = await stepIncremental(platform, path, undefined, undefined);
    expect(s1.update.kind).toBe("reset");
    expect(s1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);
    await assertMatchesFullLoad(platform, path, s1.transcript);

    // Complete torn line -> append without reset, temporary invalid-json skip disappears.
    vfs.writeInPlace(path, enc.encode(header + msg1 + completedMsg2));
    const s2 = await stepIncremental(platform, path, s1.transcript, s1.cursor);
    expect(s2.update.kind).toBe("append");
    expect(s2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);
    await assertMatchesFullLoad(platform, path, s2.transcript);

    // Append valid JSON line without trailing newline.
    vfs.writeInPlace(path, enc.encode(header + msg1 + completedMsg2 + msg3NoNewline));
    const s3 = await stepIncremental(platform, path, s2.transcript, s2.cursor);
    expect(s3.update.kind).toBe("append");
    if (s3.update.kind === "append") {
      expect(s3.update.events).toHaveLength(1);
      expect(s3.update.events[0]!.source.line).toBe(4);
    }
    await assertMatchesFullLoad(platform, path, s3.transcript);

    // Append newline + next line -> append with exact line 5.
    vfs.writeInPlace(path, enc.encode(header + msg1 + completedMsg2 + msg3NoNewline + "\n" + msg4));
    const s4 = await stepIncremental(platform, path, s3.transcript, s3.cursor);
    expect(s4.update.kind).toBe("append");
    if (s4.update.kind === "append") {
      expect(s4.update.events).toHaveLength(1);
      expect(s4.update.events[0]!.source.line).toBe(5);
    }
    await assertMatchesFullLoad(platform, path, s4.transcript);

    // Valid line missing newline followed by non-newline bytes -> reset cleanly.
    const msg5NoNewline = JSON.stringify({
      type: "user/message",
      seq: 5,
      time: 105,
      data: { role: "user", content: [{ type: "text", text: "raw" }], source: { kind: "user" } }
    });
    const baseText = header + msg1 + completedMsg2 + msg3NoNewline + "\n" + msg4;
    vfs.writeInPlace(path, enc.encode(baseText + msg5NoNewline));
    const s5 = await stepIncremental(platform, path, s4.transcript, s4.cursor);
    expect(s5.update.kind).toBe("append");
    await assertMatchesFullLoad(platform, path, s5.transcript);

    vfs.writeInPlace(path, enc.encode(baseText + msg5NoNewline + "\r\n"));
    const s6 = await stepIncremental(platform, path, s5.transcript, s5.cursor);
    expect(s6.update.kind).toBe("reset");
    await assertMatchesFullLoad(platform, path, s6.transcript);
  });

  it("resets on compaction shadowing earlier seqs and stays append for delta-local shadowing", async () => {
    const vfs = createVirtualFs();
    const platform: SessionPlatform = { fs: vfs.fs };
    const path = "/fake-home/sessions/--work--/s-compact/session.v4.jsonl";
    const enc = new TextEncoder();

    const p1 =
      makeLine({ type: "session", version: 4, id: "s-compact", createdAt: 10 }) +
      makeLine({
        type: "user/message",
        seq: 1,
        time: 11,
        data: { role: "user", content: [{ type: "text", text: "old prompt" }], source: { kind: "user" } }
      });

    vfs.writeInPlace(path, enc.encode(p1));
    const s1 = await stepIncremental(platform, path, undefined, undefined);
    expect(s1.update.kind).toBe("reset");
    await assertMatchesFullLoad(platform, path, s1.transcript);

    // Delta-local compaction shadowing seq 2 (emitted in the same delta).
    const p2 =
      makeLine({
        type: "user/message",
        seq: 2,
        time: 12,
        data: { role: "user", content: [{ type: "text", text: "ephemeral" }], source: { kind: "user" } }
      }) +
      makeLine({
        type: "compaction/prune",
        seq: 3,
        time: 13,
        data: { shadowedSeqs: [2], shadowedTokenCount: 50 }
      });
    vfs.writeInPlace(path, enc.encode(p1 + p2));
    const s2 = await stepIncremental(platform, path, s1.transcript, s1.cursor);
    expect(s2.update.kind).toBe("append");
    expect(s2.transcript.events.find((e) => e.source.line === 3)?.shadowedBy).toBe("session.v4.jsonl:4");
    await assertMatchesFullLoad(platform, path, s2.transcript);

    // Compaction summary referencing earlier seq 1 -> must reset.
    const p3 = makeLine({
      type: "compaction/summary",
      seq: 4,
      time: 14,
      data: {
        shadowedSeqs: [1],
        shadowedTokenCount: 100,
        summary: [{ type: "text", text: "summarized" }],
        provider: "deepseek",
        model: "deepseek-chat",
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 }
      }
    });
    vfs.writeInPlace(path, enc.encode(p1 + p2 + p3));
    const s3 = await stepIncremental(platform, path, s2.transcript, s2.cursor);
    expect(s3.update.kind).toBe("reset");
    expect(s3.transcript.events.find((e) => e.source.line === 2)?.shadowedBy).toBe("session.v4.jsonl:5");
    await assertMatchesFullLoad(platform, path, s3.transcript);
  });

  it("handles mid-session subagent catalogs, child changes, unavailable child appearing, and merge ordering", async () => {
    const vfs = createVirtualFs();
    const platform: SessionPlatform = { fs: vfs.fs };
    const parentPath = "/fake-home/sessions/--work--/parent/session.v4.jsonl";
    const childPath = "/fake-home/sessions/--work--/child-1/session.v4.jsonl";
    const enc = new TextEncoder();

    const p1 =
      makeLine({ type: "session", version: 4, id: "parent", createdAt: 100 }) +
      makeLine({
        type: "user/message",
        seq: 1,
        time: 110,
        data: { role: "user", content: [{ type: "text", text: "spawn" }], source: { kind: "user" } }
      });

    vfs.writeInPlace(parentPath, enc.encode(p1));
    const s1 = await stepIncremental(platform, parentPath, undefined, undefined);
    expect(s1.update.kind).toBe("reset");
    await assertMatchesFullLoad(platform, parentPath, s1.transcript);

    // Mid-session subagent/catalog referencing missing child -> resets with unavailable lane.
    const p2 = makeLine({
      type: "subagent/catalog",
      seq: 2,
      time: 120,
      data: { childId: "child-1", childCreatedAt: 120, mode: "local", label: "Helper" }
    });
    vfs.writeInPlace(parentPath, enc.encode(p1 + p2));
    const s2 = await stepIncremental(platform, parentPath, s1.transcript, s1.cursor);
    expect(s2.update.kind).toBe("reset");
    expect(s2.transcript.agents.find((a) => a.id === "child-1")?.unavailable).toBe(true);
    await assertMatchesFullLoad(platform, parentPath, s2.transcript);

    // Previously unavailable child now appears -> resets with loaded child lane.
    const c1 =
      makeLine({ type: "session", version: 4, id: "child-1", createdAt: 120 }) +
      makeLine({
        type: "user/message",
        seq: 1,
        time: 150,
        data: { role: "user", content: [{ type: "text", text: "child task" }], source: { kind: "user" } }
      });
    vfs.writeInPlace(childPath, enc.encode(c1));
    const s3 = await stepIncremental(platform, parentPath, s2.transcript, s2.cursor);
    expect(s3.update.kind).toBe("reset");
    expect(s3.transcript.agents.find((a) => a.id === "child-1")?.unavailable).toBeUndefined();
    await assertMatchesFullLoad(platform, parentPath, s3.transcript);

    // Main-file append strictly after child's last event (160 > 150) -> appends without re-reading prior main bytes!
    const p3 = makeLine({
      type: "user/message",
      seq: 3,
      time: 160,
      data: { role: "user", content: [{ type: "text", text: "after child" }], source: { kind: "user" } }
    });
    const parentBytes2 = enc.encode(p1 + p2);
    vfs.writeInPlace(parentPath, enc.encode(p1 + p2 + p3));
    vfs.clearReads();
    const s4 = await stepIncremental(platform, parentPath, s3.transcript, s3.cursor);
    expect(s4.update.kind).toBe("append");
    expect(vfs.reads.some((call) => call.start === parentBytes2.byteLength)).toBe(true);
    expect(vfs.reads.some((call) => call.path === childPath)).toBe(false);
    await assertMatchesFullLoad(platform, parentPath, s4.transcript);

    // Child file modified -> resets cleanly.
    const c2 = makeLine({
      type: "user/message",
      seq: 2,
      time: 200,
      data: { role: "user", content: [{ type: "text", text: "child reply" }], source: { kind: "user" } }
    });
    vfs.writeInPlace(childPath, enc.encode(c1 + c2));
    const s5 = await stepIncremental(platform, parentPath, s4.transcript, s4.cursor);
    expect(s5.update.kind).toBe("reset");
    await assertMatchesFullLoad(platform, parentPath, s5.transcript);

    // Tie timestamp with last merged event from child (200 === 200) -> resets because main sorts before child on ties!
    const p4 = makeLine({
      type: "user/message",
      seq: 4,
      time: 200,
      data: { role: "user", content: [{ type: "text", text: "tie ts" }], source: { kind: "user" } }
    });
    vfs.writeInPlace(parentPath, enc.encode(p1 + p2 + p3 + p4));
    const s6 = await stepIncremental(platform, parentPath, s5.transcript, s5.cursor);
    expect(s6.update.kind).toBe("reset");
    await assertMatchesFullLoad(platform, parentPath, s6.transcript);

    // Non-monotonic timestamp before last merged event (190 < 200) -> resets cleanly.
    const p5 = makeLine({
      type: "user/message",
      seq: 5,
      time: 190,
      data: { role: "user", content: [{ type: "text", text: "earlier ts" }], source: { kind: "user" } }
    });
    vfs.writeInPlace(parentPath, enc.encode(p1 + p2 + p3 + p4 + p5));
    const s7 = await stepIncremental(platform, parentPath, s6.transcript, s6.cursor);
    expect(s7.update.kind).toBe("reset");
    await assertMatchesFullLoad(platform, parentPath, s7.transcript);
  });

  it.skipIf(typeof zlib.zstdCompressSync !== "function")(
    "resets on truncation, inode replacement, in-place rewrite, invalid zstd frame, and timeless->timed transition",
    async () => {
      const vfs = createVirtualFs();
      const platform: SessionPlatform = { fs: vfs.fs, decompress: createNodePlatform().decompress! };
      const zstdPath = "/fake-home/sessions/--work--/s-inv/session.v4.jsonl.zstd";

      const f1 = compressFrame([
        makeLine({ type: "session", version: 4, id: "s-inv", createdAt: 100 }),
        makeLine({
          type: "user/message",
          seq: 1,
          time: 101,
          data: { role: "user", content: [{ type: "text", text: "alpha" }], source: { kind: "user" } }
        })
      ]);
      const f2 = compressFrame([
        makeLine({
          type: "user/message",
          seq: 2,
          time: 102,
          data: { role: "user", content: [{ type: "text", text: "beta" }], source: { kind: "user" } }
        })
      ]);

      // Truncation / shrink.
      vfs.writeInPlace(zstdPath, concatBytes([f1, f2]));
      const a1 = await stepIncremental(platform, zstdPath, undefined, undefined);
      expect(a1.update.kind).toBe("reset");
      vfs.writeInPlace(zstdPath, f1);
      const a2 = await stepIncremental(platform, zstdPath, a1.transcript, a1.cursor);
      expect(a2.update.kind).toBe("reset");
      await assertMatchesFullLoad(platform, zstdPath, a2.transcript);

      // Inode replacement.
      vfs.replaceFile(zstdPath, concatBytes([f1, f2]));
      const a3 = await stepIncremental(platform, zstdPath, a2.transcript, a2.cursor);
      expect(a3.update.kind).toBe("reset");
      await assertMatchesFullLoad(platform, zstdPath, a3.transcript);

      // In-place rewrite (different content in prefix, same inode).
      const altF1 = compressFrame([
        makeLine({ type: "session", version: 4, id: "s-inv", createdAt: 100 }),
        makeLine({
          type: "user/message",
          seq: 1,
          time: 101,
          data: { role: "user", content: [{ type: "text", text: "ALPHX" }], source: { kind: "user" } }
        })
      ]);
      vfs.writeInPlace(zstdPath, concatBytes([altF1, f2]));
      const a4 = await stepIncremental(platform, zstdPath, a3.transcript, a3.cursor);
      expect(a4.update.kind).toBe("reset");
      await assertMatchesFullLoad(platform, zstdPath, a4.transcript);

      // Appended invalid zstd frame (non-magic bytes) -> resets to match loadDsh.
      vfs.writeInPlace(zstdPath, concatBytes([altF1, f2, Buffer.from([0x00, 0x00, 0x00, 0x00])]));
      const a5 = await stepIncremental(platform, zstdPath, a4.transcript, a4.cursor);
      expect(a5.update.kind).toBe("reset");
      await assertMatchesFullLoad(platform, zstdPath, a5.transcript);

      // Missing file returns SessionNotFound.
      vfs.removeFile(zstdPath);
      const missing = await loadTranscriptIncremental(
        platform,
        { agent: "dsh", path: zstdPath },
        { providers, from: a5.cursor }
      );
      expect(missing).toEqual({ ok: false, error: { _tag: "SessionNotFound", path: zstdPath } });

      // Timeless prefix followed by a timed record -> resets cleanly.
      const plainPath = "/fake-home/sessions/--work--/s-timeless/session.v4.jsonl";
      const enc = new TextEncoder();
      const t1 =
        makeLine({ type: "session", version: 4, id: "s-timeless", createdAt: 50 }) +
        makeLine({
          type: "user/message",
          seq: 1,
          data: { role: "user", content: [{ type: "text", text: "no time" }], source: { kind: "user" } }
        });
      vfs.writeInPlace(plainPath, enc.encode(t1));
      const tl1 = await stepIncremental(platform, plainPath, undefined, undefined);
      expect(tl1.update.kind).toBe("reset");
      await assertMatchesFullLoad(platform, plainPath, tl1.transcript);

      const t2 = makeLine({
        type: "user/message",
        seq: 2,
        time: 500,
        data: { role: "user", content: [{ type: "text", text: "timed" }], source: { kind: "user" } }
      });
      vfs.writeInPlace(plainPath, enc.encode(t1 + t2));
      const tl2 = await stepIncremental(platform, plainPath, tl1.transcript, tl1.cursor);
      expect(tl2.update.kind).toBe("reset");
      await assertMatchesFullLoad(platform, plainPath, tl2.transcript);
    }
  );

  it("handles mid-file UTF-8 BOM, non-monotonic child timestamps, truncation to committed offset, and same-size torn-tail overwrite", async () => {
    const vfs = createVirtualFs();
    const platform: SessionPlatform = { fs: vfs.fs };
    const enc = new TextEncoder();

    // 1. Mid-file UTF-8 BOM on line 2 must stay intact (invalid-json skip + exact offsets), matching loadDsh.
    const bomPath = "/fake-home/sessions/--work--/s-bom/session.v4.jsonl";
    const h = makeLine({ type: "session", version: 4, id: "s-bom", createdAt: 100 });
    const m1 = makeLine({
      type: "user/message",
      seq: 1,
      time: 101,
      data: { role: "user", content: [{ type: "text", text: "ok" }], source: { kind: "user" } }
    });
    const bomLine = `\uFEFF${makeLine({
      type: "user/message",
      seq: 2,
      time: 102,
      data: { role: "user", content: [{ type: "text", text: "bom-line" }], source: { kind: "user" } }
    })}`;
    const m3 = makeLine({
      type: "user/message",
      seq: 3,
      time: 103,
      data: { role: "user", content: [{ type: "text", text: "after-bom" }], source: { kind: "user" } }
    });
    vfs.writeInPlace(bomPath, enc.encode(h + m1));
    const b1 = await stepIncremental(platform, bomPath, undefined, undefined);
    await assertMatchesFullLoad(platform, bomPath, b1.transcript);
    vfs.writeInPlace(bomPath, enc.encode(h + m1 + bomLine + m3));
    const b2 = await stepIncremental(platform, bomPath, b1.transcript, b1.cursor);
    expect(b2.update.kind).toBe("append");
    await assertMatchesFullLoad(platform, bomPath, b2.transcript);

    // 2. Non-monotonic child timestamps [300, 150]: main append at 200 must reset instead of appending after 150.
    const parentPath = "/fake-home/sessions/--work--/s-nonmono/session.v4.jsonl";
    const childPath = "/fake-home/sessions/--work--/c-nonmono/session.v4.jsonl";
    const childContent =
      makeLine({ type: "session", version: 4, id: "c-nonmono", createdAt: 100, origin: "subagent" }) +
      makeLine({
        type: "user/message",
        seq: 1,
        time: 300,
        data: { role: "user", content: [{ type: "text", text: "c1" }], source: { kind: "user" } }
      }) +
      makeLine({
        type: "user/message",
        seq: 2,
        time: 150,
        data: { role: "user", content: [{ type: "text", text: "c2" }], source: { kind: "user" } }
      });
    const p1 =
      makeLine({ type: "session", version: 4, id: "s-nonmono", createdAt: 90 }) +
      makeLine({
        type: "user/message",
        seq: 1,
        time: 100,
        data: { role: "user", content: [{ type: "text", text: "m1" }], source: { kind: "user" } }
      }) +
      makeLine({ type: "subagent/catalog", seq: 2, time: 105, data: { childId: "c-nonmono", label: "Worker" } });
    vfs.writeInPlace(childPath, enc.encode(childContent));
    vfs.writeInPlace(parentPath, enc.encode(p1));
    const nm1 = await stepIncremental(platform, parentPath, undefined, undefined);
    await assertMatchesFullLoad(platform, parentPath, nm1.transcript);

    const p2 =
      p1 +
      makeLine({
        type: "user/message",
        seq: 3,
        time: 200,
        data: { role: "user", content: [{ type: "text", text: "m2" }], source: { kind: "user" } }
      });
    vfs.writeInPlace(parentPath, enc.encode(p2));
    const nm2 = await stepIncremental(platform, parentPath, nm1.transcript, nm1.cursor);
    expect(nm2.update.kind).toBe("reset");
    await assertMatchesFullLoad(platform, parentPath, nm2.transcript);

    // 3. Truncation back to committed offset removes trailingSkip cleanly.
    const truncPath = "/fake-home/sessions/--work--/s-trunc-tail/session.v4.jsonl";
    const tornTail = '{"type":"user/message","seq":2,"time":102';
    vfs.writeInPlace(truncPath, enc.encode(h + m1 + tornTail));
    const tr1 = await stepIncremental(platform, truncPath, undefined, undefined);
    expect(tr1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);
    await assertMatchesFullLoad(platform, truncPath, tr1.transcript);

    vfs.writeInPlace(truncPath, enc.encode(h + m1));
    const tr2 = await stepIncremental(platform, truncPath, tr1.transcript, tr1.cursor);
    expect(tr2.update.kind).toBe("reset");
    expect(tr2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);
    await assertMatchesFullLoad(platform, truncPath, tr2.transcript);

    // 4. Same-size in-place overwrite of uncommitted torn tail is detected without skipping.
    const validLine = makeLine({
      type: "user/message",
      seq: 2,
      time: 102,
      data: { role: "user", content: [{ type: "text", text: "ok" }], source: { kind: "user" } }
    });
    const sameSizeBad = "{".repeat(enc.encode(validLine).byteLength);
    vfs.writeInPlace(truncPath, enc.encode(h + m1 + sameSizeBad));
    const ov1 = await stepIncremental(platform, truncPath, undefined, undefined);
    expect(ov1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);
    await assertMatchesFullLoad(platform, truncPath, ov1.transcript);

    vfs.writeInPlace(truncPath, enc.encode(h + m1 + validLine));
    const ov2 = await stepIncremental(platform, truncPath, ov1.transcript, ov1.cursor);
    expect(ov2.update.kind).toBe("append");
    expect(ov2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);
    await assertMatchesFullLoad(platform, truncPath, ov2.transcript);
  });
});
