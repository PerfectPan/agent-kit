import { fileURLToPath } from "node:url";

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
import { describe, expect, it } from "vite-plus/test";

import { createMutableSessionFs, type MutableSessionFs } from "../../../testing/test/mutable-session-fs.js";
import { readTree } from "../../../testing/test/support.js";
import { codex } from "../src/identity.js";
import { codexSessionAdapter } from "../src/sessions.js";

const providers = { sessions: { codex: codexSessionAdapter }, identity: { codex } };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const at = (ms: number): string => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
const jsonl = (records: readonly unknown[]): string => records.map((r) => JSON.stringify(r)).join("\n") + "\n";
const rollout = (name: string): string => `/fake-home/.codex/sessions/rollout-${name}.jsonl`;

function unwrap<T>(result: Result<T, unknown>): T {
  if (!result.ok) {
    throw new Error(`unexpected failure: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

interface Step {
  update: TranscriptUpdate;
  transcript: Transcript;
}

async function step(fs: MutableSessionFs, path: string, prev?: Step): Promise<Step> {
  const cursor: TranscriptCursor | undefined = prev?.update.cursor;
  const update = unwrap(
    await loadTranscriptIncremental(
      fs.platform,
      { agent: "codex", path },
      cursor === undefined ? { providers } : { providers, from: cursor }
    )
  );
  const transcript = applyTranscriptUpdate(prev?.transcript, update);
  expect(transcript).toEqual(unwrap(await loadTranscript(fs.platform, { agent: "codex", path }, { providers })));
  return { update, transcript };
}

const rec = (ms: number, type: string, payload: Record<string, unknown>): Record<string, unknown> => ({
  timestamp: at(ms),
  type,
  payload
});
const meta = (ms: number, id: string) =>
  rec(ms, "session_meta", { id, cli_version: "0.1.0", cwd: "/work/app", base_instructions: { text: "Be brief." } });
const msg = (ms: number, role: "user" | "assistant", text: string, id?: string) =>
  rec(ms, "response_item", {
    type: "message",
    id,
    role,
    content: [{ type: role === "user" ? "input_text" : "output_text", text }]
  });
const usage = (input_tokens: number, output_tokens: number) => ({
  input_tokens,
  output_tokens,
  total_tokens: input_tokens + output_tokens
});
const usageRec = (ms: number, response_id: string, input: number, output: number) =>
  rec(ms, "token_usage_record", { response_id, usage: usage(input, output) });
const tokenCount = (ms: number, input: number, output: number, totalInput = input) =>
  rec(ms, "event_msg", {
    type: "token_count",
    info: { last_token_usage: usage(input, output), total_token_usage: usage(totalInput, output) }
  });
const turnCtx = (ms: number, model: string) => rec(ms, "turn_context", { model });
const tier = (ms: number, service_tier?: string) =>
  rec(ms, "event_msg", { type: "thread_settings_applied", thread_settings: service_tier ? { service_tier } : {} });

const fixturesDir = fileURLToPath(new URL("fixtures/sessions", import.meta.url));
const fixtureTree = await readTree(fixturesDir, "/fx");

describe("codexSessionAdapter.loadIncremental", () => {
  it("appends multi-turn tails reading far fewer bytes and resets on retroactive task_complete", async () => {
    const path = rollout("tail");
    const pad = "x".repeat(4000);
    const fs = createMutableSessionFs({
      [path]: jsonl([
        meta(0, "cx-tail"),
        turnCtx(100, "gpt-5"),
        msg(200, "user", pad),
        msg(300, "assistant", pad),
        usageRec(400, "r1", 100, 10)
      ])
    });
    const r1 = await step(fs, path);
    expect(r1.update.kind).toBe("reset");

    fs.append(path, jsonl([msg(1000, "user", "T2"), msg(1100, "assistant", "A2"), usageRec(1200, "r2", 120, 20)]));
    const r2 = await step(fs, path, r1);
    expect(r2.update.kind).toBe("append");
    if (r2.update.kind === "append") {
      expect(r2.update.events.map((e) => e.kind)).toEqual(["user", "request", "assistant"]);
    }

    fs.append(path, jsonl([msg(2000, "user", "T3"), msg(2100, "assistant", "A3"), usageRec(2200, "r3", 140, 30)]));
    const r3 = await step(fs, path, r2);
    expect(r3.update.kind).toBe("append");
    fs.resetReads();
    const idle = unwrap(
      await loadTranscriptIncremental(fs.platform, { agent: "codex", path }, { providers, from: r3.update.cursor })
    );
    expect(idle.kind).toBe("append");
    expect(idle.kind === "append" ? idle.events : undefined).toEqual([]);
    expect(fs.bytesRead()).toBeLessThanOrEqual(256 + 64);

    // Trailing task_complete emits turn_duration after r3, so a later request retroactively tags it.
    fs.append(path, jsonl([rec(2300, "event_msg", { type: "task_complete", duration_ms: 300 })]));
    const r4 = await step(fs, path, { update: idle, transcript: applyTranscriptUpdate(r3.transcript, idle) });
    expect(r4.update.kind).toBe("append");
    fs.append(path, jsonl([msg(3000, "user", "T4"), msg(3100, "assistant", "A4"), usageRec(3200, "r4", 160, 40)]));
    expect((await step(fs, path, r4)).update.kind).toBe("reset");
  });

  it("reads only checkpoint probes plus appended bytes on a non-empty tail append", async () => {
    const path = rollout("bytes");
    const pad = "y".repeat(4000);
    const fs = createMutableSessionFs({
      [path]: jsonl([meta(0, "cx-b"), msg(100, "user", pad), msg(200, "assistant", pad), usageRec(300, "r1", 10, 5)])
    });
    const r1 = await step(fs, path);
    fs.resetReads();
    const tail = jsonl([msg(400, "user", "Hi"), msg(500, "assistant", "Yo"), usageRec(600, "r2", 20, 6)]);
    fs.append(path, tail);
    const inc = unwrap(
      await loadTranscriptIncremental(fs.platform, { agent: "codex", path }, { providers, from: r1.update.cursor })
    );
    expect(inc.kind).toBe("append");
    expect(fs.bytesRead()).toBeLessThanOrEqual(256 + 64 + encoder.encode(tail).byteLength);
    expect(fs.bytesRead()).toBeLessThan(fs.bytes(path).byteLength / 4);
  });

  it("preserves turn_context model and thread_settings serviceTier across appends", async () => {
    const path = rollout("settings");
    const fs = createMutableSessionFs({
      [path]: jsonl([
        meta(0, "cx-s"),
        turnCtx(100, "gpt-a"),
        msg(200, "user", "Hi"),
        msg(300, "assistant", "Lo"),
        usageRec(400, "r1", 10, 5)
      ])
    });
    const r1 = await step(fs, path);
    fs.append(
      path,
      jsonl([
        turnCtx(500, "gpt-b"),
        tier(600, "priority"),
        msg(700, "user", "Fast"),
        msg(800, "assistant", "Zoom"),
        usageRec(900, "r2", 20, 6)
      ])
    );
    const r2 = await step(fs, path, r1);
    expect(r2.update.kind).toBe("append");
    expect(r2.transcript.events.filter((e) => e.kind === "request")[1]?.payload).toMatchObject({
      model: "gpt-b",
      pricingMultiplier: 2
    });
    fs.append(
      path,
      jsonl([tier(1000), msg(1100, "user", "Std"), msg(1200, "assistant", "Ok"), usageRec(1300, "r3", 30, 7)])
    );
    const r3 = await step(fs, path, r2);
    expect(r3.update.kind).toBe("append");
    const req3 = r3.transcript.events.filter((e) => e.kind === "request")[2];
    expect(req3?.payload.model).toBe("gpt-b");
    expect(req3?.payload.pricingMultiplier).toBeUndefined();
  });

  it("resets on mid-turn token_count split, turn_aborted, compaction, and timeless-to-timed transitions", async () => {
    const mid = rollout("midturn");
    const fs = createMutableSessionFs({
      [mid]: jsonl([meta(0, "cx-m"), turnCtx(100, "gpt-tc"), msg(200, "user", "Ask"), msg(300, "assistant", "Ans")])
    });
    const m1 = await step(fs, mid);
    fs.append(mid, jsonl([tokenCount(400, 10, 5, 10)]));
    const m2 = await step(fs, mid, m1);
    expect(m2.update.kind).toBe("reset");
    fs.append(mid, jsonl([msg(500, "user", "Next"), msg(600, "assistant", "Done"), tokenCount(700, 12, 4, 22)]));
    expect((await step(fs, mid, m2)).update.kind).toBe("append");

    const abort = rollout("abort");
    fs.set(
      abort,
      jsonl([meta(0, "cx-a"), msg(100, "user", "Go"), rec(200, "response_item", { type: "reasoning", summary: [] })])
    );
    const a1 = await step(fs, abort);
    fs.append(abort, jsonl([rec(300, "event_msg", { type: "turn_aborted", turn_id: "t1" })]));
    const a2 = await step(fs, abort, a1);
    expect(a2.update.kind).toBe("reset");
    expect(a2.transcript.events.map((e) => [e.kind, e.payload.finishReason])).toEqual([
      ["user", undefined],
      ["request", "interrupted"],
      ["reasoning", undefined]
    ]);

    const compact = rollout("compact");
    fs.set(
      compact,
      jsonl([
        meta(0, "cx-c"),
        msg(100, "user", "Drop", "m1"),
        msg(200, "assistant", "Keep", "m2"),
        usageRec(300, "r1", 50, 10)
      ])
    );
    const c1 = await step(fs, compact);
    const history = [
      { type: "message", id: "m2", role: "assistant", content: [{ type: "output_text", text: "Keep" }] }
    ];
    fs.append(
      compact,
      jsonl([
        rec(400, "compacted", {
          message: "sum",
          latest_token_usage_record: { usage: { input_tokens: 4500 } },
          replacement_history: history
        })
      ])
    );
    const c2 = await step(fs, compact, c1);
    expect(c2.update.kind).toBe("reset");
    expect(c2.transcript.events.find((e) => e.id === "m1")?.shadowedBy).toBe("L5");
    expect(c2.transcript.events.find((e) => e.id === "m2")?.shadowedBy).toBeUndefined();
    expect(c2.transcript.capabilities).toContain("compactionTokens");

    const tl = rollout("timeless");
    fs.set(
      tl,
      jsonl([
        { type: "session_meta", payload: { id: "cx-tl" } },
        {
          type: "response_item",
          payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] }
        }
      ])
    );
    const t1 = await step(fs, tl);
    expect(t1.transcript.events[0]?.ts).toBe(1);
    fs.append(tl, jsonl([msg(5000, "assistant", "Timed")]));
    const t2 = await step(fs, tl, t1);
    expect(t2.update.kind).toBe("reset");
    expect(t2.transcript.events[0]?.ts).toBe(Date.parse(at(5000)));
  });

  it("handles torn trailing lines, same-size tail overwrites, and unterminated valid JSON edits", async () => {
    const head = jsonl([meta(0, "cx-t"), msg(100, "user", "First")]);
    const reply = JSON.stringify(msg(200, "assistant", "Reply"));
    const torn = rollout("torn");
    const fs = createMutableSessionFs({ [torn]: head + reply.slice(0, 28) });
    const t1 = await step(fs, torn);
    expect(t1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);
    fs.append(torn, reply.slice(28) + "\n");
    const t2 = await step(fs, torn, t1);
    expect(t2.update.kind).toBe("append");
    expect(t2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);

    const sameSize = rollout("same-size");
    const validLine = `${reply}\n`;
    fs.set(sameSize, head + "{".repeat(encoder.encode(validLine).byteLength));
    const s1 = await step(fs, sameSize);
    fs.set(sameSize, head + validLine);
    const s2 = await step(fs, sameSize, s1);
    expect(s2.update.kind).toBe("append");
    expect(s2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);

    const noNl = rollout("nonl");
    fs.set(noNl, `${JSON.stringify(meta(0, "cx-n"))}\n${JSON.stringify(msg(100, "user", "First"))}`);
    const n1 = await step(fs, noNl);
    fs.append(noNl, "   \n");
    expect((await step(fs, noNl, n1)).update.kind).toBe("reset");
  });

  it("resets on in-place prefix rewrite and settles fork replay boundaries before appending", async () => {
    const rw = rollout("rewrite");
    const base = jsonl([
      meta(0, "cx-rw"),
      msg(100, "user", "a".repeat(400)),
      msg(200, "assistant", "ok"),
      usageRec(300, "r1", 5, 5)
    ]);
    const fs = createMutableSessionFs({ [rw]: base });
    const r1 = await step(fs, rw);
    fs.set(rw, base.replace("cx-rw", "cx-XX"));
    expect((await step(fs, rw, r1)).update.kind).toBe("reset");

    const fork = rollout("fork");
    const lines = decoder.decode(fixtureTree["/fx/conformance/rollout-fork.jsonl"]!).split("\n").filter(Boolean);
    fs.set(fork, lines.slice(0, 6).join("\n") + "\n");
    let state = await step(fs, fork);
    for (let end = 7; end <= lines.length; end += 1) {
      fs.set(fork, lines.slice(0, end).join("\n") + "\n");
      state = await step(fs, fork, state);
    }
    expect(state.update.kind).toBe("append");
  });

  it("links subagent spawn calls immutably and retains toolSchemas after tools clear", async () => {
    const sub = rollout("subagent");
    const fs = createMutableSessionFs({
      [sub]: jsonl([
        meta(0, "cx-sub"),
        msg(50, "user", "Delegate"),
        rec(100, "response_item", { type: "function_call", name: "spawn_agent", call_id: "c-spawn" })
      ])
    });
    const r1 = await step(fs, sub);
    const act = {
      type: "SubAgentActivity",
      id: "sa-1",
      agent_thread_id: "child-1",
      agent_path: "/root/scout",
      kind: "started"
    };
    fs.append(sub, jsonl([rec(200, "event_msg", { type: "item_completed", item: act })]));
    const r2 = await step(fs, sub, r1);
    const priorChildLane = r2.transcript.agents[1]!;
    fs.append(
      sub,
      jsonl([
        rec(300, "response_item", {
          type: "function_call_output",
          call_id: "c-spawn",
          output: '{"task_name":"/root/scout"}'
        })
      ])
    );
    const r3 = await step(fs, sub, r2);
    expect(r3.update.kind).toBe("append");
    expect(r3.transcript.agents).toEqual([{ id: "main" }, { id: "child-1", parentId: "main", spawnEventId: "L3" }]);
    expect(priorChildLane.spawnEventId).toBeUndefined();

    const tools = rollout("tools");
    const toolList = [{ type: "function", name: "shell", description: "Run shell" }];
    fs.set(
      tools,
      jsonl([meta(0, "cx-tools"), rec(100, "response_item", { type: "additional_tools", tools: toolList })])
    );
    const tr1 = await step(fs, tools);
    fs.append(tools, jsonl([rec(200, "response_item", { type: "additional_tools" })]));
    const tr2 = await step(fs, tools, tr1);
    expect(tr2.update.kind).toBe("append");
    expect(tr2.transcript.session.tools).toBeUndefined();
    expect(tr2.transcript.capabilities).toContain("toolSchemas");

    // Concurrent truncation between stat and read falls back to full read with monotonic onProgress.
    const path = rollout("race");
    const bytes = encoder.encode(jsonl([meta(0, "cx-race"), msg(100, "user", "hi")]));
    let reads = 0;
    const racing: SessionPlatform = {
      fs: {
        stat: async (p) =>
          p === path
            ? { kind: "file", size: reads === 0 ? bytes.byteLength + 20 : bytes.byteLength, mtimeMs: 1 }
            : undefined,
        list: async () => [],
        async *read(p, range) {
          if (p !== path) {
            throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
          }
          reads += 1;
          yield bytes.subarray(range?.start ?? 0, Math.min(range?.end ?? bytes.byteLength, bytes.byteLength));
        }
      }
    };
    const progress: number[] = [];
    const raced = await loadTranscriptIncremental(
      racing,
      { agent: "codex", path },
      { providers, onProgress: (b) => progress.push(b) }
    );
    expect(raced.ok && raced.value.kind === "reset").toBe(true);
    expect(reads).toBe(2);
    expect(progress.every((v, i) => i === 0 || v >= progress[i - 1]!)).toBe(true);
  });
});
