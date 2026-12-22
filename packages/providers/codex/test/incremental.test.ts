import { fileURLToPath } from "node:url";

import type { Result } from "@rivus/agent-kit-catalog/public";
import {
  applyTranscriptUpdate,
  loadTranscript,
  loadTranscriptIncremental,
  type Transcript,
  type TranscriptCursor,
  type TranscriptUpdate
} from "@rivus/agent-kit-sessions/public";
import type { SessionPlatform } from "@rivus/agent-kit-sessions/spi";
import { describe, expect, it } from "vite-plus/test";

import { readTree } from "../../../testing/test/support.js";
import { codex } from "../src/identity.js";
import { codexSessionAdapter } from "../src/sessions.js";

const providers = { sessions: { codex: codexSessionAdapter }, identity: { codex } };
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const at = (ms: number): string => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
const jsonl = (records: readonly unknown[]): string =>
  records.map((record) => JSON.stringify(record)).join("\n") + "\n";

function unwrap<T>(result: Result<T, unknown>): T {
  if (!result.ok) {
    throw new Error(`unexpected failure: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

interface MutableFilePlatform {
  readonly platform: SessionPlatform;
  bytesRead: number;
  readCalls: number;
  resetCounts(): void;
  setContent(content: string | Uint8Array): void;
  replaceFile(content: string | Uint8Array): void;
  remove(): void;
}

function createMutablePlatform(path: string, initial: string | Uint8Array): MutableFilePlatform {
  let content = typeof initial === "string" ? encoder.encode(initial) : initial.slice();
  let exists = true;
  let ino = 1n;
  let birthtimeNs = 1_000_000n;
  let mtimeMs = 1;

  type SessionFileStat = NonNullable<Awaited<ReturnType<SessionPlatform["fs"]["stat"]>>>;
  type SessionFileIdentity = NonNullable<SessionFileStat["identity"]>;
  const identity = (): SessionFileIdentity => ({ dev: 1n, ino, birthtimeNs });
  const statOf = (): SessionFileStat => ({
    kind: "file",
    size: content.byteLength,
    mtimeMs,
    identity: identity()
  });

  const controller: MutableFilePlatform = {
    bytesRead: 0,
    readCalls: 0,
    resetCounts() {
      controller.bytesRead = 0;
      controller.readCalls = 0;
    },
    setContent(next) {
      content = typeof next === "string" ? encoder.encode(next) : next.slice();
      exists = true;
      mtimeMs += 1;
    },
    replaceFile(next) {
      content = typeof next === "string" ? encoder.encode(next) : next.slice();
      exists = true;
      ino += 1n;
      birthtimeNs += 1_000_000n;
      mtimeMs += 1;
    },
    remove() {
      exists = false;
    },
    platform: {
      fs: {
        async stat(target) {
          if (!exists || target !== path) {
            return undefined;
          }
          return statOf();
        },
        async list() {
          return [];
        },
        async *read(target, range) {
          if (!exists || target !== path) {
            throw Object.assign(new Error(`ENOENT: no such file ${target}`), { code: "ENOENT", path: target });
          }
          controller.readCalls += 1;
          const start = range?.start ?? 0;
          const end = range?.end === undefined ? content.byteLength : Math.min(range.end, content.byteLength);
          const slice = content.subarray(start, end);
          controller.bytesRead += slice.byteLength;
          if (slice.byteLength > 0) {
            yield slice;
          }
        }
      }
    }
  };
  return controller;
}

async function stepAndAssertEqual(
  mutable: MutableFilePlatform,
  path: string,
  current: Transcript | undefined,
  cursor: TranscriptCursor | undefined
): Promise<{ update: TranscriptUpdate; transcript: Transcript }> {
  const update = unwrap(
    await loadTranscriptIncremental(
      mutable.platform,
      { agent: "codex", path },
      cursor === undefined ? { providers } : { providers, from: cursor }
    )
  );
  const folded = applyTranscriptUpdate(current, update);
  const fresh = unwrap(await loadTranscript(mutable.platform, { agent: "codex", path }, { providers }));
  expect(folded).toEqual(fresh);
  return { update, transcript: folded };
}

function userMsg(ms: number, text: string, id?: string): Record<string, unknown> {
  return {
    timestamp: at(ms),
    type: "response_item",
    payload: {
      type: "message",
      ...(id ? { id } : {}),
      role: "user",
      content: [{ type: "input_text", text }]
    }
  };
}

function assistantMsg(ms: number, text: string, id?: string): Record<string, unknown> {
  return {
    timestamp: at(ms),
    type: "response_item",
    payload: {
      type: "message",
      ...(id ? { id } : {}),
      role: "assistant",
      content: [{ type: "output_text", text }]
    }
  };
}

function usageRec(ms: number, responseId: string, input: number, output: number): Record<string, unknown> {
  return {
    timestamp: at(ms),
    type: "token_usage_record",
    payload: {
      response_id: responseId,
      usage: { input_tokens: input, output_tokens: output, total_tokens: input + output }
    }
  };
}

function tokenCount(ms: number, input: number, output: number, totalInput = input): Record<string, unknown> {
  return {
    timestamp: at(ms),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        last_token_usage: { input_tokens: input, output_tokens: output, total_tokens: input + output },
        total_token_usage: { input_tokens: totalInput, output_tokens: output, total_tokens: totalInput + output }
      }
    }
  };
}

function turnContext(ms: number, model: string, turnId?: string): Record<string, unknown> {
  return {
    timestamp: at(ms),
    type: "turn_context",
    payload: { model, ...(turnId ? { turn_id: turnId } : {}) }
  };
}

function threadSettings(ms: number, serviceTier?: string): Record<string, unknown> {
  return {
    timestamp: at(ms),
    type: "event_msg",
    payload: {
      type: "thread_settings_applied",
      thread_settings: serviceTier ? { service_tier: serviceTier } : {}
    }
  };
}

function meta(ms: number, id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timestamp: at(ms),
    type: "session_meta",
    payload: { id, cli_version: "0.1.0", cwd: "/work/app", base_instructions: { text: "Be brief." }, ...extra }
  };
}

const fixturesDir = fileURLToPath(new URL("fixtures/sessions", import.meta.url));
const fixtureTree = await readTree(fixturesDir, "/fx");

describe("codexSessionAdapter.loadIncremental", () => {
  it("appends complete multi-turn tails reading far fewer bytes than the full file", async () => {
    const path = "/u/me/.codex/sessions/rollout-tail.jsonl";
    const bigPadding = "x".repeat(4000);
    const step1 = jsonl([
      meta(0, "cx-tail"),
      turnContext(100, "gpt-5"),
      userMsg(200, `Turn 1 ${bigPadding}`),
      assistantMsg(300, `Reply 1 ${bigPadding}`),
      usageRec(400, "resp-1", 100, 10)
    ]);
    const mutable = createMutablePlatform(path, step1);

    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.update.kind).toBe("reset");

    const tail = jsonl([userMsg(1000, "Turn 2"), assistantMsg(1100, "Reply 2"), usageRec(1200, "resp-2", 120, 20)]);
    const full = step1 + tail;
    mutable.setContent(full);

    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("append");
    if (r2.update.kind === "append") {
      expect(r2.update.events.map((event) => event.kind)).toEqual(["user", "request", "assistant"]);
    }

    mutable.resetCounts();
    const tail3 = jsonl([userMsg(2000, "Turn 3"), assistantMsg(2100, "Reply 3"), usageRec(2200, "resp-3", 140, 30)]);
    const totalSize = encoder.encode(full + tail3).byteLength;
    const tail3Size = encoder.encode(tail3).byteLength;
    mutable.setContent(full + tail3);
    const incUpdate = unwrap(
      await loadTranscriptIncremental(mutable.platform, { agent: "codex", path }, { providers, from: r2.update.cursor })
    );
    expect(incUpdate.kind).toBe("append");
    // Prefix (<=256) + tail (<=64) + newly appended bytes << total file size.
    expect(mutable.bytesRead).toBeLessThanOrEqual(256 + 64 + tail3Size);
    expect(mutable.bytesRead).toBeLessThan(totalSize / 4);

    const folded3 = applyTranscriptUpdate(r2.transcript, incUpdate);
    const fresh3 = unwrap(await loadTranscript(mutable.platform, { agent: "codex", path }, { providers }));
    expect(folded3).toEqual(fresh3);

    // Trailing task_complete emits turn_duration after resp-3, so a later turn's request retroactively tags it.
    const withComplete =
      full +
      tail3 +
      jsonl([{ timestamp: at(2300), type: "event_msg", payload: { type: "task_complete", duration_ms: 300 } }]);
    mutable.setContent(withComplete);
    const r4 = await stepAndAssertEqual(mutable, path, folded3, incUpdate.cursor);
    expect(r4.update.kind).toBe("append");

    mutable.setContent(
      withComplete + jsonl([userMsg(3000, "Turn 4"), assistantMsg(3100, "Reply 4"), usageRec(3200, "resp-4", 160, 40)])
    );
    const r5 = await stepAndAssertEqual(mutable, path, r4.transcript, r4.update.cursor);
    expect(r5.update.kind).toBe("reset");
  });

  it("preserves turn_context model and thread_settings_applied serviceTier across appends", async () => {
    const path = "/u/me/.codex/sessions/rollout-settings.jsonl";
    const s1 = jsonl([
      meta(0, "cx-settings"),
      turnContext(100, "gpt-alpha"),
      userMsg(200, "Hi"),
      assistantMsg(300, "Hello"),
      usageRec(400, "r1", 10, 5)
    ]);
    const mutable = createMutablePlatform(path, s1);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.update.kind).toBe("reset");

    const s2 =
      s1 +
      jsonl([
        turnContext(500, "gpt-beta"),
        threadSettings(600, "priority"),
        userMsg(700, "Fast"),
        assistantMsg(800, "Zoom"),
        usageRec(900, "r2", 20, 6)
      ]);
    mutable.setContent(s2);
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("append");
    const req2 = r2.transcript.events.filter((e) => e.kind === "request")[1];
    expect(req2?.payload).toMatchObject({ model: "gpt-beta", pricingMultiplier: 2 });

    const s3 =
      s2 +
      jsonl([
        threadSettings(1000, undefined),
        userMsg(1100, "Standard"),
        assistantMsg(1200, "Okay"),
        usageRec(1300, "r3", 30, 7)
      ]);
    mutable.setContent(s3);
    const r3 = await stepAndAssertEqual(mutable, path, r2.transcript, r2.update.cursor);
    expect(r3.update.kind).toBe("append");
    const req3 = r3.transcript.events.filter((e) => e.kind === "request")[2];
    expect(req3?.payload.model).toBe("gpt-beta");
    expect(req3?.payload.pricingMultiplier).toBeUndefined();
  });

  it("resets on mid-turn split when token_count arrives after assistant, then resumes appending", async () => {
    const path = "/u/me/.codex/sessions/rollout-midturn.jsonl";
    const s1 = jsonl([
      meta(0, "cx-midturn"),
      turnContext(100, "gpt-tc"),
      userMsg(200, "Ask"),
      assistantMsg(300, "Answer")
    ]);
    const mutable = createMutablePlatform(path, s1);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.update.kind).toBe("reset");

    const s2 = s1 + jsonl([tokenCount(400, 10, 5, 10)]);
    mutable.setContent(s2);
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("reset");

    const s3 = s2 + jsonl([userMsg(500, "Next"), assistantMsg(600, "Done"), tokenCount(700, 12, 4, 22)]);
    mutable.setContent(s3);
    const r3 = await stepAndAssertEqual(mutable, path, r2.transcript, r2.update.cursor);
    expect(r3.update.kind).toBe("append");
  });

  it("resets when turn_aborted interrupts an earlier step's in-flight output", async () => {
    const path = "/u/me/.codex/sessions/rollout-abort.jsonl";
    const s1 = jsonl([
      meta(0, "cx-abort"),
      userMsg(100, "Go"),
      { timestamp: at(200), type: "response_item", payload: { type: "reasoning", summary: [] } }
    ]);
    const mutable = createMutablePlatform(path, s1);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.update.kind).toBe("reset");

    const s2 =
      s1 + jsonl([{ timestamp: at(300), type: "event_msg", payload: { type: "turn_aborted", turn_id: "t1" } }]);
    mutable.setContent(s2);
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("reset");
    expect(r2.transcript.events.map((e) => [e.kind, e.payload.finishReason])).toEqual([
      ["user", undefined],
      ["request", "interrupted"],
      ["reasoning", undefined]
    ]);
  });

  it("resets on compacted record and matches shadowedBy exactly", async () => {
    const path = "/u/me/.codex/sessions/rollout-compact.jsonl";
    const s1 = jsonl([
      meta(0, "cx-compact"),
      userMsg(100, "Forget me", "m1"),
      assistantMsg(200, "Keep me", "m2"),
      usageRec(300, "r1", 50, 10)
    ]);
    const mutable = createMutablePlatform(path, s1);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.update.kind).toBe("reset");

    const s2 =
      s1 +
      jsonl([
        {
          timestamp: at(400),
          type: "compacted",
          payload: {
            message: "summary",
            latest_token_usage_record: { usage: { input_tokens: 4500 } },
            replacement_history: [
              { type: "message", id: "m2", role: "assistant", content: [{ type: "output_text", text: "Keep me" }] }
            ]
          }
        }
      ]);
    mutable.setContent(s2);
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("reset");
    expect(r2.transcript.events.find((e) => e.id === "m1")?.shadowedBy).toBe("L5");
    expect(r2.transcript.events.find((e) => e.id === "m2")?.shadowedBy).toBeUndefined();
    expect(r2.transcript.capabilities).toContain("compactionTokens");
  });

  it("handles mid-write truncated invalid JSON line without reset when completed", async () => {
    const path = "/u/me/.codex/sessions/rollout-torn-json.jsonl";
    const head = jsonl([meta(0, "cx-torn"), userMsg(100, "First")]);
    const tornStart = JSON.stringify(assistantMsg(200, "Second reply"));
    const half = tornStart.slice(0, 28);
    const rest = tornStart.slice(28) + "\n";

    const mutable = createMutablePlatform(path, head + half);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.update.kind).toBe("reset");
    expect(r1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);

    mutable.setContent(head + half + rest);
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("append");
    expect(r2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);
    expect(r2.transcript.events.map((e) => e.kind)).toEqual(["user", "assistant"]);
  });

  it("handles valid JSON line missing trailing newline and keeps exact line numbers on append", async () => {
    const path = "/u/me/.codex/sessions/rollout-no-newline.jsonl";
    const noNl = JSON.stringify(meta(0, "cx-nonl")) + "\n" + JSON.stringify(userMsg(100, "First"));
    const mutable = createMutablePlatform(path, noNl);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.update.kind).toBe("reset");

    const appended = "\n" + JSON.stringify(assistantMsg(200, "Second")) + "\n";
    mutable.setContent(noNl + appended);
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("append");
    expect(r2.transcript.events.map((e) => e.id)).toEqual(["L2", "L3"]);
  });

  it("resets when non-newline bytes are appended onto an unterminated valid JSON line", async () => {
    const path = "/u/me/.codex/sessions/rollout-mutated-tail.jsonl";
    const noNl = JSON.stringify(meta(0, "cx-mut")) + "\n" + JSON.stringify(userMsg(100, "First"));
    const mutable = createMutablePlatform(path, noNl);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);

    mutable.setContent(noNl + "   " + "\n");
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("reset");
  });

  it("resets on truncation, inode replacement, and in-place prefix/tail rewrites", async () => {
    const path = "/u/me/.codex/sessions/rollout-rewrite.jsonl";
    const longText = "a".repeat(500);
    const s1 = jsonl([meta(0, "cx-rw"), userMsg(100, longText), assistantMsg(200, "ok"), usageRec(300, "r1", 5, 5)]);
    const mutable = createMutablePlatform(path, s1);

    // Truncation / shrink.
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    mutable.setContent(jsonl([meta(0, "cx-rw")]));
    const afterTrunc = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(afterTrunc.update.kind).toBe("reset");

    // Inode / identity replacement (even with larger content).
    mutable.replaceFile(s1 + jsonl([userMsg(400, "after replace")]));
    const afterReplace = await stepAndAssertEqual(mutable, path, afterTrunc.transcript, afterTrunc.update.cursor);
    expect(afterReplace.update.kind).toBe("reset");

    // In-place prefix rewrite (same size & identity).
    const base = s1;
    mutable.setContent(base);
    const rBase = await stepAndAssertEqual(mutable, path, afterReplace.transcript, afterReplace.update.cursor);
    const prefixEdited = base.replace("cx-rw", "cx-XX");
    expect(prefixEdited.length).toBe(base.length);
    mutable.setContent(prefixEdited);
    const afterPrefix = await stepAndAssertEqual(mutable, path, rBase.transcript, rBase.update.cursor);
    expect(afterPrefix.update.kind).toBe("reset");

    // In-place tail rewrite within the last 64 bytes (same size & identity).
    const tailEdited = prefixEdited.replace('"total_tokens":10', '"total_tokens":99');
    expect(tailEdited.length).toBe(prefixEdited.length);
    mutable.setContent(tailEdited);
    const afterTail = await stepAndAssertEqual(mutable, path, afterPrefix.transcript, afterPrefix.update.cursor);
    expect(afterTail.update.kind).toBe("reset");
  });

  it("handles fork rollout replay settling with exact equivalence", async () => {
    const path = "/u/me/.codex/sessions/rollout-fork.jsonl";
    const forkText = decoder.decode(fixtureTree["/fx/conformance/rollout-fork.jsonl"]!);
    const lines = forkText.split("\n").filter((line) => line.length > 0);
    const mutable = createMutablePlatform(path, lines.slice(0, 6).join("\n") + "\n");

    let state = await stepAndAssertEqual(mutable, path, undefined, undefined);
    for (let end = 7; end <= lines.length; end += 1) {
      mutable.setContent(lines.slice(0, end).join("\n") + "\n");
      state = await stepAndAssertEqual(mutable, path, state.transcript, state.update.cursor);
    }
    expect(state.update.kind).toBe("append");
  });

  it("links subagent spawn_agent and SubAgentActivity across incremental appends without mutating prior snapshots", async () => {
    const path = "/u/me/.codex/sessions/rollout-subagent.jsonl";
    const s1 = jsonl([
      meta(0, "cx-sub"),
      userMsg(50, "Delegate this task to a scout subagent please"),
      {
        timestamp: at(100),
        type: "response_item",
        payload: { type: "function_call", name: "spawn_agent", call_id: "c-spawn" }
      }
    ]);
    const mutable = createMutablePlatform(path, s1);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.transcript.agents).toEqual([{ id: "main" }]);

    const s2 =
      s1 +
      jsonl([
        {
          timestamp: at(200),
          type: "event_msg",
          payload: {
            type: "item_completed",
            item: {
              type: "SubAgentActivity",
              id: "sub-act-1",
              agent_thread_id: "child-1",
              agent_path: "/root/scout",
              kind: "started"
            }
          }
        }
      ]);
    mutable.setContent(s2);
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("append");
    expect(r2.transcript.agents).toEqual([{ id: "main" }, { id: "child-1", parentId: "main" }]);
    const priorChildLane = r2.transcript.agents[1]!;

    const s3 =
      s2 +
      jsonl([
        {
          timestamp: at(300),
          type: "response_item",
          payload: { type: "function_call_output", call_id: "c-spawn", output: '{"task_name":"/root/scout"}' }
        }
      ]);
    mutable.setContent(s3);
    const r3 = await stepAndAssertEqual(mutable, path, r2.transcript, r2.update.cursor);
    expect(r3.update.kind).toBe("append");
    expect(r3.transcript.agents).toEqual([{ id: "main" }, { id: "child-1", parentId: "main", spawnEventId: "L3" }]);
    // Earlier snapshot's lane object must remain unmutated.
    expect(priorChildLane.spawnEventId).toBeUndefined();
  });

  it("performs a zero-data-read no-op append when file size is unchanged", async () => {
    const path = "/u/me/.codex/sessions/rollout-noop.jsonl";
    const content = jsonl([
      meta(0, "cx-noop"),
      userMsg(100, "z".repeat(1000)),
      assistantMsg(200, "ok"),
      usageRec(300, "r1", 3, 4)
    ]);
    const mutable = createMutablePlatform(path, content);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);

    mutable.resetCounts();
    const r2 = unwrap(
      await loadTranscriptIncremental(mutable.platform, { agent: "codex", path }, { providers, from: r1.update.cursor })
    );
    expect(r2.kind).toBe("append");
    if (r2.kind === "append") {
      expect(r2.events).toEqual([]);
    }
    expect(mutable.bytesRead).toBeLessThanOrEqual(256 + 64);
    expect(applyTranscriptUpdate(r1.transcript, r2)).toEqual(r1.transcript);
  });

  it("resets when a timeless rollout receives its first timestamped record", async () => {
    const path = "/u/me/.codex/sessions/rollout-timeless.jsonl";
    const s1 = jsonl([
      { type: "session_meta", payload: { id: "cx-tl" } },
      {
        type: "response_item",
        payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] }
      }
    ]);
    const mutable = createMutablePlatform(path, s1);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.transcript.events[0]?.ts).toBe(1);

    const s2 = s1 + jsonl([assistantMsg(5000, "Now timed")]);
    mutable.setContent(s2);
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("reset");
    expect(r2.transcript.events[0]?.ts).toBe(Date.parse(at(5000)));
  });

  it("keeps toolSchemas capability when a later prompt snapshot omits tools", async () => {
    const path = "/u/me/.codex/sessions/rollout-tools.jsonl";
    const s1 = jsonl([
      meta(0, "cx-tools"),
      {
        timestamp: at(100),
        type: "response_item",
        payload: {
          type: "additional_tools",
          tools: [{ type: "function", name: "shell", description: "Execute shell commands in the workspace" }]
        }
      }
    ]);
    const mutable = createMutablePlatform(path, s1);
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.transcript.session.tools).toHaveLength(1);
    expect(r1.transcript.capabilities).toContain("toolSchemas");

    const s2 = s1 + jsonl([{ timestamp: at(200), type: "response_item", payload: { type: "additional_tools" } }]);
    mutable.setContent(s2);
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("append");
    expect(r2.transcript.session.tools).toBeUndefined();
    expect(r2.transcript.capabilities).toContain("toolSchemas");
  });

  it("returns SessionNotFound when the file is deleted after an initial read", async () => {
    const path = "/u/me/.codex/sessions/rollout-gone.jsonl";
    const mutable = createMutablePlatform(path, jsonl([meta(0, "cx-gone"), userMsg(100, "Hi")]));
    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);

    mutable.remove();
    const res = await loadTranscriptIncremental(
      mutable.platform,
      { agent: "codex", path },
      { providers, from: r1.update.cursor }
    );
    expect(res).toEqual({ ok: false, error: { _tag: "SessionNotFound", path } });
  });

  it("does not mutate the previous adapter state token when a step resets or errors", async () => {
    const path = "/u/me/.codex/sessions/rollout-immutable.jsonl";
    const s1 = jsonl([
      meta(0, "cx-imm"),
      userMsg(100, "First"),
      assistantMsg(200, "Reply"),
      usageRec(300, "r1", 10, 5)
    ]);
    const mutable = createMutablePlatform(path, s1);
    const ref = { agent: "codex" as const, path };
    const r1 = unwrap(await codexSessionAdapter.loadIncremental!(mutable.platform, ref));
    expect(r1.kind).toBe("reset");

    // Trigger UnknownFormatGeneration using r1.state.
    mutable.setContent(s1 + jsonl([{ bogus: true }]));
    const bad = await codexSessionAdapter.loadIncremental!(mutable.platform, ref, { state: r1.state });
    expect(bad.ok).toBe(false);

    // Reusing r1.state after reverting to a valid tail append still succeeds with exact equivalence.
    const s2 = s1 + jsonl([userMsg(400, "Second"), assistantMsg(500, "Reply 2"), usageRec(600, "r2", 20, 6)]);
    mutable.setContent(s2);
    const r2 = unwrap(await codexSessionAdapter.loadIncremental!(mutable.platform, ref, { state: r1.state }));
    expect(r2.kind).toBe("append");
    if (r1.kind === "reset" && r2.kind === "append") {
      const folded = applyTranscriptUpdate(r1.transcript, {
        ...r2,
        cursor: Object.freeze({ agent: "codex" as const, path })
      });
      const fresh = unwrap(await loadTranscript(mutable.platform, ref, { providers }));
      expect(folded).toEqual(fresh);
    }
  });

  it("matches load line-by-line across representative fixture rollouts", async () => {
    const names = [
      "plain",
      "token-count",
      "compaction",
      "subagent",
      "unknown",
      "fork",
      "fork-one-call",
      "legacy",
      "interrupted",
      "duplicate-usage",
      "token-delta",
      "request-id-collision",
      "corners",
      "features",
      "timeless",
      "timeless-prefix",
      "fork-timeless-turn",
      "fork-timeless-known",
      "id-fallback"
    ];
    let checkedSteps = 0;
    for (const name of names) {
      const path = `/u/me/.codex/sessions/rollout-${name}.jsonl`;
      const text = decoder.decode(fixtureTree[`/fx/conformance/rollout-${name}.jsonl`]!);
      const lines = text.split("\n").filter((line) => line.length > 0);
      const mutable = createMutablePlatform(path, lines[0]! + "\n");
      let current = await stepAndAssertEqual(mutable, path, undefined, undefined);
      checkedSteps += 1;
      for (let end = 2; end <= lines.length; end += 1) {
        mutable.setContent(lines.slice(0, end).join("\n") + "\n");
        current = await stepAndAssertEqual(mutable, path, current.transcript, current.update.cursor);
        checkedSteps += 1;
      }
    }
    expect(checkedSteps).toBeGreaterThan(names.length);
  });

  it("re-reads an uncommitted torn tail when overwritten in place with the exact same byte length", async () => {
    const path = "/u/me/.codex/sessions/rollout-same-size-tail.jsonl";
    const prefix = jsonl([meta(0, "cx-ss"), userMsg(100, "First")]);
    const validLine = jsonl([assistantMsg(200, "Reply")]);
    const sameSizeBad = "{".repeat(new TextEncoder().encode(validLine).byteLength);
    const mutable = createMutablePlatform(path, prefix + sameSizeBad);

    const r1 = await stepAndAssertEqual(mutable, path, undefined, undefined);
    expect(r1.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(true);

    // Overwrite the torn tail in place with identical byte size and identity.
    mutable.setContent(prefix + validLine);
    const r2 = await stepAndAssertEqual(mutable, path, r1.transcript, r1.update.cursor);
    expect(r2.update.kind).toBe("append");
    expect(r2.transcript.skipped.some((s) => s.reason === "invalid-json")).toBe(false);
  });
});
