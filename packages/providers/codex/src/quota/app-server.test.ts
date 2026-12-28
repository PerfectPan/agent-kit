import { createMemoryPlatform, type MemorySpawnCommand } from "@rivus/agent-kit-testing/public";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { codexQuota } from "../quota.js";
import { mapCodexSpendControl } from "./format.js";

afterEach(() => {
  vi.useRealTimers();
});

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
  return {
    stdin: new WritableStream<Uint8Array>({ write: () => undefined }),
    stdout,
    stderr: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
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

describe("codex app-server mapping and routing", () => {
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

  it("maps unlimited spend controls without a limit field and omits empty or unknown-unit values safely", () => {
    const unlimited = mapCodexSpendControl("", undefined, {
      limit: "unlimited",
      used: "4.25",
      unit: "credits",
      resetsAt: null
    });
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

    const unknownUnit = mapCodexSpendControl("team", "Team", {
      limit: "100",
      used: "25",
      remainingPercent: 75,
      unit: "widgets"
    });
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

    expect(mapCodexSpendControl("", undefined, { limit: "bad", used: null, remainingPercent: null })).toBeUndefined();
  });

  it("normalizes QuotaTimeout.timeoutMs from log fallback back to caller timeoutMs", async () => {
    vi.useFakeTimers();
    const base = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/empty" },
      now: () => NOW,
      files: { "/u/me/.codex/sessions/2026/12/28/rollout-1.jsonl": "{}\n" }
    });
    const platform = {
      ...base,
      fs: {
        ...base.fs,
        stat: (p: string) => {
          if (p.endsWith("sessions")) {
            return new Promise<undefined>(() => undefined);
          }
          return Promise.resolve(undefined);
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
