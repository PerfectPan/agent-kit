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
import { claudeCode } from "../src/identity.js";
import { claudeCodeSessionAdapter } from "../src/sessions.js";

const encoder = new TextEncoder();
const providers = { sessions: { "claude-code": claudeCodeSessionAdapter }, identity: { "claude-code": claudeCode } };

type Identity = { dev: bigint; ino: bigint; birthtimeNs: bigint };

interface MutableFile {
  bytes: Uint8Array;
  mtimeMs: number;
  identity: Identity;
}

class MutableSessionFs {
  private readonly files = new Map<string, MutableFile>();
  private nextIno = 1n;
  readonly bytesRead = new Map<string, number>();
  readonly platform: SessionPlatform;

  constructor(initial: Record<string, string>) {
    for (const [path, content] of Object.entries(initial)) {
      this.setFile(path, content);
    }
    this.platform = {
      fs: {
        stat: async (path) => {
          const file = this.files.get(path);
          if (file) {
            return { kind: "file", size: file.bytes.byteLength, mtimeMs: file.mtimeMs, identity: file.identity };
          }
          const prefix = path.endsWith("/") ? path : `${path}/`;
          const hasChild = [...this.files.keys()].some((key) => key.startsWith(prefix));
          return hasChild ? { kind: "dir", size: 0, mtimeMs: 1 } : undefined;
        },
        list: async (dir) => {
          const prefix = dir.endsWith("/") ? dir : `${dir}/`;
          const entries = new Map<string, "dir" | "file">();
          for (const key of this.files.keys()) {
            if (!key.startsWith(prefix)) {
              continue;
            }
            const rest = key.slice(prefix.length);
            const slash = rest.indexOf("/");
            entries.set(slash === -1 ? rest : rest.slice(0, slash), slash === -1 ? "file" : "dir");
          }
          return [...entries].map(([name, kind]) => ({ name, kind }));
        },
        read: async function* (
          this: MutableSessionFs,
          path: string,
          range?: { readonly start?: number; readonly end?: number }
        ) {
          const file = this.files.get(path);
          if (!file) {
            throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
          }
          const start = range?.start ?? 0;
          const end = range?.end === undefined ? file.bytes.byteLength : Math.min(range.end, file.bytes.byteLength);
          const slice = file.bytes.slice(start, end);
          this.bytesRead.set(path, (this.bytesRead.get(path) ?? 0) + slice.byteLength);
          yield slice;
        }.bind(this)
      }
    };
  }

  resetReadCounts(): void {
    this.bytesRead.clear();
  }

  totalBytesRead(): number {
    let sum = 0;
    for (const count of this.bytesRead.values()) {
      sum += count;
    }
    return sum;
  }

  setFile(path: string, content: string, options: { replaceIdentity?: boolean } = {}): void {
    const existing = this.files.get(path);
    const bytes = encoder.encode(content);
    const identity =
      existing && !options.replaceIdentity
        ? existing.identity
        : { dev: 1n, ino: this.nextIno++, birthtimeNs: this.nextIno * 1000n };
    this.files.set(path, { bytes, mtimeMs: (existing?.mtimeMs ?? 0) + 1, identity });
  }

  append(path: string, content: string): void {
    const existing = this.files.get(path);
    if (!existing) {
      this.setFile(path, content);
      return;
    }
    const extra = encoder.encode(content);
    const combined = new Uint8Array(existing.bytes.byteLength + extra.byteLength);
    combined.set(existing.bytes, 0);
    combined.set(extra, existing.bytes.byteLength);
    this.files.set(path, { bytes: combined, mtimeMs: existing.mtimeMs + 1, identity: existing.identity });
  }

  delete(path: string): void {
    this.files.delete(path);
  }

  sizeOf(path: string): number {
    return this.files.get(path)?.bytes.byteLength ?? 0;
  }
}

