import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { agyQuota } from "./quota.js";

const NOW = 1_790_000_000_000;

afterEach(() => {
  vi.useRealTimers();
});

describe("agyQuota", () => {
  it("parses grouped buckets and credits from agy usage --json", async () => {
    let seenEnvHome = "";
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": (args, options) => {
          expect(args).toEqual(["usage", "--json"]);
          seenEnvHome = options.env?.ANTIGRAVITY_GEMINI_DIR ?? "";
          return {
            code: 0,
            stdout: JSON.stringify({
              plan_tier: "Team Standard",
              email: "dev@example.com",
              groups: [
                {
                  group_name: "Gemini",
                  buckets: [
                    {
                      id: "5h",
                      window: "5h",
                      remaining_fraction: 0.84,
                      reset_time: "2026-12-28T06:00:00.000Z"
                    },
                    {
                      id: "7d",
                      window: "weekly",
                      remaining_fraction: 0.62,
                      reset_in_seconds: 86_400
                    }
                  ]
                },
                {
                  group_name: "Claude/GPT",
                  buckets: [
                    {
                      id: "5h",
                      window: "5h",
                      remaining_fraction: 0.88,
                      reset_time: "2026-12-28T07:00:00.000Z"
                    },
                    {
                      id: "absent",
                      window: "weekly"
                    }
                  ]
                }
              ],
              credits: { remaining: 3420, available: true }
            })
          };
        }
      }
    });

    const result = await agyQuota.read(platform, { credentials: { home: "/u/work-gemini" } });
    expect(seenEnvHome).toBe("/u/work-gemini");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.plan).toBe("Team Standard");
    expect(result.value.accountId).toBe("dev@example.com");
    expect(result.value.windows).toHaveLength(3);
    expect(result.value.windows[0]?.remainingPercent).toBeCloseTo(84);
    expect(result.value.windows[0]?.group).toBe("Gemini");
    expect(result.value.windows[1]?.resetsAtMs).toBe(NOW + 86_400_000);
    expect(result.value.balances).toEqual([
      {
        id: "credits",
        unit: "credits",
        available: true,
        unlimited: false,
        remaining: 3420
      }
    ]);
  });

  it("maps unauthenticated (after >512 chars of stderr) and API key errors", async () => {
    const unauth = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": { code: 1, stderr: `${"x".repeat(600)} Error: Please sign in to view account usage.` }
      }
    });
    const r1 = await agyQuota.read(unauth);
    expect(r1.ok ? "" : r1.error._tag).toBe("QuotaUnauthenticated");
    if (!r1.ok && r1.error._tag === "QuotaUnauthenticated") {
      expect(r1.error.message.length).toBeLessThanOrEqual(512);
    }

    const byok = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": { code: 1, stderr: "Not available with a Gemini API key; see aistudio" }
      }
    });
    const r2 = await agyQuota.read(byok);
    expect(r2.ok ? "" : r2.error._tag).toBe("QuotaAccountUnsupported");
  });

  it("accepts null optional Go fields and rejects objects with only null or absent quota containers", async () => {
    const withNulls = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": {
          code: 0,
          stdout: JSON.stringify({
            plan: null,
            groups: null,
            credits: null,
            buckets: [{ id: "5h", window: "5h", remaining_fraction: 0.5, reset_time: null }]
          })
        }
      }
    });
    const okResult = await agyQuota.read(withNulls);
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.value.windows[0]?.remainingPercent).toBeCloseTo(50);
    }

    const emptyObj = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": {
          code: 0,
          stdout: JSON.stringify({
            error: "unexpected",
            groups: null,
            buckets: null
          })
        }
      }
    });
    const badResult = await agyQuota.read(emptyObj);
    expect(badResult.ok ? "" : badResult.error._tag).toBe("QuotaInvalidResponse");
  });

  it("returns QuotaTimeout when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const platform = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": { code: 0, stdout: "{}" }
      }
    });
    const result = await agyQuota.read(platform, { signal: controller.signal });
    expect(result.ok ? "" : result.error._tag).toBe("QuotaTimeout");
  });

  it("unwraps command.data envelopes with outer account fallback, ignores blank strings and epoch-zero reset_time, and rejects bad status or command name", async () => {
    const enveloped = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": {
          code: 0,
          stdout: JSON.stringify({
            status: "SUCCESS",
            plan_tier: "Enterprise",
            email: "outer@example.com",
            command: {
              name: "usage",
              data: {
                plan_tier: "   ",
                email: "",
                groups: [
                  {
                    group_name: "   ",
                    name: "Gemini",
                    buckets: [
                      {
                        id: "  ",
                        bucket_id: "5h",
                        display_name: "",
                        window: "5h",
                        remaining_fraction: 0.75,
                        reset_time: "1970-01-01T00:00:00Z",
                        reset_in_seconds: 120
                      }
                    ]
                  }
                ]
              }
            }
          })
        }
      }
    });
    const okResult = await agyQuota.read(enveloped);
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.value.plan).toBe("Enterprise");
      expect(okResult.value.accountId).toBe("outer@example.com");
      expect(okResult.value.windows).toEqual([
        {
          id: "Gemini:5h",
          label: "5h",
          group: "Gemini",
          windowSeconds: 18_000,
          remainingPercent: 75,
          usedPercent: 25,
          resetsAtMs: NOW + 120_000
        }
      ]);
    }

    const badCmd = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": {
          code: 0,
          stdout: JSON.stringify({
            status: "ok",
            command: { name: "whoami", data: { buckets: [{ id: "5h", remaining_fraction: 0.5 }] } }
          })
        }
      }
    });
    const badCmdRes = await agyQuota.read(badCmd);
    expect(badCmdRes.ok ? "" : badCmdRes.error._tag).toBe("QuotaInvalidResponse");

    const errorStatus = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": {
          code: 0,
          stdout: JSON.stringify({ status: "ERROR", error: "Please sign in first" })
        }
      }
    });
    const errRes = await agyQuota.read(errorStatus);
    expect(errRes.ok ? "" : errRes.error._tag).toBe("QuotaUnauthenticated");
  });

  it("falls through from credits object without remaining to top-level remaining_credits", async () => {
    const platform = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": {
          code: 0,
          stdout: JSON.stringify({
            credits: { available: true },
            remaining_credits: 1200
          })
        }
      }
    });
    const result = await agyQuota.read(platform);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.balances).toEqual([
        { id: "credits", unit: "credits", available: true, unlimited: false, remaining: 1200 }
      ]);
    }
  });

  it("returns QuotaTimeout when findExecutableCandidates hangs past timeoutMs", async () => {
    vi.useFakeTimers();
    const base = createMemoryPlatform({ env: { PATH: "/opt/bin" }, now: () => NOW });
    const platform = {
      ...base,
      fs: {
        ...base.fs,
        stat: () => new Promise<undefined>(() => undefined)
      }
    };
    const pending = agyQuota.read(platform, { timeoutMs: 25 });
    await vi.advanceTimersByTimeAsync(25);
    const result = await pending;
    expect(result.ok ? "" : result.error._tag).toBe("QuotaTimeout");
    expect(result.ok ? 0 : result.error._tag === "QuotaTimeout" ? result.error.timeoutMs : 0).toBe(25);
  });

  it("returns QuotaTimeout immediately when process.run ignores abort signal", async () => {
    vi.useFakeTimers();
    const base = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      files: { "/opt/bin/agy": "#!/bin/sh" }
    });
    const platform = {
      ...base,
      process: {
        ...base.process,
        run: () => new Promise<never>(() => undefined)
      }
    };
    const pending = agyQuota.read(platform, { timeoutMs: 30 });
    await vi.advanceTimersByTimeAsync(30);
    const result = await pending;
    expect(result.ok ? "" : result.error._tag).toBe("QuotaTimeout");
    expect(result.ok ? 0 : result.error._tag === "QuotaTimeout" ? result.error.timeoutMs : 0).toBe(30);
  });

  it("retries the next PATH candidate when the first candidate fails with EACCES", async () => {
    const base = createMemoryPlatform({
      env: { PATH: "/first/bin:/second/bin" },
      now: () => NOW,
      files: { "/first/bin/agy": "no-exec", "/second/bin/agy": "#!/bin/sh" }
    });
    const platform = {
      ...base,
      process: {
        ...base.process,
        run: async (cmd: string) => {
          if (cmd === "/first/bin/agy") {
            throw Object.assign(new Error("permission denied"), { code: "EACCES" });
          }
          return {
            code: 0,
            signal: null,
            stdout: JSON.stringify({ buckets: [{ id: "5h", window: "5h", remaining_fraction: 0.9 }] }),
            stderr: "",
            timedOut: false
          };
        }
      }
    };
    const res = await agyQuota.read(platform);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.windows[0]?.remainingPercent).toBeCloseTo(90);
    }
  });
});
