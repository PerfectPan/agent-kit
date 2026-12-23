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
const enc = new TextEncoder();
const dec = new TextDecoder();
const at = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
const jsonl = (...recs: unknown[]) => recs.map((r) => JSON.stringify(r)).join("\n") + "\n";
const rollout = (n: string) => `/fake-home/.codex/sessions/rollout-${n}.jsonl`;
const unwrap = <T>(r: Result<T, unknown>): T => {
  if (!r.ok) {
    throw new Error(`unexpected failure: ${JSON.stringify(r.error)}`);
  }
  return r.value;
};

type Step = { update: TranscriptUpdate; transcript: Transcript };
const loadInc = (platform: SessionPlatform, path: string, from?: TranscriptCursor) =>
  loadTranscriptIncremental(platform, { agent: "codex", path }, from ? { providers, from } : { providers });
async function step(fs: MutableSessionFs, path: string, prev?: Step): Promise<Step> {
  const update = unwrap(await loadInc(fs.platform, path, prev?.update.cursor));
  const transcript = applyTranscriptUpdate(prev?.transcript, update);
  expect(transcript).toEqual(unwrap(await loadTranscript(fs.platform, { agent: "codex", path }, { providers })));
  return { update, transcript };
}
const add = (fs: MutableSessionFs, p: string, prev: Step, ...recs: unknown[]) => (
  fs.append(p, jsonl(...recs)),
  step(fs, p, prev)
);
const rec = (ms: number, type: string, payload: Record<string, unknown>) => ({ timestamp: at(ms), type, payload });
const meta = (ms: number, id: string) =>
  rec(ms, "session_meta", { id, cli_version: "0.1.0", cwd: "/work/app", base_instructions: { text: "Be brief." } });
const msg = (ms: number, role: "user" | "assistant", text: string, id?: string) =>
  rec(ms, "response_item", {
    type: "message",
    id,
    role,
    content: [{ type: role === "user" ? "input_text" : "output_text", text }]
  });
const u = (i: number, o: number) => ({ input_tokens: i, output_tokens: o, total_tokens: i + o });
const ur = (ms: number, response_id: string, i: number, o: number) =>
  rec(ms, "token_usage_record", { response_id, usage: u(i, o) });
const tc = (ms: number, i: number, o: number, tot = i) =>
  rec(ms, "event_msg", { type: "token_count", info: { last_token_usage: u(i, o), total_token_usage: u(tot, o) } });
const ctx = (ms: number, model: string) => rec(ms, "turn_context", { model });
const tier = (ms: number, s?: string) =>
  rec(ms, "event_msg", { type: "thread_settings_applied", thread_settings: s ? { service_tier: s } : {} });
const fixtureTree = await readTree(fileURLToPath(new URL("fixtures/sessions", import.meta.url)), "/fx");
const reqs = (s: Step) => s.transcript.events.filter((e) => e.kind === "request");
const invalid = (s: Step) => s.transcript.skipped.some((k) => k.reason === "invalid-json");

