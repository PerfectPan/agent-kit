import { describe, expect, it } from "vite-plus/test";

import type { Result } from "@rivus/agent-kit-catalog/public";
import {
  applyTranscriptUpdate,
  loadTranscript,
  loadTranscriptIncremental,
  type SessionPlatform,
  type Transcript,
  type TranscriptCursor,
  type TranscriptUpdate
} from "@rivus/agent-kit-sessions/public";
import { createMutableSessionFs, type MutableSessionFs } from "../../../testing/test/mutable-session-fs.js";
import { claudeCode } from "../src/identity.js";
import { claudeCodeSessionAdapter } from "../src/sessions.js";

const enc = new TextEncoder();
const providers = { sessions: { "claude-code": claudeCodeSessionAdapter }, identity: { "claude-code": claudeCode } };
const PATH = "/fake-home/.claude/projects/demo/sess-1.jsonl";
const SUB_DIR = "/fake-home/.claude/projects/demo/sess-1/subagents";
const TARGET = { agent: "claude-code" as const, path: PATH };

const line = (obj: Record<string, unknown>): string => `${JSON.stringify(obj)}\n`;
const userRec = (uuid: string, ts: string, content: string, extra: Record<string, unknown> = {}) => ({
  type: "user",
  uuid,
  timestamp: ts,
  sessionId: "sess-1",
  version: "2.1.300",
  cwd: "/work/repo",
  message: { role: "user", content },
  ...extra
});
const msgRec = (
  uuid: string,
  ts: string,
  content: unknown[],
  opts: { req?: string; out?: number; stop?: string | null; parent?: string } = {}
) => ({
  type: "assistant",
  uuid,
  timestamp: ts,
  sessionId: "sess-1",
  version: "2.1.300",
  requestId: opts.req ?? "req-1",
  ...(opts.parent ? { parentUuid: opts.parent } : {}),
  message: {
    id: "m1",
    model: "claude-sonnet-4-5",
    role: "assistant",
    content,
    usage: { input_tokens: 10, output_tokens: opts.out ?? 5 },
    stop_reason: opts.stop ?? null
  }
});

