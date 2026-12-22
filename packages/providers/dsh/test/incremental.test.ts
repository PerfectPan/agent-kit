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
import { createMutableSessionFs } from "../../../testing/test/mutable-session-fs.js";
import { dsh } from "../src/identity.js";
import { dshSessionAdapter } from "../src/sessions.js";

const providers = { identity: { dsh }, sessions: { dsh: dshSessionAdapter } };
const encoder = new TextEncoder();
const hasZstd = typeof zlib.zstdCompressSync === "function";

const row = (value: unknown): string => `${JSON.stringify(value)}\n`;
const header = (id: string, createdAt: number, extra: Record<string, unknown> = {}): string =>
  row({ type: "session", version: 4, id, createdAt, ...extra });
const userMsg = (seq: number, time: number | undefined, text: string): string =>
  row(
    definedFields({
      type: "user/message",
      seq,
      time,
      data: { role: "user", content: [{ type: "text", text }], source: { kind: "user" } }
    })
  );
const assistantMsg = (seq: number, time: number, id: string, stepNo: number, content: unknown[]): string =>
  row({
    type: "assistant/message",
    seq,
    time,
    data: {
      turn: 1,
      step: stepNo,
      message: { role: "assistant", id, content },
      usage: { inputTokens: 10 + stepNo * 10, outputTokens: 5 + stepNo * 3, totalTokens: 15 + stepNo * 13 },
      stream: [{ time: time - 30 }, { time }]
    }
  });
const frame = (lines: readonly string[]): Buffer => zlib.zstdCompressSync(lines.join(""));
const concat = (parts: readonly Uint8Array[]): Uint8Array => Buffer.concat(parts);

async function step(
  platform: SessionPlatform,
  path: string,
  prev: Transcript | undefined,
  cursor: TranscriptCursor | undefined,
  onProgress?: (bytes: number) => void
): Promise<{ update: TranscriptUpdate; transcript: Transcript; cursor: TranscriptCursor }> {
  const res = await loadTranscriptIncremental(
    platform,
    { agent: "dsh", path },
    definedFields({ providers, from: cursor, onProgress })
  );
  expect(res.ok).toBe(true);
  if (!res.ok) {
    throw new Error(`loadTranscriptIncremental failed: ${JSON.stringify(res.error)}`);
  }
  return { update: res.value, transcript: applyTranscriptUpdate(prev, res.value), cursor: res.value.cursor };
}

async function expectMatchesFull(platform: SessionPlatform, path: string, actual: Transcript): Promise<void> {
  const full = await dshSessionAdapter.load(platform, { agent: "dsh", path });
  expect(full.ok).toBe(true);
  if (!full.ok) {
    throw new Error(`load failed: ${JSON.stringify(full.error)}`);
  }
  expect(actual).toEqual(full.value);
}

