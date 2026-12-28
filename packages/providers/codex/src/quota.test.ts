import { createMemoryPlatform, type MemorySpawnCommand } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { codexQuota } from "./quota.js";

type ChildHandle = ReturnType<MemorySpawnCommand>;

const NOW = 1_790_000_000_000;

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
      files: {
        "/u/me/.codex/sessions/2026/12/28/rollout-1.jsonl": rollout
      }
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
});
