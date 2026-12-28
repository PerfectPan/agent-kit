import { createMemoryPlatform, type MemorySpawnCommand } from "@rivus/agent-kit-testing/public";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { codexQuota } from "./quota.js";
import { parseCodexBalanceNumber } from "./quota/format.js";

type ChildHandle = ReturnType<MemorySpawnCommand>;

const NOW = 1_790_000_000_000;

afterEach(() => {
  vi.useRealTimers();
});

function fakeAppServer(responses: readonly Record<string, unknown>[]): ChildHandle {
  const encoder = new TextEncoder();
  const stdout = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const message of responses) {
        controller.enqueue(encoder.encode(`${JSON.stringify(message)}\n`));
      }
      controller.close();
    }
  });
  const stderr = new ReadableStream<Uint8Array>({ start: (c) => c.close() });
  const stdin = new WritableStream<Uint8Array>({ write: () => undefined });
  return {
    stdin,
    stdout,
    stderr,
    exited: Promise.resolve({ code: 0, signal: null }),
    kill: () => undefined
  };
}

describe("codexQuota", () => {
  it("reads account and rate limits from codex app-server stdio JSON-RPC", async () => {
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      spawns: {
        "/opt/bin/codex": () =>
          fakeAppServer([
            { id: 1, result: { userAgent: "codex/0.180.0" } },
            { method: "remoteControl/status/changed", params: {} },
            {
              id: 3,
              result: {
                rateLimits: {
                  limitId: "codex",
                  planType: "pro",
                  primary: { usedPercent: 27, windowDurationMins: 300, resetsAt: 1_790_003_600 },
                  secondary: { usedPercent: 50, windowDurationMins: 10_080, resetsAt: 1_790_100_000 },
                  credits: { hasCredits: true, unlimited: false, balance: "42.50" }
                },
                rateLimitsByLimitId: {
                  codex: {
                    limitId: "codex",
                    planType: "pro",
                    primary: { usedPercent: 27, windowDurationMins: 300, resetsAt: 1_790_003_600 }
                  }
                }
              }
            },
            {
              id: 2,
              result: {
                account: { type: "chatgpt", email: "user@example.com" },
                userId: "user-123",
                requiresOpenaiAuth: true,
                workspaceRouting: {
                  accountRoutingOverride: "NO_CONSTRAINT",
                  backendOrigin: "https://chatgpt.com",
                  chatgptAccountId: "acct-uuid-001"
                }
              }
            }
          ])
      }
    });

    const result = await codexQuota.read(platform);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.source).toBe("live");
    expect(result.value.accountId).toBe("acct-uuid-001");
    expect(result.value.plan).toBe("pro");
    expect(result.value.windows).toEqual([
      {
        id: "5h",
        label: "5h",
        windowSeconds: 18_000,
        remainingPercent: 73,
        usedPercent: 27,
        resetsAtMs: 1_790_003_600_000
      },
      {
        id: "7d",
        label: "7d",
        windowSeconds: 604_800,
        remainingPercent: 50,
        usedPercent: 50,
        resetsAtMs: 1_790_100_000_000
      }
    ]);
    expect(result.value.balances).toEqual([
      {
        id: "credits",
        unit: "credits",
        available: true,
        unlimited: false,
        remaining: 42.5
      }
    ]);
  });

  it("reports QuotaAccountUnsupported for apiKey login mode", async () => {
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      spawns: {
        "/opt/bin/codex": () =>
          fakeAppServer([
            { id: 2, result: { account: { type: "apiKey" }, requiresOpenaiAuth: false } },
            { id: 3, error: { code: -32600, message: "not supported" } }
          ])
      }
    });

    const result = await codexQuota.read(platform);
    expect(result.ok ? "" : result.error._tag).toBe("QuotaAccountUnsupported");
  });

  it("returns QuotaTimeout without reading logs when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      files: {
        "/opt/bin/codex": "#!/bin/sh",
        "/u/me/.codex/sessions/2026/12/28/rollout-1.jsonl": JSON.stringify({
          timestamp: "2026-12-28T01:00:00.000Z",
          type: "event_msg",
          payload: {
            type: "token_count",
            rate_limits: { primary: { used_percent: 10, window_minutes: 300 } }
          }
        })
      }
    });

    const result = await codexQuota.read(platform, { signal: controller.signal });
    expect(result.ok ? "" : result.error._tag).toBe("QuotaTimeout");
  });

  it("falls back to logs when spawn throws synchronously", async () => {
    const rollout = JSON.stringify({
      timestamp: "2026-12-28T02:00:00.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        rate_limits: { plan_type: "team", primary: { used_percent: 25, window_minutes: 300 } }
      }
    });
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      files: {
        "/opt/bin/codex": "#!/bin/sh",
        "/u/me/.codex/sessions/2026/12/28/rollout-1.jsonl": rollout
      },
      spawns: {
        "/opt/bin/codex": () => {
          throw new Error("EACCES");
        }
      }
    });

    const result = await codexQuota.read(platform);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.source).toBe("log");
    expect(result.value.plan).toBe("team");
    expect(result.value.windows[0]?.remainingPercent).toBe(75);
  });

  it("maps USD spend control unit, used value, blank balance, missing window duration, and accountId override", async () => {
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      spawns: {
        "/opt/bin/codex": () =>
          fakeAppServer([
            {
              id: 2,
              result: {
                account: { type: "chatgpt", email: "user@example.com" },
                userId: "user-123"
              }
            },
            {
              id: 3,
              result: {
                accountId: "  acct-from-limits  ",
                rateLimits: {
                  limitId: "codex",
                  planType: "pro",
                  primary: { usedPercent: 30, windowDurationMins: null, resetsAt: null },
                  secondary: { usedPercent: 10 },
                  credits: { hasCredits: true, unlimited: false, balance: "   " },
                  individualLimit: {
                    limit: "100.00",
                    used: "12.50",
                    remainingPercent: 87.5,
                    resetsAt: 1_790_200_000,
                    unit: "usd"
                  }
                }
              }
            }
          ])
      }
    });

    const result = await codexQuota.read(platform);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.accountId).toBe("acct-from-limits");
    expect(result.value.windows[0]).toEqual({
      id: "primary",
      label: "Primary",
      windowSeconds: null,
      remainingPercent: 70,
      usedPercent: 30,
      resetsAtMs: null
    });
    expect(result.value.windows[1]).toEqual({
      id: "secondary",
      label: "Secondary",
      windowSeconds: null,
      remainingPercent: 90,
      usedPercent: 10,
      resetsAtMs: null
    });
    expect(result.value.windows[2]).toEqual({
      id: "spend-limit",
      label: "Spend",
      windowSeconds: null,
      remainingPercent: 87.5,
      usedPercent: 12.5,
      limit: 100,
      used: 12.5,
      unit: "USD",
      resetsAtMs: 1_790_200_000_000
    });
    expect(result.value.balances).toEqual([
      { id: "credits", unit: "credits", available: true, unlimited: false, remaining: null }
    ]);
    expect(parseCodexBalanceNumber("")).toBeNull();
    expect(parseCodexBalanceNumber("   ")).toBeNull();
  });

  it("drains verbose stderr concurrently without deadlocking RPC", async () => {
    const encoder = new TextEncoder();
    const responses = [
      { id: 2, result: { account: { type: "chatgpt" } } },
      {
        id: 3,
        result: {
          rateLimits: {
            limitId: "codex",
            primary: { usedPercent: 15, windowDurationMins: 300 }
          }
        }
      }
    ];
    let stdoutController: ReadableStreamDefaultController<Uint8Array> | undefined;
    let stderrReads = 0;
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      spawns: {
        "/opt/bin/codex": () => ({
          stdin: new WritableStream<Uint8Array>({ write: () => undefined }),
          stdout: new ReadableStream<Uint8Array>({
            start(controller) {
              stdoutController = controller;
            }
          }),
          stderr: new ReadableStream<Uint8Array>({
            pull(controller) {
              stderrReads += 1;
              if (stderrReads <= 32) {
                controller.enqueue(encoder.encode("w".repeat(8192)));
                return;
              }
              controller.close();
              for (const message of responses) {
                stdoutController?.enqueue(encoder.encode(`${JSON.stringify(message)}\n`));
              }
              stdoutController?.close();
            }
          }),
          exited: Promise.resolve({ code: 0, signal: null }),
          kill: () => undefined
        })
      }
    });

    const result = await codexQuota.read(platform);
    expect(stderrReads).toBeGreaterThan(32);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.windows[0]?.remainingPercent).toBe(85);
    }
  });

  it("returns QuotaTimeout without starting log fallback when app-server exceeds deadline", async () => {
    vi.useFakeTimers();
    let sessionsStatted = false;
    const base = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      files: { "/opt/bin/codex": "#!/bin/sh" },
      spawns: {
        "/opt/bin/codex": () => ({
          stdin: new WritableStream<Uint8Array>({ write: () => undefined }),
          stdout: new ReadableStream<Uint8Array>({ start: () => undefined }),
          stderr: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
          exited: new Promise<{ code: number; signal: null }>(() => undefined),
          kill: () => undefined
        })
      }
    });
    const platform = {
      ...base,
      fs: {
        ...base.fs,
        stat: async (p: string, opts?: { readonly followSymlinks?: boolean }) => {
          if (p.includes("sessions")) {
            sessionsStatted = true;
          }
          return base.fs.stat(p, opts);
        }
      }
    };

    const pending = codexQuota.read(platform, { timeoutMs: 30 });
    await vi.advanceTimersByTimeAsync(30);
    const result = await pending;
    expect(result.ok ? "" : result.error._tag).toBe("QuotaTimeout");
    expect(sessionsStatted).toBe(false);
  });
});
