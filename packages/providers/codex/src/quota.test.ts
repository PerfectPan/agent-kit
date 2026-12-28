import { createMemoryPlatform, type MemorySpawnCommand } from "@rivus/agent-kit-testing/public";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { codexQuota } from "./quota.js";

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

function platformWithResponses(
  responses: readonly Record<string, unknown>[],
  files?: Readonly<Record<string, string>>
) {
  return createMemoryPlatform({
    home: "/u/me",
    env: { PATH: "/opt/bin" },
    now: () => NOW,
    files: files ?? {},
    spawns: { "/opt/bin/codex": () => fakeAppServer(responses) }
  });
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

  it("allows apiKey accounts when rateLimits returns usable spend data, and rejects empty or errored limits", async () => {
    const withSpend = platformWithResponses([
      { id: 2, result: { account: { type: "apiKey" }, requiresOpenaiAuth: false } },
      {
        id: 3,
        result: {
          rateLimits: {
            limitId: "codex",
            individualLimit: {
              limit: "50.00",
              used: "10.00",
              remainingPercent: 80,
              resetsAt: 1_790_100_000,
              unit: "USD"
            }
          }
        }
      }
    ]);
    const okRes = await codexQuota.read(withSpend);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.value.windows).toEqual([
        {
          id: "spend-limit",
          label: "Spend",
          windowSeconds: null,
          remainingPercent: 80,
          usedPercent: 20,
          limit: 50,
          used: 10,
          unit: "USD",
          resetsAtMs: 1_790_100_000_000
        }
      ]);
    }

    const emptyLimits = platformWithResponses([
      { id: 2, result: { account: { type: "apiKey" }, requiresOpenaiAuth: false } },
      { id: 3, result: { rateLimits: { limitId: "codex" } } }
    ]);
    const emptyRes = await codexQuota.read(emptyLimits);
    expect(emptyRes.ok ? "" : emptyRes.error._tag).toBe("QuotaAccountUnsupported");

    const erroredLimits = platformWithResponses([
      { id: 2, result: { account: { type: "apiKey" }, requiresOpenaiAuth: false } },
      { id: 3, error: { code: -32600, message: "not supported" } }
    ]);
    const erroredRes = await codexQuota.read(erroredLimits);
    expect(erroredRes.ok ? "" : erroredRes.error._tag).toBe("QuotaAccountUnsupported");
  });

  it("does not fall back to logs on QuotaUnauthenticated from app-server", async () => {
    const rollout = JSON.stringify({
      timestamp: "2026-12-28T02:00:00.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        rate_limits: { primary: { used_percent: 25, window_minutes: 300 } }
      }
    });
    const platform = platformWithResponses(
      [
        { id: 2, result: { account: null, requiresOpenaiAuth: true } },
        { id: 3, result: { rateLimits: { limitId: "codex" } } }
      ],
      { "/u/me/.codex/sessions/2026/12/28/rollout-1.jsonl": rollout }
    );

    const res = await codexQuota.read(platform);
    expect(res.ok ? "" : res.error._tag).toBe("QuotaUnauthenticated");
  });

  it("preserves non-codex top-level limitId/limitName, skips duplicates, and falls back to account.planType", async () => {
    const platform = platformWithResponses([
      { id: 2, result: { account: { type: "chatgpt", planType: "enterprise" } } },
      {
        id: 3,
        result: {
          rateLimits: {
            limitId: "codex_bengalfox",
            limitName: "Codex Spark",
            planType: "unknown",
            primary: { usedPercent: 30, windowDurationMins: 300 }
          },
          rateLimitsByLimitId: {
            codex_bengalfox: {
              limitId: "codex_bengalfox",
              limitName: "Codex Spark",
              primary: { usedPercent: 30, windowDurationMins: 300 }
            }
          }
        }
      }
    ]);

    const res = await codexQuota.read(platform);
    expect(res.ok).toBe(true);
    if (!res.ok) {
      return;
    }
    expect(res.value.plan).toBe("enterprise");
    expect(res.value.windows).toEqual([
      {
        id: "codex_bengalfox:primary",
        label: "5h",
        group: "Codex Spark",
        windowSeconds: 18_000,
        remainingPercent: 70,
        usedPercent: 30,
        resetsAtMs: null
      }
    ]);
  });

  it("reports spawn unsupported message when allowLogFallback is false and spawn is missing", async () => {
    const base = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      files: { "/opt/bin/codex": "#!/bin/sh" }
    });
    const platform = {
      ...base,
      process: {
        ...base.process,
        spawn: undefined as unknown as typeof base.process.spawn
      }
    };

    const res = await codexQuota.read(platform, { allowLogFallback: false });
    expect(res.ok).toBe(false);
    if (!res.ok && res.error._tag === "QuotaUnavailable") {
      expect(res.error.message).toBe("this platform does not support spawning codex app-server");
    }
  });

  it("retries the next PATH candidate when the first candidate rejects child.exited with EACCES", async () => {
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/first/bin:/second/bin" },
      now: () => NOW,
      files: { "/first/bin/codex": "not-exec", "/second/bin/codex": "#!/bin/sh" },
      spawns: {
        "/first/bin/codex": () => {
          const exited = Promise.reject(Object.assign(new Error("spawn /first/bin/codex EACCES"), { code: "EACCES" }));
          exited.catch(() => undefined);
          return {
            stdin: new WritableStream<Uint8Array>({ write: () => undefined }),
            stdout: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
            stderr: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
            exited,
            kill: () => undefined
          };
        },
        "/second/bin/codex": () =>
          fakeAppServer([
            { id: 2, result: { account: { type: "chatgpt" } } },
            { id: 3, result: { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300 } } } }
          ])
      }
    });

    const res = await codexQuota.read(platform);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.source).toBe("live");
      expect(res.value.windows[0]?.remainingPercent).toBe(90);
    }
  });

  it("maps unlimited spend controls without a limit field and omits empty or unknown-unit values safely", async () => {
    const unlimitedRes = await codexQuota.read(
      platformWithResponses([
        { id: 2, result: { account: { type: "chatgpt" } } },
        {
          id: 3,
          result: {
            rateLimits: {
              limitId: "codex",
              individualLimit: { limit: "unlimited", used: "4.25", unit: "credits", resetsAt: null }
            },
            rateLimitsByLimitId: {
              team: {
                limitId: "team",
                limitName: "Team",
                individualLimit: { limit: "100", used: "25", remainingPercent: 75, unit: "widgets" }
              },
              empty: {
                limitId: "empty",
                individualLimit: { limit: "bad", used: null, remainingPercent: null }
              }
            }
          }
        }
      ])
    );
    expect(unlimitedRes.ok).toBe(true);
    if (!unlimitedRes.ok) {
      return;
    }
    const [unlimited, unknownUnit] = unlimitedRes.value.windows;
    expect(unlimitedRes.value.windows).toHaveLength(2);
    expect(unlimited).toEqual({
      id: "spend-limit",
      label: "Spend",
      windowSeconds: null,
      remainingPercent: null,
      usedPercent: null,
      used: 4.25,
      unit: "credits",
      resetsAtMs: null
    });
    expect(unlimited !== undefined && "limit" in unlimited).toBe(false);
    expect(unknownUnit).toEqual({
      id: "team:spend-limit",
      label: "Spend",
      group: "Team",
      windowSeconds: null,
      remainingPercent: 75,
      usedPercent: 25,
      limit: 100,
      used: 25,
      resetsAtMs: null
    });
  });

  it("normalizes QuotaTimeout.timeoutMs from log fallback back to caller timeoutMs", async () => {
    vi.useFakeTimers();
    const base = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      files: {
        "/opt/bin/codex": "#!/bin/sh",
        "/u/me/.codex/sessions/2026/12/28/rollout-1.jsonl": "{}\n"
      },
      spawns: {
        "/opt/bin/codex": () => ({
          stdin: new WritableStream<Uint8Array>({ write: () => undefined }),
          stdout: new ReadableStream<Uint8Array>({
            start(controller) {
              setTimeout(() => controller.close(), 20);
            }
          }),
          stderr: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
          exited: new Promise<{ code: number; signal: null }>((resolve) => {
            setTimeout(() => resolve({ code: 0, signal: null }), 20);
          }),
          kill: () => undefined
        })
      }
    });
    const platform = {
      ...base,
      fs: {
        ...base.fs,
        stat: async (p: string, opts?: { readonly followSymlinks?: boolean }) => {
          if (p.endsWith("sessions")) {
            return new Promise<undefined>(() => undefined);
          }
          return base.fs.stat(p, opts);
        }
      }
    };
    const pending = codexQuota.read(platform, { timeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(50);
    const res = await pending;
    expect(res.ok ? "" : res.error._tag).toBe("QuotaTimeout");
    expect(res.ok ? 0 : res.error._tag === "QuotaTimeout" ? res.error.timeoutMs : 0).toBe(50);
  });
});