describe("dsh incremental transcript reading", () => {
  it.skipIf(!hasZstd)(
    "appends multi-frame zstd logs with cross-frame state, idle zero-decompress, and mutation isolation",
    async () => {
      const nodeDecompress = createNodePlatform().decompress!;
      const decompress = vi.fn<NonNullable<SessionPlatform["decompress"]>>((codec, bytes) =>
        nodeDecompress(codec, bytes)
      );
      const vfs = createMutableSessionFs({}, { decompress });
      const path = "/fake-home/sessions/--work--/s-zstd/session.v4.jsonl.zstd";

      const f1 = frame([
        header("s-zstd", 1000, { cwd: "/work" }),
        row({ type: "session/title", seq: 1, time: 1001, data: { title: "First title" } }),
        row({
          type: "system/message",
          seq: 2,
          time: 1002,
          data: { message: { role: "system", content: [{ type: "text", text: "Be concise." }] } }
        }),
        row({
          type: "request/header",
          seq: 3,
          time: 1003,
          data: {
            header: { config: { provider: "deepseek", model: "deepseek-reasoner" }, tools: [{ name: "read_file" }] }
          }
        }),
        row({ type: "step/start", seq: 4, time: 1010, data: { turn: 1, step: 1 } }),
        assistantMsg(5, 1050, "msg-0", 0, [
          { type: "tool-call", id: "call-1", name: "read_file", arguments: '{"path":"a.ts"}' }
        ])
      ]);
      const f2 = frame([
        assistantMsg(6, 1200, "msg-1", 1, [{ type: "text", text: "Reading done." }]),
        row({
          type: "tool/result",
          seq: 7,
          time: 1210,
          data: { message: { role: "tool", toolCallId: "call-1", content: [{ type: "text", text: "file body" }] } }
        }),
        row({ type: "session/title", seq: 8, time: 1220, data: { title: "Updated title" } }),
        row({ type: "future/custom-event", seq: 9, time: 1230, data: { extra: true } })
      ]);

      vfs.set(path, f1);
      const s1 = await step(vfs.platform, path, undefined, undefined);
      expect(s1.update.kind).toBe("reset");
      await expectMatchesFull(vfs.platform, path, s1.transcript);

      vfs.resetReads();
      decompress.mockClear();
      const idle = await step(vfs.platform, path, s1.transcript, s1.cursor);
      expect(idle.update.kind === "append" ? idle.update.events : undefined).toEqual([]);
      expect(decompress).not.toHaveBeenCalled();
      expect(vfs.bytesRead()).toBeLessThanOrEqual(320);

      vfs.append(path, f2);
      vfs.resetReads();
      decompress.mockClear();
      const progress: number[] = [];
      const s2 = await step(vfs.platform, path, idle.transcript, idle.cursor, (n) => progress.push(n));
      expect(s2.update.kind).toBe("append");
      expect(decompress).toHaveBeenCalledExactlyOnceWith("zstd", new Uint8Array(f2));
      expect(vfs.reads.some((r) => r.start === f1.byteLength && r.end === f1.byteLength + f2.byteLength)).toBe(true);
      expect(progress).toEqual([f2.byteLength]);

      const req = s2.transcript.events.find((ev) => ev.kind === "request" && ev.payload.responseId === "msg-1");
      expect(req?.kind === "request" ? [req.payload.model, req.payload.durationMs] : undefined).toEqual([
        "deepseek-reasoner",
        190
      ]);
      const tr = s2.transcript.events.find((ev) => ev.kind === "tool_result");
      expect(tr?.kind === "tool_result" ? tr.payload.orphan : "missing").toBeUndefined();
      expect(s2.transcript.session).toMatchObject({
        title: "Updated title",
        systemPrompt: "Be concise.",
        tools: [{ name: "read_file" }]
      });
      expect(s2.transcript.events.some((ev) => ev.kind === "unknown")).toBe(true);
      await expectMatchesFull(vfs.platform, path, s2.transcript);

      const untouched = structuredClone(s2.transcript);
      s2.transcript.capabilities.push("hooks");
      s2.transcript.agents[0]!.title = "mutated";
      s2.transcript.skipped.push({ reason: "fake", source: { file: path, offset: 0, length: 0, line: 0 } });
      vfs.append(path, frame([userMsg(10, 1300, "follow up")]));
      const s3 = await step(vfs.platform, path, untouched, s2.cursor);
      expect(s3.update.kind).toBe("append");
      expect(s3.transcript.capabilities).not.toContain("hooks");
      expect(s3.transcript.agents[0]!.title).toBeUndefined();
      expect(s3.transcript.skipped.some((s) => s.reason === "fake")).toBe(false);
      await expectMatchesFull(vfs.platform, path, s3.transcript);
    }
  );

  it.skipIf(!hasZstd)("waits on torn zstd magic prefix and partial frame body, then appends cleanly", async () => {
    const vfs = createMutableSessionFs({}, { decompress: createNodePlatform().decompress! });
    const path = "/fake-home/sessions/--work--/s-torn-zstd/session.v4.jsonl.zstd";
    const f1 = frame([header("s-torn-zstd", 100), userMsg(1, 101, "one")]);
    const f2 = frame([userMsg(2, 102, "two")]);

    vfs.set(path, f1);
    const s1 = await step(vfs.platform, path, undefined, undefined);
    vfs.set(path, concat([f1, f2.subarray(0, 2)]));
    const s2 = await step(vfs.platform, path, s1.transcript, s1.cursor);
    expect(s2.update.kind === "append" ? s2.update.events : undefined).toEqual([]);
    await expectMatchesFull(vfs.platform, path, s2.transcript);

    vfs.set(path, concat([f1, f2.subarray(0, Math.floor(f2.byteLength / 2))]));
    const s3 = await step(vfs.platform, path, s2.transcript, s2.cursor);
    expect(s3.update.kind === "append" ? s3.update.events : undefined).toEqual([]);

    vfs.set(path, concat([f1, f2]));
    const s4 = await step(vfs.platform, path, s3.transcript, s3.cursor);
    expect(s4.update.kind === "append" ? s4.update.events.map((e) => e.source.line) : undefined).toEqual([3]);
    await expectMatchesFull(vfs.platform, path, s4.transcript);
  });

  it("handles plain BOM, torn tail recovery/truncation/same-size overwrite, and reset after unterminated valid JSON", async () => {
    const vfs = createMutableSessionFs();
    const path = "/fake-home/sessions/--work--/s-plain/session.v4.jsonl";
    const h = `\uFEFF${header("s-plain", 100)}`;
    const m1 = userMsg(1, 101, "你好");
    const torn = '{"type":"user/message","seq":2,"time":102,"data":{"role":"user","content":[';
    const m2 = userMsg(2, 102, "world");

    vfs.set(path, h + m1 + torn);
    const s1 = await step(vfs.platform, path, undefined, undefined);
    expect(s1.update.kind).toBe("reset");
    expect(s1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);
    await expectMatchesFull(vfs.platform, path, s1.transcript);

    vfs.set(path, h + m1 + m2);
    const s2 = await step(vfs.platform, path, s1.transcript, s1.cursor);
    expect(s2.update.kind).toBe("append");
    expect(s2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);
    await expectMatchesFull(vfs.platform, path, s2.transcript);

    // Mid-file BOM stays intact; valid line without trailing `\n` appends, then subsequent growth resets cleanly.
    vfs.set(path, `${h}${m1}${m2}\uFEFF${userMsg(3, 103, "bom")}${userMsg(4, 104, "no-nl").slice(0, -1)}`);
    const s3 = await step(vfs.platform, path, s2.transcript, s2.cursor);
    expect(s3.update.kind).toBe("append");
    await expectMatchesFull(vfs.platform, path, s3.transcript);

    vfs.append(path, `\n${userMsg(5, 105, "after-nl")}`);
    const s4 = await step(vfs.platform, path, s3.transcript, s3.cursor);
    expect(s4.update.kind).toBe("reset");
    await expectMatchesFull(vfs.platform, path, s4.transcript);

    // Truncation back to committed offset clears trailingSkip; same-size overwrite of torn tail appends cleanly.
    const tPath = "/fake-home/sessions/--work--/s-trunc/session.v4.jsonl";
    const th = header("s-trunc", 100);
    vfs.set(tPath, th + m1 + torn);
    const t1 = await step(vfs.platform, tPath, undefined, undefined);
    vfs.set(tPath, th + m1);
    const t2 = await step(vfs.platform, tPath, t1.transcript, t1.cursor);
    expect(t2.update.kind).toBe("reset");
    expect(t2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);

    vfs.set(tPath, th + m1 + "{".repeat(encoder.encode(m2).byteLength));
    const ov1 = await step(vfs.platform, tPath, undefined, undefined);
    expect(ov1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);
    vfs.set(tPath, th + m1 + m2);
    const ov2 = await step(vfs.platform, tPath, ov1.transcript, ov1.cursor);
    expect(ov2.update.kind).toBe("append");
    expect(ov2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);
    await expectMatchesFull(vfs.platform, tPath, ov2.transcript);
  });

  it("resets on compaction shadowing prior seqs and appends delta-local compaction", async () => {
    const vfs = createMutableSessionFs();
    const path = "/fake-home/sessions/--work--/s-compact/session.v4.jsonl";
    vfs.set(path, header("s-compact", 10) + userMsg(1, 11, "old"));
    const s1 = await step(vfs.platform, path, undefined, undefined);

    vfs.append(
      path,
      userMsg(2, 12, "temp") +
        row({ type: "compaction/prune", seq: 3, time: 13, data: { shadowedSeqs: [2], shadowedTokenCount: 50 } })
    );
    const s2 = await step(vfs.platform, path, s1.transcript, s1.cursor);
    expect(s2.update.kind).toBe("append");
    expect(s2.transcript.events.find((e) => e.source.line === 3)?.shadowedBy).toBe("session.v4.jsonl:4");
    await expectMatchesFull(vfs.platform, path, s2.transcript);

    vfs.append(
      path,
      row({
        type: "compaction/summary",
        seq: 4,
        time: 14,
        data: {
          shadowedSeqs: [1],
          shadowedTokenCount: 100,
          summary: [{ type: "text", text: "sum" }],
          provider: "deepseek",
          model: "deepseek-chat",
          usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 }
        }
      })
    );
    const s3 = await step(vfs.platform, path, s2.transcript, s2.cursor);
    expect(s3.update.kind).toBe("reset");
    expect(s3.transcript.events.find((e) => e.source.line === 2)?.shadowedBy).toBe("session.v4.jsonl:5");
    await expectMatchesFull(vfs.platform, path, s3.transcript);
  });

  it("handles subagent catalogs, child changes, unavailable child appearing, and non-monotonic merge ordering", async () => {
    const vfs = createMutableSessionFs();
    const parentPath = "/fake-home/sessions/--work--/parent/session.v4.jsonl";
    const childPath = "/fake-home/sessions/--work--/child-1/session.v4.jsonl";
    vfs.set(parentPath, header("parent", 100) + userMsg(1, 110, "spawn"));
    const s1 = await step(vfs.platform, parentPath, undefined, undefined);

    vfs.append(
      parentPath,
      row({
        type: "subagent/catalog",
        seq: 2,
        time: 120,
        data: { childId: "child-1", childCreatedAt: 120, mode: "local", label: "Helper" }
      })
    );
    const s2 = await step(vfs.platform, parentPath, s1.transcript, s1.cursor);
    expect(s2.update.kind).toBe("reset");
    expect(s2.transcript.agents.find((a) => a.id === "child-1")?.unavailable).toBe(true);

    // Unavailable child appears with non-monotonic timestamps [300, 150].
    vfs.set(childPath, header("child-1", 120, { origin: "subagent" }) + userMsg(1, 300, "c1") + userMsg(2, 150, "c2"));
    const s3 = await step(vfs.platform, parentPath, s2.transcript, s2.cursor);
    expect(s3.update.kind).toBe("reset");
    expect(s3.transcript.agents.find((a) => a.id === "child-1")?.unavailable).toBeUndefined();

    // Main append strictly after max child ts (310 > 300) appends without reading child.
    vfs.append(parentPath, userMsg(3, 310, "after child"));
    vfs.resetReads();
    const s4 = await step(vfs.platform, parentPath, s3.transcript, s3.cursor);
    expect(s4.update.kind).toBe("append");
    expect(vfs.reads.some((r) => r.path === childPath)).toBe(false);
    await expectMatchesFull(vfs.platform, parentPath, s4.transcript);

    // Child modified -> resets; main ts <= maxChildEventTs (tie 320 or 200 between child events) -> resets.
    vfs.append(childPath, userMsg(3, 320, "child reply"));
    const s5 = await step(vfs.platform, parentPath, s4.transcript, s4.cursor);
    expect(s5.update.kind).toBe("reset");
    vfs.append(parentPath, userMsg(4, 320, "tie ts"));
    const s6 = await step(vfs.platform, parentPath, s5.transcript, s5.cursor);
    expect(s6.update.kind).toBe("reset");
    vfs.append(parentPath, userMsg(5, 200, "between child ts"));
    const s7 = await step(vfs.platform, parentPath, s6.transcript, s6.cursor);
    expect(s7.update.kind).toBe("reset");
    await expectMatchesFull(vfs.platform, parentPath, s7.transcript);
  });

  it.skipIf(!hasZstd)(
    "resets on truncation, identity change, rewrite, bad zstd frame, timeless->timed, and seeded end-seed",
    async () => {
      const vfs = createMutableSessionFs({}, { decompress: createNodePlatform().decompress! });
      const zstdPath = "/fake-home/sessions/--work--/s-inv/session.v4.jsonl.zstd";
      const f1 = frame([header("s-inv", 100), userMsg(1, 101, "alpha")]);
      const f2 = frame([userMsg(2, 102, "beta")]);
      const altF1 = frame([header("s-inv", 100), userMsg(1, 101, "ALPHX")]);

      vfs.set(zstdPath, concat([f1, f2]));
      const a1 = await step(vfs.platform, zstdPath, undefined, undefined);
      vfs.set(zstdPath, f1);
      const a2 = await step(vfs.platform, zstdPath, a1.transcript, a1.cursor);
      expect(a2.update.kind).toBe("reset");
      vfs.set(zstdPath, concat([f1, f2]), { replaceIdentity: true });
      const a3 = await step(vfs.platform, zstdPath, a2.transcript, a2.cursor);
      expect(a3.update.kind).toBe("reset");
      vfs.set(zstdPath, concat([altF1, f2]));
      const a4 = await step(vfs.platform, zstdPath, a3.transcript, a3.cursor);
      expect(a4.update.kind).toBe("reset");
      vfs.set(zstdPath, concat([altF1, f2, Buffer.from([0, 0, 0, 0])]));
      const a5 = await step(vfs.platform, zstdPath, a4.transcript, a4.cursor);
      expect(a5.update.kind).toBe("reset");
      await expectMatchesFull(vfs.platform, zstdPath, a5.transcript);

      vfs.remove(zstdPath);
      const missing = await loadTranscriptIncremental(
        vfs.platform,
        { agent: "dsh", path: zstdPath },
        { providers, from: a5.cursor }
      );
      expect(missing).toEqual({ ok: false, error: { _tag: "SessionNotFound", path: zstdPath } });

      const tlPath = "/fake-home/sessions/--work--/s-tl/session.v4.jsonl";
      vfs.set(tlPath, header("s-tl", 50) + userMsg(1, undefined, "no time"));
      const tl1 = await step(vfs.platform, tlPath, undefined, undefined);
      vfs.append(tlPath, userMsg(2, 500, "timed"));
      expect((await step(vfs.platform, tlPath, tl1.transcript, tl1.cursor)).update.kind).toBe("reset");

      const seedPath = "/fake-home/sessions/--work--/s-seed/session.v4.jsonl";
      vfs.set(seedPath, header("s-seed", 200, { isSeeded: true }) + userMsg(1, 100, "inherited"));
      const sd1 = await step(vfs.platform, seedPath, undefined, undefined);
      vfs.append(
        seedPath,
        row({ type: "session/end-seed", seq: 2, time: 150, data: { inherited: true } }) + userMsg(3, 210, "live")
      );
      const sd2 = await step(vfs.platform, seedPath, sd1.transcript, sd1.cursor);
      expect(sd2.update.kind).toBe("reset");
      await expectMatchesFull(vfs.platform, seedPath, sd2.transcript);
    }
  );
});
