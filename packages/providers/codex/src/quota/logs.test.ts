import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { codexQuota } from "../quota.js";
import { readCodexFromLogs } from "./logs.js";

const NOW = 1_790_000_000_000;
const TAIL_READ_BYTES = 512 * 1024;

afterEach(() => {
  vi.useRealTimers();
});

function tokenCountLine(input: {
  readonly timestamp: string;
  readonly limitId?: string;
  readonly limitName?: string;
  readonly planType?: string;
  readonly usedPercent: number;
  readonly windowMinutes?: number | null;
}): string {
  return JSON.stringify({
    timestamp: input.timestamp,
    type: "event_msg",
    payload: {
      type: "token_count",
      rate_limits: {
        limit_id: input.limitId,
        limit_name: input.limitName,
        plan_type: input.planType,
        primary: { used_percent: input.usedPercent, window_minutes: input.windowMinutes }
      }
    }
  });
}

describe("readCodexFromLogs", () => {
  it("falls back to newest rollout token_count rate_limits event with log timestamp", async () => {
    const eventTime = "2026-12-28T01:00:00.000Z";
    const rollout = [
      JSON.stringify({ timestamp: "2026-12-28T00:00:00.000Z", type: "session_meta", payload: { id: "s1" } }),
      JSON.stringify({
        timestamp: eventTime,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { total_token_usage: { input_tokens: 10, output_tokens: 5 } },
          rate_limits: {
            plan_type: "plus",
            primary: { used_percent: 40, window_minutes: 300, resets_at: 1_790_005_000 },
            secondary: { used_percent: 20, window_minutes: 10_080, resets_at: 1_790_500_000 }
          }
        }
      })
    ].join("\n");

    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/empty" },
      now: () => NOW,
      files: { "/u/me/.codex/sessions/2026/12/28/rollout-1.jsonl": rollout }
    });

    const result = await codexQuota.read(platform);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.source).toBe("log");
    expect(result.value.plan).toBe("plus");
    expect(result.value.observedAtMs).toBe(Date.parse(eventTime));
    expect(result.value.windows[0]?.remainingPercent).toBe(60);
    expect(result.value.windows[1]?.remainingPercent).toBe(80);
  });

  it("groups newest events per limit_id with limit_name and preserves null window duration", async () => {
    const older = "2026-12-28T01:00:00.000Z";
    const newer = "2026-12-28T02:00:00.000Z";
    const rollout = [
      tokenCountLine({ timestamp: older, limitId: "codex", planType: "pro", usedPercent: 20, windowMinutes: 300 }),
      tokenCountLine({
        timestamp: newer,
        limitId: "codex_bengalfox",
        limitName: "GPT-5.3-Codex-Spark",
        usedPercent: 93,
        windowMinutes: null
      })
    ].join("\n");

    const platform = createMemoryPlatform({
      home: "/u/me",
      now: () => NOW,
      files: { "/u/me/.codex/sessions/2026/12/28/rollout-1.jsonl": rollout }
    });

    const result = await readCodexFromLogs(platform, "/u/me/.codex");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.plan).toBe("pro");
    expect(result.value.observedAtMs).toBe(Date.parse(newer));
    expect(result.value.windows).toEqual([
      { id: "5h", label: "5h", windowSeconds: 18_000, remainingPercent: 80, usedPercent: 20, resetsAtMs: null },
      {
        id: "codex_bengalfox:primary",
        label: "Primary",
        group: "GPT-5.3-Codex-Spark",
        windowSeconds: null,
        remainingPercent: 7,
        usedPercent: 93,
        resetsAtMs: null
      }
    ]);
  });

  it("maps EACCES on root sessions dir to QuotaUnavailable and skips unreadable individual files", async () => {
    const base = createMemoryPlatform({
      home: "/u/me",
      now: () => NOW,
      files: {
        "/u/me/.codex/sessions/2026/12/28/rollout-bad.jsonl": "ignored",
        "/u/me/.codex/sessions/2026/12/28/rollout-good.jsonl": tokenCountLine({
          timestamp: "2026-12-28T03:00:00.000Z",
          usedPercent: 10,
          windowMinutes: 300
        })
      }
    });

    const rootDenied = {
      ...base,
      fs: {
        ...base.fs,
        stat: async () => {
          throw new Error("EACCES: permission denied");
        }
      }
    };
    const r1 = await readCodexFromLogs(rootDenied, "/u/me/.codex");
    expect(r1.ok ? "" : r1.error._tag).toBe("QuotaUnavailable");

    const fileDenied = {
      ...base,
      fs: {
        ...base.fs,
        stat: async (p: string, opts?: { readonly followSymlinks?: boolean }) => {
          if (p.endsWith("rollout-bad.jsonl")) {
            throw new Error("EACCES: file denied");
          }
          return base.fs.stat(p, opts);
        }
      }
    };
    const r2 = await readCodexFromLogs(fileDenied, "/u/me/.codex");
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.value.windows[0]?.remainingPercent).toBe(90);
    }
  });

  it("returns QuotaTimeout on hanging stat, slow list, or hanging read", async () => {
    vi.useFakeTimers();
    const base = createMemoryPlatform({
      home: "/u/me",
      now: () => NOW,
      files: { "/u/me/.codex/sessions/2026/12/28/rollout-1.jsonl": "{}\n" }
    });

    const hangStat = { ...base, fs: { ...base.fs, stat: () => new Promise<undefined>(() => undefined) } };
    const p1 = readCodexFromLogs(hangStat, "/u/me/.codex", undefined, 20);
    await vi.advanceTimersByTimeAsync(20);
    const r1 = await p1;
    expect(r1.ok ? "" : r1.error._tag).toBe("QuotaTimeout");

    const hangList = { ...base, fs: { ...base.fs, list: () => new Promise<never>(() => undefined) } };
    const p2 = readCodexFromLogs(hangList, "/u/me/.codex", undefined, 20);
    await vi.advanceTimersByTimeAsync(20);
    const r2 = await p2;
    expect(r2.ok ? "" : r2.error._tag).toBe("QuotaTimeout");

    const hangRead = {
      ...base,
      fs: {
        ...base.fs,
        read: () => ({
          [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<Uint8Array>>(() => undefined) })
        })
      }
    };
    const p3 = readCodexFromLogs(hangRead, "/u/me/.codex", undefined, 20);
    await vi.advanceTimersByTimeAsync(20);
    const r3 = await p3;
    expect(r3.ok ? "" : r3.error._tag).toBe("QuotaTimeout");
  });

  it("keeps an event when tail rawStart lands on an exact line boundary and caps reads at 512 KiB", async () => {
    const encoder = new TextEncoder();
    const event = tokenCountLine({ timestamp: "2026-12-28T04:00:00.000Z", usedPercent: 45, windowMinutes: 300 });
    const eventBytes = encoder.encode(`${event}\n`);
    const padLen = TAIL_READ_BYTES - eventBytes.byteLength;
    const prefix = `${"a".repeat(10)}\n`;
    const fileContent = `${prefix}${event}\n${"b".repeat(padLen)}`;

    const platform = createMemoryPlatform({
      home: "/u/me",
      now: () => NOW,
      files: { "/u/me/.codex/sessions/2026/12/28/rollout-exact.jsonl": fileContent }
    });
    const exactRes = await readCodexFromLogs(platform, "/u/me/.codex");
    expect(exactRes.ok).toBe(true);
    if (exactRes.ok) {
      expect(exactRes.value.windows[0]?.remainingPercent).toBe(55);
    }

    const base = createMemoryPlatform({
      home: "/u/me",
      now: () => NOW,
      files: { "/u/me/.codex/sessions/2026/12/28/rollout-grow.jsonl": fileContent }
    });
    let bytesYielded = 0;
    let returned = false;
    const growing = {
      ...base,
      fs: {
        ...base.fs,
        read: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async (): Promise<IteratorResult<Uint8Array>> => {
              const chunk = new Uint8Array(256 * 1024).fill(0x78);
              bytesYielded += chunk.byteLength;
              return { done: false, value: chunk };
            },
            return: async (): Promise<IteratorResult<Uint8Array>> => {
              returned = true;
              return { done: true, value: undefined };
            }
          })
        })
      }
    };
    const growRes = await readCodexFromLogs(growing, "/u/me/.codex");
    expect(growRes.ok ? "" : growRes.error._tag).toBe("QuotaUnavailable");
    expect(returned).toBe(true);
    expect(bytesYielded).toBeLessThanOrEqual(768 * 1024);
  });

  it("ignores unrelated newer .jsonl files and maps individual_limit spend control", async () => {
    const files: Record<string, string> = {
      "/u/me/.codex/sessions/2026/12/28/rollout-real.jsonl": JSON.stringify({
        timestamp: "2026-12-28T01:00:00.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: {
            plan_type: "pro",
            individual_limit: {
              limit: "100",
              used: 20,
              remaining_percent: 80,
              resets_at: 1_790_200_000,
              unit: "usd"
            }
          }
        }
      })
    };
    for (let i = 0; i < 10; i += 1) {
      files[`/u/me/.codex/sessions/2026/12/28/other-${i}.jsonl`] = "{}\n";
    }
    const base = createMemoryPlatform({ home: "/u/me", now: () => NOW, files });
    const platform = {
      ...base,
      fs: {
        ...base.fs,
        stat: async (p: string, opts?: { readonly followSymlinks?: boolean }) => {
          const st = await base.fs.stat(p, opts);
          if (st !== undefined && p.includes("other-")) {
            return { ...st, mtimeMs: NOW + 10_000 };
          }
          return st;
        }
      }
    };

    const result = await readCodexFromLogs(platform, "/u/me/.codex");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.plan).toBe("pro");
    expect(result.value.windows).toEqual([
      {
        id: "spend-limit",
        label: "Spend",
        windowSeconds: null,
        remainingPercent: 80,
        usedPercent: 20,
        limit: 100,
        used: 20,
        unit: "USD",
        resetsAtMs: 1_790_200_000_000
      }
    ]);
  });
});