function unwrap<T>(result: Result<T, unknown>): T {
  if (!result.ok) {
    throw new Error(`unexpected failure: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

const SESSION_PATH = "/u/me/.claude/projects/demo/sess-1.jsonl";
const SUB_DIR = "/u/me/.claude/projects/demo/sess-1/subagents";

const line = (obj: Record<string, unknown>): string => `${JSON.stringify(obj)}\n`;

function userRec(uuid: string, ts: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "user",
    uuid,
    timestamp: ts,
    sessionId: "sess-1",
    version: "2.1.300",
    cwd: "/work/repo",
    message: { role: "user", content: text },
    ...extra
  };
}

function assistantRec(
  uuid: string,
  ts: string,
  content: unknown,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    type: "assistant",
    uuid,
    timestamp: ts,
    sessionId: "sess-1",
    version: "2.1.300",
    requestId: "req-1",
    message: {
      id: "msg-1",
      model: "claude-sonnet-4-5",
      role: "assistant",
      content,
      usage: { input_tokens: 10, output_tokens: 5 },
      stop_reason: null
    },
    ...extra
  };
}

async function step(
  fs: MutableSessionFs,
  from: TranscriptCursor | undefined,
  current: Transcript | undefined
): Promise<{ update: TranscriptUpdate; transcript: Transcript; full: Transcript }> {
  const target = { agent: "claude-code" as const, path: SESSION_PATH };
  const update = unwrap(await loadTranscriptIncremental(fs.platform, target, { providers, from }));
  const transcript = applyTranscriptUpdate(current, update);
  const full = unwrap(await loadTranscript(fs.platform, target, { providers }));
  expect(transcript).toEqual(full);
  return { update, transcript, full };
}

describe("claudeCodeSessionAdapter.loadIncremental", () => {
  it("appends main-file tail bytes with exact equivalence and without re-reading prior content", async () => {
    const padding = "x".repeat(600);
    const fs = new MutableSessionFs({
      [SESSION_PATH]:
        line(userRec("u1", "2026-01-01T00:00:01.000Z", `start ${padding}`)) +
        line(
          assistantRec("a1", "2026-01-01T00:00:02.000Z", [{ type: "text", text: `reply ${padding}` }], {
            parentUuid: "u1"
          })
        )
    });

    const first = await step(fs, undefined, undefined);
    expect(first.update.kind).toBe("reset");

    // Zero-growth step performs no tail content reads.
    fs.resetReadCounts();
    const idle = unwrap(
      await loadTranscriptIncremental(
        fs.platform,
        { agent: "claude-code", path: SESSION_PATH },
        { providers, from: first.update.cursor }
      )
    );
    expect(idle.kind).toBe("append");
    if (idle.kind === "append") {
      expect(idle.events).toEqual([]);
    }
    expect(fs.totalBytesRead()).toBeLessThanOrEqual(320);
    const idleTranscript = applyTranscriptUpdate(first.transcript, idle);
    expect(idleTranscript).toEqual(first.full);

    // Append a new user turn; only prefix/tail check (<=320B) + new bytes should be read.
    const appended = line(userRec("u2", "2026-01-01T00:00:03.000Z", "follow up", { parentUuid: "a1" }));
    fs.append(SESSION_PATH, appended);
    fs.resetReadCounts();
    const secondUpdate = unwrap(
      await loadTranscriptIncremental(
        fs.platform,
        { agent: "claude-code", path: SESSION_PATH },
        { providers, from: idle.cursor }
      )
    );
    expect(secondUpdate.kind).toBe("append");
    if (secondUpdate.kind === "append") {
      expect(secondUpdate.events).toHaveLength(1);
      expect(secondUpdate.events[0]?.seq).toBe(first.transcript.events.length);
    }
    const totalSize = fs.sizeOf(SESSION_PATH);
    expect(fs.totalBytesRead()).toBeLessThan(totalSize);
    expect(fs.totalBytesRead()).toBeLessThanOrEqual(320 + encoder.encode(appended).byteLength);

    const secondTranscript = applyTranscriptUpdate(idleTranscript, secondUpdate);
    const full = unwrap(await loadTranscript(fs.platform, { agent: "claude-code", path: SESSION_PATH }, { providers }));
    expect(secondTranscript).toEqual(full);
  });

  it("handles brand-new multi-block requests via append and split request updates via reset", async () => {
    const fs = new MutableSessionFs({
      [SESSION_PATH]: line(userRec("u1", "2026-01-01T00:00:01.000Z", "hello"))
    });

    const s1 = await step(fs, undefined, undefined);
    expect(s1.update.kind).toBe("reset");

    // Brand-new multi-block request arriving in one step merges within the delta -> append.
    fs.append(
      SESSION_PATH,
      line(
        assistantRec("a1", "2026-01-01T00:00:02.000Z", [{ type: "thinking", thinking: "hmm" }], {
          parentUuid: "u1",
          requestId: "req-new",
          message: {
            id: "msg-new",
            model: "claude-sonnet-4-5",
            role: "assistant",
            content: [{ type: "thinking", thinking: "hmm" }],
            usage: { input_tokens: 10, output_tokens: 2 },
            stop_reason: null
          }
        })
      ) +
        line(
          assistantRec("a2", "2026-01-01T00:00:03.000Z", [{ type: "text", text: "done" }], {
            parentUuid: "a1",
            requestId: "req-new",
            message: {
              id: "msg-new",
              model: "claude-sonnet-4-5",
              role: "assistant",
              content: [{ type: "text", text: "done" }],
              usage: { input_tokens: 10, output_tokens: 12 },
              stop_reason: "end_turn"
            }
          })
        )
    );
    const s2 = await step(fs, s1.update.cursor, s1.transcript);
    expect(s2.update.kind).toBe("append");

    // Split request: first block arrives in s3, second block updates usage/finishReason in s4 -> reset.
    fs.append(
      SESSION_PATH,
      line(
        assistantRec("a3", "2026-01-01T00:00:04.000Z", [{ type: "thinking", thinking: "plan" }], {
          parentUuid: "a2",
          requestId: "req-split",
          message: {
            id: "msg-split",
            model: "claude-sonnet-4-5",
            role: "assistant",
            content: [{ type: "thinking", thinking: "plan" }],
            usage: { input_tokens: 20, output_tokens: 5 },
            stop_reason: null
          }
        })
      )
    );
    const s3 = await step(fs, s2.update.cursor, s2.transcript);
    expect(s3.update.kind).toBe("append");

    fs.append(
      SESSION_PATH,
      line(
        assistantRec("a4", "2026-01-01T00:00:05.000Z", [{ type: "text", text: "answer" }], {
          parentUuid: "a3",
          requestId: "req-split",
          message: {
            id: "msg-split",
            model: "claude-sonnet-4-5",
            role: "assistant",
            content: [{ type: "text", text: "answer" }],
            usage: { input_tokens: 20, output_tokens: 30 },
            stop_reason: "end_turn"
          }
        })
      )
    );
    const s4 = await step(fs, s3.update.cursor, s3.transcript);
    expect(s4.update.kind).toBe("reset");
  });

  it("handles mid-session subagent files, meta files, tail appends, and late-arriving out-of-order subagents", async () => {
    const padding = "p".repeat(600);
    const fs = new MutableSessionFs({
      [SESSION_PATH]:
        line(userRec("u1", "2026-01-01T00:00:01.000Z", `spawn worker ${padding}`)) +
        line(
          assistantRec(
            "a1",
            "2026-01-01T00:00:02.000Z",
            [{ type: "tool_use", id: "call-sub-1", name: "Task", input: { prompt: "go" } }],
            { parentUuid: "u1" }
          )
        )
    });

    const s1 = await step(fs, undefined, undefined);
    expect(s1.update.kind).toBe("reset");

    // New subagent transcript + meta arrive with timestamps AFTER the main file -> append without re-reading main!
    const subPath = `${SUB_DIR}/agent-worker1.jsonl`;
    const metaPath = `${SUB_DIR}/agent-worker1.meta.json`;
    fs.setFile(
      subPath,
      line(userRec("su1", "2026-01-01T00:00:03.000Z", "sub task", { agentId: "worker1", isSidechain: true }))
    );
    fs.setFile(metaPath, JSON.stringify({ description: "Worker One", toolUseId: "call-sub-1" }));

    fs.resetReadCounts();
    const s2Update = unwrap(
      await loadTranscriptIncremental(
        fs.platform,
        { agent: "claude-code", path: SESSION_PATH },
        { providers, from: s1.update.cursor }
      )
    );
    expect(s2Update.kind).toBe("append");
    expect(fs.bytesRead.get(SESSION_PATH) ?? 0).toBeLessThanOrEqual(320);

    const s2Transcript = applyTranscriptUpdate(s1.transcript, s2Update);
    const s2Full = unwrap(
      await loadTranscript(fs.platform, { agent: "claude-code", path: SESSION_PATH }, { providers })
    );
    expect(s2Transcript).toEqual(s2Full);
    expect(s2Transcript.agents).toContainEqual({
      id: "worker1",
      parentId: "main",
      spawnEventId: "a1",
      title: "Worker One"
    });
    expect(s2Transcript.skipped.some((s) => s.reason === "agent-meta" && s.source.file === metaPath)).toBe(true);

    // Subsequent tail append to existing subagent reads only new subagent bytes.
    const subExtra = line(
      assistantRec("sa1", "2026-01-01T00:00:04.000Z", [{ type: "text", text: "sub reply" }], {
        agentId: "worker1",
        isSidechain: true,
        parentUuid: "su1",
        requestId: "req-sub-1",
        message: {
          id: "msg-sub-1",
          model: "claude-sonnet-4-5",
          role: "assistant",
          content: [{ type: "text", text: "sub reply" }],
          usage: { input_tokens: 5, output_tokens: 4 },
          stop_reason: "end_turn"
        }
      })
    );
    fs.append(subPath, subExtra);
    fs.resetReadCounts();
    const s3Update = unwrap(
      await loadTranscriptIncremental(
        fs.platform,
        { agent: "claude-code", path: SESSION_PATH },
        { providers, from: s2Update.cursor }
      )
    );
    expect(s3Update.kind).toBe("append");
    expect(fs.bytesRead.get(SESSION_PATH) ?? 0).toBeLessThanOrEqual(320);
    expect(fs.bytesRead.get(subPath) ?? 0).toBeLessThanOrEqual(320 + encoder.encode(subExtra).byteLength);

    const s3Transcript = applyTranscriptUpdate(s2Transcript, s3Update);
    const s3Full = unwrap(
      await loadTranscript(fs.platform, { agent: "claude-code", path: SESSION_PATH }, { providers })
    );
    expect(s3Transcript).toEqual(s3Full);

    // Late-arriving subagent file with timestamps EARLIER than emitted main events -> reset with exact ordering.
    const latePath = `${SUB_DIR}/agent-early.jsonl`;
    fs.setFile(
      latePath,
      line(userRec("eu1", "2026-01-01T00:00:01.500Z", "earlier event", { agentId: "early", isSidechain: true }))
    );
    const s4 = await step(fs, s3Update.cursor, s3Transcript);
    expect(s4.update.kind).toBe("reset");
    expect(s4.transcript.events.map((e) => e.seq)).toEqual(s4.transcript.events.map((_, i) => i));
  });

  it("resets on compact_boundary compaction with preservedSegment and matches shadowedBy", async () => {
    const fs = new MutableSessionFs({
      [SESSION_PATH]:
        line(userRec("u1", "2026-01-01T00:00:01.000Z", "first")) +
        line(userRec("u2", "2026-01-01T00:00:02.000Z", "keep start", { parentUuid: "u1" })) +
        line(userRec("u3", "2026-01-01T00:00:03.000Z", "keep end", { parentUuid: "u2" }))
    });

    const s1 = await step(fs, undefined, undefined);
    expect(s1.update.kind).toBe("reset");

    fs.append(
      SESSION_PATH,
      line({
        type: "system",
        subtype: "compact_boundary",
        uuid: "c1",
        timestamp: "2026-01-01T00:00:04.000Z",
        sessionId: "sess-1",
        parentUuid: "u3",
        compactMetadata: {
          trigger: "auto",
          preTokens: 1000,
          postTokens: 300,
          preservedSegment: { headUuid: "u2", tailUuid: "u3" }
        }
      })
    );
    const s2 = await step(fs, s1.update.cursor, s1.transcript);
    expect(s2.update.kind).toBe("reset");
    const byId = new Map(s2.transcript.events.map((e) => [e.id, e]));
    expect(byId.get("u1")?.shadowedBy).toBe("c1");
    expect(byId.get("u2")?.shadowedBy).toBeUndefined();
    expect(byId.get("u3")?.shadowedBy).toBeUndefined();
  });

  it("completes mid-write trailing invalid JSON and unterminated valid lines without reset", async () => {
    const line1 = line(userRec("u1", "2026-01-01T00:00:01.000Z", "first"));
    const line2Full = line(userRec("u2", "2026-01-01T00:00:02.000Z", "completed message", { parentUuid: "u1" }));
    const cut = 25;
    const fs = new MutableSessionFs({
      [SESSION_PATH]: line1 + line2Full.slice(0, cut)
    });

    const s1 = await step(fs, undefined, undefined);
    expect(s1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);

    // Complete the torn trailing JSON line -> append, temporary invalid-json skip disappears.
    fs.append(SESSION_PATH, line2Full.slice(cut));
    const s2 = await step(fs, s1.update.cursor, s1.transcript);
    expect(s2.update.kind).toBe("append");
    expect(s2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);

    // Write valid JSON line missing trailing '\n', then append '\n' + next line.
    const line3NoNl = JSON.stringify(userRec("u3", "2026-01-01T00:00:03.000Z", "no newline", { parentUuid: "u2" }));
    fs.append(SESSION_PATH, line3NoNl);
    const s3 = await step(fs, s2.update.cursor, s2.transcript);
    expect(s3.update.kind).toBe("append");

    const line4 = line(userRec("u4", "2026-01-01T00:00:04.000Z", "after newline", { parentUuid: "u3" }));
    fs.append(SESSION_PATH, `\n${line4}`);
    const s4 = await step(fs, s3.update.cursor, s3.transcript);
    expect(s4.update.kind).toBe("append");
    const u4 = s4.transcript.events.find((e) => e.id === "u4");
    expect(u4?.source.line).toBe(4);
  });

  it("resets on truncation, inode replacement, prefix/tail rewrite, deleted subagent, and modified meta", async () => {
    const padding = "z".repeat(400);
    const initialMain =
      line(userRec("u1", "2026-01-01T00:00:01.000Z", `head ${padding}`)) +
      line(userRec("u2", "2026-01-01T00:00:02.000Z", `${padding} tail`, { parentUuid: "u1" }));
    const subPath = `${SUB_DIR}/agent-w.jsonl`;
    const metaPath = `${SUB_DIR}/agent-w.meta.json`;
    const initialSub = line(userRec("su1", "2026-01-01T00:00:03.000Z", "sub", { agentId: "w", isSidechain: true }));
    const initialMeta = JSON.stringify({ description: "Original Title" });

    // Truncation / shrink.
    {
      const fs = new MutableSessionFs({ [SESSION_PATH]: initialMain });
      const s1 = await step(fs, undefined, undefined);
      fs.setFile(SESSION_PATH, line(userRec("u1", "2026-01-01T00:00:01.000Z", "short")));
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("reset");
    }

    // Inode replacement.
    {
      const fs = new MutableSessionFs({ [SESSION_PATH]: initialMain });
      const s1 = await step(fs, undefined, undefined);
      fs.setFile(SESSION_PATH, initialMain, { replaceIdentity: true });
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("reset");
    }

    // In-place prefix rewrite (same size, same inode).
    {
      const fs = new MutableSessionFs({ [SESSION_PATH]: initialMain });
      const s1 = await step(fs, undefined, undefined);
      fs.setFile(SESSION_PATH, initialMain.replace("head", "HEAD"));
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("reset");
    }

    // In-place tail rewrite (same size, same inode).
    {
      const fs = new MutableSessionFs({ [SESSION_PATH]: initialMain });
      const s1 = await step(fs, undefined, undefined);
      fs.setFile(SESSION_PATH, initialMain.replace("tail", "TAIL"));
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("reset");
    }

    // Deleted subagent file.
    {
      const fs = new MutableSessionFs({ [SESSION_PATH]: initialMain, [subPath]: initialSub, [metaPath]: initialMeta });
      const s1 = await step(fs, undefined, undefined);
      fs.delete(subPath);
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("reset");
    }

    // Modified meta file.
    {
      const fs = new MutableSessionFs({ [SESSION_PATH]: initialMain, [subPath]: initialSub, [metaPath]: initialMeta });
      const s1 = await step(fs, undefined, undefined);
      fs.setFile(metaPath, JSON.stringify({ description: "Updated Title!" }));
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("reset");
      expect(s2.transcript.agents.find((a) => a.id === "w")?.title).toBe("Updated Title!");
    }
  });

  it("updates session.title, session.systemPrompt, session.tools, and capabilities on tail appends", async () => {
    const fs = new MutableSessionFs({
      [SESSION_PATH]: line(userRec("u1", "2026-01-01T00:00:01.000Z", "initial prompt"))
    });

    const s1 = await step(fs, undefined, undefined);
    expect(s1.transcript.session.title).toBe("initial prompt");
    expect(s1.transcript.capabilities).not.toContain("systemPrompt");
    expect(s1.transcript.capabilities).not.toContain("toolSchemas");

    fs.append(
      SESSION_PATH,
      line({
        type: "custom-title",
        timestamp: "2026-01-01T00:00:02.000Z",
        sessionId: "sess-1",
        customTitle: "Renamed Session"
      }) +
        line({
          type: "attachment",
          uuid: "snap-1",
          timestamp: "2026-01-01T00:00:03.000Z",
          sessionId: "sess-1",
          attachment: {
            type: "prompt_snapshot",
            systemPrompt: ["Line A", "Line B"],
            tools: [{ name: "Bash", input_schema: { type: "object" } }]
          }
        })
    );
    const s2 = await step(fs, s1.update.cursor, s1.transcript);
    expect(s2.update.kind).toBe("append");
    expect(s2.transcript.session.title).toBe("Renamed Session");
    expect(s2.transcript.session.systemPrompt).toBe("Line A\n\nLine B");
    expect(s2.transcript.session.tools).toEqual([{ name: "Bash", input_schema: { type: "object" } }]);
    expect(s2.transcript.capabilities).toContain("systemPrompt");
    expect(s2.transcript.capabilities).toContain("toolSchemas");
  });

  it("resets when a previously unresolved parentUuid is introduced later and when an agentId changes from filename fallback", async () => {
    // Unresolved parentUuid filled in by a later record.
    {
      const fs = new MutableSessionFs({
        [SESSION_PATH]: line(userRec("u2", "2026-01-01T00:00:02.000Z", "child", { parentUuid: "u-missing" }))
      });
      const s1 = await step(fs, undefined, undefined);
      expect(s1.transcript.events[0]?.parentId).toBeUndefined();

      fs.append(SESSION_PATH, line(userRec("u-missing", "2026-01-01T00:00:03.000Z", "late parent")));
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("reset");
      expect(s2.transcript.events[0]?.parentId).toBe("u-missing");
    }

    // Subagent file initially has no record agentId (falls back to filename), then gains a different agentId.
    {
      const subPath = `${SUB_DIR}/agent-fallback.jsonl`;
      const fs = new MutableSessionFs({
        [SESSION_PATH]: line(userRec("u1", "2026-01-01T00:00:01.000Z", "main")),
        [subPath]: line(userRec("su1", "2026-01-01T00:00:02.000Z", "no agentId yet", { isSidechain: true }))
      });
      const s1 = await step(fs, undefined, undefined);
      expect(s1.transcript.agents.some((a) => a.id === "fallback")).toBe(true);

      fs.append(
        subPath,
        line(userRec("su2", "2026-01-01T00:00:03.000Z", "now named", { agentId: "real-id", isSidechain: true }))
      );
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("reset");
      expect(s2.transcript.agents.some((a) => a.id === "real-id")).toBe(true);
    }
  });

  it("handles a timeless file gaining a timestamp, missing main file, and journal files", async () => {
    // Timeless file gaining a timestamp resets to backfill earlier event ts.
    {
      const fs = new MutableSessionFs({
        [SESSION_PATH]: line({
          type: "user",
          uuid: "u1",
          sessionId: "sess-1",
          message: { role: "user", content: "no ts" }
        })
      });
      const s1 = await step(fs, undefined, undefined);
      expect(s1.transcript.events[0]?.ts).toBe(1);

      fs.append(SESSION_PATH, line(userRec("u2", "2026-01-01T00:00:05.000Z", "has ts", { parentUuid: "u1" })));
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("reset");
      expect(s2.transcript.events[0]?.ts).toBe(s2.transcript.events[1]?.ts);
    }

    // Main file disappearing returns SessionNotFound.
    {
      const fs = new MutableSessionFs({
        [SESSION_PATH]: line(userRec("u1", "2026-01-01T00:00:01.000Z", "hello"))
      });
      const s1 = await step(fs, undefined, undefined);
      fs.delete(SESSION_PATH);
      const missing = await loadTranscriptIncremental(
        fs.platform,
        { agent: "claude-code", path: SESSION_PATH },
        { providers, from: s1.update.cursor }
      );
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error._tag).toBe("SessionNotFound");
      }
    }

    // Journal file added mid-session keeps exact skipped order via append.
    {
      const fs = new MutableSessionFs({
        [SESSION_PATH]: line(userRec("u1", "2026-01-01T00:00:01.000Z", "hello"))
      });
      const s1 = await step(fs, undefined, undefined);
      const journalPath = `${SUB_DIR}/notes.log`;
      fs.setFile(journalPath, "journal bytes");
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("append");
      expect(s2.transcript.skipped.some((s) => s.reason === "journal" && s.source.file === journalPath)).toBe(true);
    }

    // Same-size in-place overwrite of an uncommitted torn tail is detected without skipping.
    {
      const baseLine = line(userRec("u1", "2026-01-01T00:00:01.000Z", "hello"));
      const validLine = line(userRec("u2", "2026-01-01T00:00:02.000Z", "world"));
      const sameSizeBad = "{".repeat(new TextEncoder().encode(validLine).byteLength);
      const fs = new MutableSessionFs({ [SESSION_PATH]: baseLine + sameSizeBad });
      const s1 = await step(fs, undefined, undefined);
      expect(s1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);

      fs.setFile(SESSION_PATH, baseLine + validLine);
      const s2 = await step(fs, s1.update.cursor, s1.transcript);
      expect(s2.update.kind).toBe("append");
      expect(s2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);
    }

    // Concurrent truncation between stat() and read() falls back cleanly without rejecting.
    {
      const content = line(userRec("u1", "2026-01-01T00:00:01.000Z", "hello"));
      const bytes = new TextEncoder().encode(content);
      let readCount = 0;
      const racingPlatform: SessionPlatform = {
        fs: {
          stat: async (path) => {
            if (path !== SESSION_PATH) {
              return undefined;
            }
            // Inflate size until the first read occurs so `readFullJsonlFile` hits `delta.status === "changed"`.
            return { kind: "file", size: readCount === 0 ? bytes.byteLength + 20 : bytes.byteLength, mtimeMs: 1 };
          },
          list: async () => [],
          async *read(path, range) {
            if (path !== SESSION_PATH) {
              throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
            }
            readCount += 1;
            const start = range?.start ?? 0;
            const end = Math.min(range?.end ?? bytes.byteLength, bytes.byteLength);
            if (end > start) {
              yield bytes.subarray(start, end);
            }
          }
        }
      };

      const res = await loadTranscriptIncremental(
        racingPlatform,
        { agent: "claude-code", path: SESSION_PATH },
        { providers }
      );
      expect(res.ok).toBe(true);
      // 1st read triggers `"changed"` in `readFullJsonlFile`, 2nd read comes from `fallbackWithoutState`.
      expect(readCount).toBe(2);
      if (res.ok) {
        expect(res.value.kind).toBe("reset");
        const full = await loadTranscript(racingPlatform, { agent: "claude-code", path: SESSION_PATH }, { providers });
        expect(full.ok).toBe(true);
        if (full.ok) {
          expect(applyTranscriptUpdate(undefined, res.value)).toEqual(full.value);
        }
        // Fallback returned `state: undefined`, so the next call re-initializes cleanly via reset, then resumes append.
        const reinit = await loadTranscriptIncremental(
          racingPlatform,
          { agent: "claude-code", path: SESSION_PATH },
          { providers, from: res.value.cursor }
        );
        expect(reinit.ok && reinit.value.kind === "reset").toBe(true);
        if (reinit.ok) {
          const steady = await loadTranscriptIncremental(
            racingPlatform,
            { agent: "claude-code", path: SESSION_PATH },
            { providers, from: reinit.value.cursor }
          );
          expect(steady.ok && steady.value.kind === "append").toBe(true);
        }
      }
    }
  });
});
