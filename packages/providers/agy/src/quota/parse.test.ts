import { describe, expect, it } from "vite-plus/test";

import { parseAgyUsageOutput } from "./parse.js";

const NOW = 1_790_000_000_000;

describe("parseAgyUsageOutput", () => {
  it("rejects all-null quota containers, ignores epoch-zero reset_time, and skips blank strings", () => {
    const nullRes = parseAgyUsageOutput(
      JSON.stringify({
        groups: null,
        buckets: null,
        quota: null,
        credits: null,
        remaining_credits: null
      }),
      NOW
    );
    expect(nullRes.ok ? "" : nullRes.error._tag).toBe("QuotaInvalidResponse");

    const okRes = parseAgyUsageOutput(
      JSON.stringify({
        status: "ok",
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
                    remaining_fraction: 0.5,
                    reset_time: "1970-01-01T00:00:00Z",
                    reset_in_seconds: 120
                  }
                ]
              }
            ]
          }
        }
      }),
      NOW
    );
    expect(okRes.ok).toBe(true);
    if (!okRes.ok) {
      return;
    }
    expect(okRes.value.plan).toBe("Enterprise");
    expect(okRes.value.accountId).toBe("outer@example.com");
    expect(okRes.value.windows).toEqual([
      {
        id: "Gemini:5h",
        label: "5h",
        group: "Gemini",
        windowSeconds: 18_000,
        remainingPercent: 50,
        usedPercent: 50,
        resetsAtMs: NOW + 120_000
      }
    ]);
  });
});