function unwrap<T>(result: Result<T, unknown>): T {
  if (!result.ok) {
    throw new Error(`unexpected failure: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

const bytesFor = (fs: MutableSessionFs, path: string): number =>
  fs.reads.filter((r) => r.path === path).reduce((sum, r) => sum + r.bytes, 0);

async function inc(fs: MutableSessionFs, from?: TranscriptCursor): Promise<TranscriptUpdate> {
  return unwrap(await loadTranscriptIncremental(fs.platform, TARGET, { providers, from }));
}

async function step(
  fs: MutableSessionFs,
  from: TranscriptCursor | undefined,
  current: Transcript | undefined
): Promise<{ update: TranscriptUpdate; transcript: Transcript }> {
  const update = await inc(fs, from);
  const transcript = applyTranscriptUpdate(current, update);
  expect(transcript).toEqual(unwrap(await loadTranscript(fs.platform, TARGET, { providers })));
  return { update, transcript };
}

describe("claudeCodeSessionAdapter.loadIncremental", () => {
  it("appends main-file tail bytes without re-reading prior content and handles idle, rewrite, and truncation", async () => {
    const pad = "x".repeat(600);
    const fs = createMutableSessionFs({
      [PATH]:
        line(userRec("u1", "2026-01-01T00:00:01.000Z", `start ${pad}`)) +
        line(msgRec("a1", "2026-01-01T00:00:02.000Z", [{ type: "text", text: `reply ${pad}` }], { parent: "u1" }))
    });
    const s1 = await step(fs, undefined, undefined);
    expect(s1.update.kind).toBe("reset");

    fs.resetReads();
    const idle = await inc(fs, s1.update.cursor);
    expect(idle.kind === "append" && idle.events.length === 0).toBe(true);
    expect(bytesFor(fs, PATH)).toBeLessThanOrEqual(320);
    const idleT = applyTranscriptUpdate(s1.transcript, idle);
    expect(idleT).toEqual(s1.transcript);

    const extra = line(userRec("u2", "2026-01-01T00:00:03.000Z", "follow up", { parentUuid: "a1" }));
    fs.append(PATH, extra);
    fs.resetReads();
    const s2 = await inc(fs, idle.cursor);
    expect(s2.kind).toBe("append");
    expect(fs.bytesRead()).toBeLessThanOrEqual(320 + enc.encode(extra).byteLength);
    expect(fs.bytesRead()).toBeLessThan(fs.bytes(PATH).byteLength);
    const s2T = applyTranscriptUpdate(idleT, s2);
    expect(s2T).toEqual(unwrap(await loadTranscript(fs.platform, TARGET, { providers })));

    const text = new TextDecoder().decode(fs.bytes(PATH));
    fs.set(PATH, text.replace("start", "START"));
    const pReset = await step(fs, s2.cursor, s2T);
    expect(pReset.update.kind).toBe("reset");
    fs.set(PATH, text.replace("follow up", "FOLLOW UP"));
    const tReset = await step(fs, pReset.update.cursor, pReset.transcript);
    expect(tReset.update.kind).toBe("reset");
    fs.set(PATH, line(userRec("u1", "2026-01-01T00:00:01.000Z", "short")));
    const shReset = await step(fs, tReset.update.cursor, tReset.transcript);
    expect(shReset.update.kind).toBe("reset");
    fs.set(PATH, line(userRec("u1", "2026-01-01T00:00:01.000Z", "short")), { replaceIdentity: true });
    expect((await step(fs, shReset.update.cursor, shReset.transcript)).update.kind).toBe("reset");
  });

  it("handles same-size torn tail overwrites, torn line completion, and awaitingNewline growth", async () => {
    const base = line(userRec("u1", "2026-01-01T00:00:01.000Z", "first"));
    const line2 = line(userRec("u2", "2026-01-01T00:00:02.000Z", "completed", { parentUuid: "u1" }));
    const fs = createMutableSessionFs({ [PATH]: base + "{".repeat(enc.encode(line2).byteLength) });

    const s1 = await step(fs, undefined, undefined);
    expect(s1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);
    fs.set(PATH, base + line2);
    const s2 = await step(fs, s1.update.cursor, s1.transcript);
    expect(s2.update.kind).toBe("append");
    expect(s2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);

    const line3 = line(userRec("u3", "2026-01-01T00:00:03.000Z", "torn done", { parentUuid: "u2" }));
    fs.append(PATH, line3.slice(0, 20));
    const s3 = await step(fs, s2.update.cursor, s2.transcript);
    fs.append(PATH, line3.slice(20));
    const s4 = await step(fs, s3.update.cursor, s3.transcript);
    expect(s4.update.kind).toBe("append");

    fs.append(PATH, JSON.stringify(userRec("u4", "2026-01-01T00:00:04.000Z", "no nl", { parentUuid: "u3" })));
    const s5 = await step(fs, s4.update.cursor, s4.transcript);
    expect(s5.update.kind).toBe("append");
    fs.append(PATH, `\n${line(userRec("u5", "2026-01-01T00:00:05.000Z", "after nl", { parentUuid: "u4" }))}`);
    expect((await step(fs, s5.update.cursor, s5.transcript)).update.kind).toBe("reset");
  });

  it("appends monotonic subagent tails and resets on reordering, added/removed files, or meta edits", async () => {
    const pad = "p".repeat(600);
    const subPath = `${SUB_DIR}/agent-w1.jsonl`;
    const metaPath = `${SUB_DIR}/agent-w1.meta.json`;
    const fs = createMutableSessionFs({
      [PATH]:
        line(userRec("u1", "2026-01-01T00:00:01.000Z", `main ${pad}`)) +
        line(
          msgRec("a1", "2026-01-01T00:00:02.000Z", [{ type: "tool_use", id: "call-1", name: "Task", input: {} }], {
            parent: "u1"
          })
        ),
      [subPath]: line(userRec("su1", "2026-01-01T00:00:03.000Z", `sub ${pad}`, { agentId: "w1", isSidechain: true })),
      [metaPath]: JSON.stringify({ description: "Worker One", toolUseId: "call-1" })
    });

    const s1 = await step(fs, undefined, undefined);
    const subExtra = line(
      userRec("su2", "2026-01-01T00:00:04.000Z", "sub reply", { agentId: "w1", isSidechain: true, parentUuid: "su1" })
    );
    fs.append(subPath, subExtra);
    fs.resetReads();
    const s2u = await inc(fs, s1.update.cursor);
    expect(s2u.kind).toBe("append");
    expect(bytesFor(fs, PATH)).toBeLessThanOrEqual(320);
    expect(bytesFor(fs, subPath)).toBeLessThanOrEqual(320 + enc.encode(subExtra).byteLength);
    const s2T = applyTranscriptUpdate(s1.transcript, s2u);
    expect(s2T).toEqual(unwrap(await loadTranscript(fs.platform, TARGET, { providers })));

    fs.append(PATH, line(userRec("u2", "2026-01-01T00:00:02.500Z", "late main", { parentUuid: "a1" })));
    const s3 = await step(fs, s2u.cursor, s2T);
    expect(s3.update.kind).toBe("reset");

    fs.set(
      `${SUB_DIR}/agent-w2.jsonl`,
      line(userRec("w2u1", "2026-01-01T00:00:05.000Z", "new sub", { agentId: "w2", isSidechain: true }))
    );
    const s4 = await step(fs, s3.update.cursor, s3.transcript);
    expect(s4.update.kind).toBe("reset");

    fs.set(`${SUB_DIR}/notes.log`, "journal");
    const s5 = await step(fs, s4.update.cursor, s4.transcript);
    expect(s5.update.kind).toBe("reset");

    fs.set(metaPath, JSON.stringify({ description: "Worker Two", toolUseId: "call-1" }));
    const s6 = await step(fs, s5.update.cursor, s5.transcript);
    expect(s6.update.kind).toBe("reset");
    expect(s6.transcript.agents.find((a) => a.id === "w1")?.title).toBe("Worker Two");

    fs.remove(`${SUB_DIR}/agent-w2.jsonl`);
    expect((await step(fs, s6.update.cursor, s6.transcript)).update.kind).toBe("reset");
  });

  it("resets on compaction, split request updates, parent backfill, timeless-to-timed, and agentId override", async () => {
    const reqFs = createMutableSessionFs({ [PATH]: line(userRec("u1", "2026-01-01T00:00:01.000Z", "hi")) });
    const r1 = await step(reqFs, undefined, undefined);
    reqFs.append(
      PATH,
      line(msgRec("a1", "2026-01-01T00:00:02.000Z", [{ type: "thinking", thinking: "t" }], { req: "r-new", out: 2 })) +
        line(
          msgRec("a2", "2026-01-01T00:00:03.000Z", [{ type: "text", text: "ok" }], {
            req: "r-new",
            out: 8,
            stop: "end_turn"
          })
        )
    );
    const r2 = await step(reqFs, r1.update.cursor, r1.transcript);
    expect(r2.update.kind).toBe("append");
    reqFs.append(
      PATH,
      line(
        msgRec("a3", "2026-01-01T00:00:04.000Z", [{ type: "text", text: "more" }], {
          req: "r-new",
          out: 20,
          stop: "end_turn"
        })
      )
    );
    expect((await step(reqFs, r2.update.cursor, r2.transcript)).update.kind).toBe("reset");

    const cmpFs = createMutableSessionFs({
      [PATH]:
        line(userRec("u1", "2026-01-01T00:00:01.000Z", "drop")) +
        line(userRec("u2", "2026-01-01T00:00:02.000Z", "keep", { parentUuid: "u1" }))
    });
    const c1 = await step(cmpFs, undefined, undefined);
    cmpFs.append(
      PATH,
      line({
        type: "system",
        subtype: "compact_boundary",
        uuid: "c1",
        timestamp: "2026-01-01T00:00:03.000Z",
        sessionId: "sess-1",
        parentUuid: "u2",
        compactMetadata: {
          trigger: "auto",
          preTokens: 100,
          postTokens: 30,
          preservedSegment: { headUuid: "u2", tailUuid: "u2" }
        }
      })
    );
    const c2 = await step(cmpFs, c1.update.cursor, c1.transcript);
    expect(c2.update.kind).toBe("reset");
    expect(c2.transcript.events.find((e) => e.id === "u1")?.shadowedBy).toBe("c1");
    expect(c2.transcript.events.find((e) => e.id === "u2")?.shadowedBy).toBeUndefined();

    const pFs = createMutableSessionFs({
      [PATH]: line(userRec("u2", "2026-01-01T00:00:02.000Z", "child", { parentUuid: "u-late" }))
    });
    const p1 = await step(pFs, undefined, undefined);
    pFs.append(PATH, line(userRec("u-late", "2026-01-01T00:00:03.000Z", "parent")));
    const p2 = await step(pFs, p1.update.cursor, p1.transcript);
    expect(p2.update.kind).toBe("reset");
    expect(p2.transcript.events.find((e) => e.id === "u2")?.parentId).toBe("u-late");

    const tFs = createMutableSessionFs({
      [PATH]: line({ type: "user", uuid: "t1", sessionId: "sess-1", message: { role: "user", content: "no ts" } })
    });
    const t1 = await step(tFs, undefined, undefined);
    tFs.append(PATH, line(userRec("t2", "2026-01-01T00:00:05.000Z", "has ts")));
    expect((await step(tFs, t1.update.cursor, t1.transcript)).update.kind).toBe("reset");

    const subPath = `${SUB_DIR}/agent-fallback.jsonl`;
    const fFs = createMutableSessionFs({
      [PATH]: line(userRec("u1", "2026-01-01T00:00:01.000Z", "main")),
      [subPath]: line(userRec("su1", "2026-01-01T00:00:02.000Z", "anon", { isSidechain: true }))
    });
    const f1 = await step(fFs, undefined, undefined);
    fFs.append(
      subPath,
      line(userRec("su2", "2026-01-01T00:00:03.000Z", "named", { agentId: "real-id", isSidechain: true }))
    );
    const f2 = await step(fFs, f1.update.cursor, f1.transcript);
    expect(f2.update.kind).toBe("reset");
    expect(f2.transcript.agents.some((a) => a.id === "real-id")).toBe(true);
  });

  it("updates session metadata, returns SessionNotFound on removal, and handles concurrent truncation", async () => {
    const fs = createMutableSessionFs({ [PATH]: line(userRec("u1", "2026-01-01T00:00:01.000Z", "initial")) });
    const s1 = await step(fs, undefined, undefined);
    fs.append(
      PATH,
      line({ type: "custom-title", timestamp: "2026-01-01T00:00:02.000Z", sessionId: "sess-1", customTitle: "New" }) +
        line({
          type: "attachment",
          uuid: "snap-1",
          timestamp: "2026-01-01T00:00:03.000Z",
          sessionId: "sess-1",
          attachment: {
            type: "prompt_snapshot",
            systemPrompt: ["A", "B"],
            tools: [{ name: "Bash", input_schema: { type: "object" } }]
          }
        })
    );
    const s2 = await step(fs, s1.update.cursor, s1.transcript);
    expect(s2.update.kind).toBe("append");
    expect(s2.transcript.session.title).toBe("New");
    expect(s2.transcript.capabilities).toEqual(expect.arrayContaining(["systemPrompt", "toolSchemas"]));

    const dirErr = await loadTranscriptIncremental(
      fs.platform,
      { agent: "claude-code", path: "/fake-home/.claude/projects/demo" },
      { providers }
    );
    expect(!dirErr.ok && dirErr.error._tag === "ReadFailed").toBe(true);

    fs.remove(PATH);
    const missing = await loadTranscriptIncremental(fs.platform, TARGET, { providers, from: s2.update.cursor });
    expect(!missing.ok && missing.error._tag === "SessionNotFound").toBe(true);

    const bytes = enc.encode(line(userRec("u1", "2026-01-01T00:00:01.000Z", "hello")));
    let reads = 0;
    const racing: SessionPlatform = {
      fs: {
        stat: async (p) =>
          p === PATH
            ? { kind: "file", size: reads === 0 ? bytes.byteLength + 20 : bytes.byteLength, mtimeMs: 1 }
            : undefined,
        list: async () => [],
        async *read(p, range) {
          if (p !== PATH) {
            throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
          }
          reads += 1;
          yield bytes.subarray(range?.start ?? 0, Math.min(range?.end ?? bytes.byteLength, bytes.byteLength));
        }
      }
    };
    const progress: number[] = [];
    const res = unwrap(
      await loadTranscriptIncremental(racing, TARGET, { providers, onProgress: (b) => progress.push(b) })
    );
    expect(res.kind).toBe("reset");
    expect(reads).toBe(2);
    expect(progress.every((v, i) => i === 0 || v >= progress[i - 1]!)).toBe(true);
    expect(applyTranscriptUpdate(undefined, res)).toEqual(unwrap(await loadTranscript(racing, TARGET, { providers })));
  });
});
