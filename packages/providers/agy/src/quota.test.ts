import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { agyQuota } from "./quota.js";

const NOW = 1_790_000_000_000;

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

  it("maps unauthenticated and API key errors", async () => {
    const unauth = createMemoryPlatform({
      env: { PATH: "/opt/bin" },
      now: () => NOW,
      commands: {
        "/opt/bin/agy": { code: 1, stderr: "Error: Please sign in to view account usage." }
      }
    });
    expect((await agyQuota.read(unauth)).ok).toBe(false);
    const r1 = await agyQuota.read(unauth);
    expect(r1.ok ? "" : r1.error._tag).toBe("QuotaUnauthenticated");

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

  it("accepts null optional Go fields and rejects objects with no quota container", async () => {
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
        "/opt/bin/agy": { code: 0, stdout: JSON.stringify({ error: "unexpected" }) }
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
});