describe("codexSessionAdapter.loadIncremental", () => {
  it("appends tails with bounded reads, handles idle reads, and resets on retroactive task_complete", async () => {
    const p = rollout("tail");
    const pad = "x".repeat(4000);
    const seed = jsonl(
      meta(0, "cx-t"),
      ctx(100, "gpt-5"),
      msg(200, "user", pad),
      msg(300, "assistant", pad),
      ur(400, "r1", 100, 10)
    );
    const fs = createMutableSessionFs({ [p]: seed });
    const r1 = await step(fs, p);
    expect(r1.update.kind).toBe("reset");

    fs.resetReads();
    const tail = jsonl(msg(1000, "user", "T2"), msg(1100, "assistant", "A2"), ur(1200, "r2", 120, 20));
    fs.append(p, tail);
    const inc = unwrap(await loadInc(fs.platform, p, r1.update.cursor));
    expect(inc.kind).toBe("append");
    expect(fs.bytesRead()).toBeLessThanOrEqual(320 + enc.encode(tail).byteLength);
    expect(fs.bytesRead()).toBeLessThan(fs.bytes(p).byteLength / 4);
    const r2: Step = { update: inc, transcript: applyTranscriptUpdate(r1.transcript, inc) };
    expect(r2.transcript).toEqual(
      unwrap(await loadTranscript(fs.platform, { agent: "codex", path: p }, { providers }))
    );
    expect(inc.kind === "append" ? inc.events.map((e) => e.kind) : []).toEqual(["user", "request", "assistant"]);

    const r3 = await add(fs, p, r2, msg(2000, "user", "T3"), msg(2100, "assistant", "A3"), ur(2200, "r3", 140, 30));
    expect(r3.update.kind).toBe("append");
    fs.resetReads();
    const idle = unwrap(await loadInc(fs.platform, p, r3.update.cursor));
    expect(idle.kind === "append" ? idle.events : undefined).toEqual([]);
    expect(fs.bytesRead()).toBeLessThanOrEqual(320);

    // Trailing task_complete emits turn_duration after r3, so a later request retroactively tags it.
    const r4 = await add(
      fs,
      p,
      { update: idle, transcript: applyTranscriptUpdate(r3.transcript, idle) },
      rec(2300, "event_msg", { type: "task_complete", duration_ms: 300 })
    );
    expect(r4.update.kind).toBe("append");
    expect(
      (await add(fs, p, r4, msg(3000, "user", "T4"), msg(3100, "assistant", "A4"), ur(3200, "r4", 160, 40))).update.kind
    ).toBe("reset");
  });

  it("preserves turn_context model and thread_settings serviceTier across appends", async () => {
    const p = rollout("settings");
    const fs = createMutableSessionFs({
      [p]: jsonl(
        meta(0, "cx-s"),
        ctx(100, "gpt-a"),
        msg(200, "user", "Hi"),
        msg(300, "assistant", "Lo"),
        ur(400, "r1", 10, 5)
      )
    });
    const r2 = await add(
      fs,
      p,
      await step(fs, p),
      ctx(500, "gpt-b"),
      tier(600, "priority"),
      msg(700, "user", "F"),
      msg(800, "assistant", "Z"),
      ur(900, "r2", 20, 6)
    );
    expect(r2.update.kind).toBe("append");
    expect(reqs(r2)[1]?.payload).toMatchObject({ model: "gpt-b", pricingMultiplier: 2 });
    const r3 = await add(
      fs,
      p,
      r2,
      tier(1000),
      msg(1100, "user", "S"),
      msg(1200, "assistant", "O"),
      ur(1300, "r3", 30, 7)
    );
    expect(r3.update.kind).toBe("append");
    expect(reqs(r3)[2]?.payload.model).toBe("gpt-b");
    expect(reqs(r3)[2]?.payload.pricingMultiplier).toBeUndefined();
  });

  it("resets on mid-turn token_count split, turn_aborted, compaction, and timeless-to-timed transitions", async () => {
    const mid = rollout("midturn");
    const fs = createMutableSessionFs({
      [mid]: jsonl(meta(0, "cx-m"), ctx(100, "gpt-tc"), msg(200, "user", "A"), msg(300, "assistant", "B"))
    });
    const m2 = await add(fs, mid, await step(fs, mid), tc(400, 10, 5, 10));
    expect(m2.update.kind).toBe("reset");
    expect(
      (await add(fs, mid, m2, msg(500, "user", "N"), msg(600, "assistant", "D"), tc(700, 12, 4, 22))).update.kind
    ).toBe("append");

    const abort = rollout("abort");
    fs.set(
      abort,
      jsonl(meta(0, "cx-a"), msg(100, "user", "G"), rec(200, "response_item", { type: "reasoning", summary: [] }))
    );
    const a2 = await add(
      fs,
      abort,
      await step(fs, abort),
      rec(300, "event_msg", { type: "turn_aborted", turn_id: "t1" })
    );
    expect(a2.update.kind).toBe("reset");
    expect(a2.transcript.events.map((e) => [e.kind, e.payload.finishReason])).toEqual([
      ["user", undefined],
      ["request", "interrupted"],
      ["reasoning", undefined]
    ]);

    const compact = rollout("compact");
    fs.set(
      compact,
      jsonl(meta(0, "cx-c"), msg(100, "user", "D", "m1"), msg(200, "assistant", "K", "m2"), ur(300, "r1", 50, 10))
    );
    const hist = [{ type: "message", id: "m2", role: "assistant", content: [{ type: "output_text", text: "K" }] }];
    const cRec = {
      message: "sum",
      latest_token_usage_record: { usage: { input_tokens: 4500 } },
      replacement_history: hist
    };
    const c2 = await add(fs, compact, await step(fs, compact), rec(400, "compacted", cRec));
    expect(c2.update.kind).toBe("reset");
    expect(c2.transcript.events.find((e) => e.id === "m1")?.shadowedBy).toBe("L5");
    expect(c2.transcript.events.find((e) => e.id === "m2")?.shadowedBy).toBeUndefined();
    expect(c2.transcript.capabilities).toContain("compactionTokens");

    const tl = rollout("timeless");
    fs.set(
      tl,
      '{"type":"session_meta","payload":{"id":"cx-tl"}}\n{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Hi"}]}}\n'
    );
    const t1 = await step(fs, tl);
    expect(t1.transcript.events[0]?.ts).toBe(1);
    const t2 = await add(fs, tl, t1, msg(5000, "assistant", "Timed"));
    expect(t2.update.kind).toBe("reset");
    expect(t2.transcript.events[0]?.ts).toBe(Date.parse(at(5000)));
  });

  it("handles torn tails, same-size overwrites, unterminated edits, prefix rewrites, and fork replay boundaries", async () => {
    const head = jsonl(meta(0, "cx-t"), msg(100, "user", "First"));
    const reply = JSON.stringify(msg(200, "assistant", "Reply"));
    const torn = rollout("torn");
    const fs = createMutableSessionFs({ [torn]: head + reply.slice(0, 28) });
    const t1 = await step(fs, torn);
    expect(invalid(t1)).toBe(true);
    fs.append(torn, reply.slice(28) + "\n");
    const t2 = await step(fs, torn, t1);
    expect([t2.update.kind, invalid(t2)]).toEqual(["append", false]);

    const same = rollout("same-size");
    fs.set(same, head + "{".repeat(enc.encode(`${reply}\n`).byteLength));
    const s1 = await step(fs, same);
    fs.set(same, head + `${reply}\n`);
    const s2 = await step(fs, same, s1);
    expect([s2.update.kind, invalid(s2)]).toEqual(["append", false]);

    const noNl = rollout("nonl");
    fs.set(noNl, `${JSON.stringify(meta(0, "cx-n"))}\n${JSON.stringify(msg(100, "user", "First"))}`);
    const n1 = await step(fs, noNl);
    fs.append(noNl, "   \n");
    expect((await step(fs, noNl, n1)).update.kind).toBe("reset");

    const rw = rollout("rewrite");
    const base = jsonl(
      meta(0, "cx-rw"),
      msg(100, "user", "a".repeat(400)),
      msg(200, "assistant", "ok"),
      ur(300, "r1", 5, 5)
    );
    fs.set(rw, base);
    const r1 = await step(fs, rw);
    fs.set(rw, base.replace("cx-rw", "cx-XX"));
    expect((await step(fs, rw, r1)).update.kind).toBe("reset");

    const fork = rollout("fork");
    const lines = dec.decode(fixtureTree["/fx/conformance/rollout-fork.jsonl"]!).split("\n").filter(Boolean);
    fs.set(fork, lines.slice(0, 6).join("\n") + "\n");
    let state = await step(fs, fork);
    for (let end = 7; end <= lines.length; end += 1) {
      fs.set(fork, lines.slice(0, end).join("\n") + "\n");
      state = await step(fs, fork, state);
    }
    expect(state.update.kind).toBe("append");
  });

  it("links spawns immutably, retains toolSchemas, and keeps onProgress monotonic under concurrent truncation", async () => {
    const sub = rollout("subagent");
    const call = rec(100, "response_item", { type: "function_call", name: "spawn_agent", call_id: "c-spawn" });
    const fs = createMutableSessionFs({ [sub]: jsonl(meta(0, "cx-sub"), msg(50, "user", "Delegate"), call) });
    const act = {
      type: "SubAgentActivity",
      id: "sa-1",
      agent_thread_id: "child-1",
      agent_path: "/root/scout",
      kind: "started"
    };
    const r2 = await add(fs, sub, await step(fs, sub), rec(200, "event_msg", { type: "item_completed", item: act }));
    const prior = r2.transcript.agents[1]!;
    const out = { type: "function_call_output", call_id: "c-spawn", output: '{"task_name":"/root/scout"}' };
    const r3 = await add(fs, sub, r2, rec(300, "response_item", out));
    expect(r3.update.kind).toBe("append");
    expect(r3.transcript.agents).toEqual([{ id: "main" }, { id: "child-1", parentId: "main", spawnEventId: "L3" }]);
    expect(prior.spawnEventId).toBeUndefined();

    const tools = rollout("tools");
    const def = { type: "function", name: "shell", description: "Run shell" };
    fs.set(tools, jsonl(meta(0, "cx-tools"), rec(100, "response_item", { type: "additional_tools", tools: [def] })));
    const tr2 = await add(fs, tools, await step(fs, tools), rec(200, "response_item", { type: "additional_tools" }));
    expect(tr2.update.kind).toBe("append");
    expect(tr2.transcript.session.tools).toBeUndefined();
    expect(tr2.transcript.capabilities).toContain("toolSchemas");

    const p = rollout("race");
    const bytes = enc.encode(jsonl(meta(0, "cx-race"), msg(100, "user", "hi")));
    let reads = 0;
    const racing: SessionPlatform = {
      fs: {
        stat: async (f) =>
          f === p
            ? { kind: "file", size: reads === 0 ? bytes.byteLength + 20 : bytes.byteLength, mtimeMs: 1 }
            : undefined,
        list: async () => [],
        async *read(f, range) {
          if (f !== p) {
            throw Object.assign(new Error(`ENOENT: ${f}`), { code: "ENOENT" });
          }
          reads += 1;
          yield bytes.subarray(range?.start ?? 0, Math.min(range?.end ?? bytes.byteLength, bytes.byteLength));
        }
      }
    };
    const progress: number[] = [];
    const raced = await loadTranscriptIncremental(
      racing,
      { agent: "codex", path: p },
      { providers, onProgress: (b) => progress.push(b) }
    );
    expect(raced.ok && raced.value.kind === "reset").toBe(true);
    expect(reads).toBe(2);
    expect(progress.every((v, i) => i === 0 || v >= progress[i - 1]!)).toBe(true);
  });
});
