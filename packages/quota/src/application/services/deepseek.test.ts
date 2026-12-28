import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { deepSeekQuotaAdapter } from "./deepseek.js";

const NOW = 1_790_000_000_000;

describe("deepSeekQuotaAdapter", () => {
  it("parses CNY and USD decimal string balances with Bearer auth", async () => {
    let seenUrl = "";
    let seenAuth = "";
    const platform = createMemoryPlatform({
      now: () => NOW,
      fetch: async (url, options) => {
        seenUrl = url;
        seenAuth = options.headers?.Authorization ?? "";
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            is_available: true,
            balance_infos: [
              {
                currency: "CNY",
                total_balance: "110.50",
                granted_balance: "10.50",
                topped_up_balance: "100.00"
              },
              {
                currency: "USD",
                total_balance: "12.00"
              }
            ]
          })
        };
      }
    });

    const result = await deepSeekQuotaAdapter.read(platform, {
      credentials: { apiKey: "ds-test-key" }
    });

    expect(seenUrl).toBe("https://api.deepseek.com/user/balance");
    expect(seenAuth).toBe("Bearer ds-test-key");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.balances).toEqual([
      {
        id: "CNY",
        unit: "CNY",
        available: true,
        unlimited: false,
        remaining: 110.5,
        granted: 10.5,
        toppedUp: 100
      },
      {
        id: "USD",
        unit: "USD",
        available: true,
        unlimited: false,
        remaining: 12
      }
    ]);
  });

  it("maps 429 and timeout errors", async () => {
    const rateLimited = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => ({ status: 429, headers: {}, body: "" })
    });
    const r1 = await deepSeekQuotaAdapter.read(rateLimited, { credentials: { apiKey: "k" } });
    expect(r1.ok ? "" : r1.error._tag).toBe("QuotaRateLimited");

    const timedOut = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => {
        const error = new Error("timed out");
        error.name = "TimeoutError";
        throw error;
      }
    });
    const r2 = await deepSeekQuotaAdapter.read(timedOut, { credentials: { apiKey: "k" }, timeoutMs: 1234 });
    expect(r2.ok ? "" : r2.error._tag).toBe("QuotaTimeout");
  });

  it("rejects non-decimal balance strings", async () => {
    const platform = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => ({
        status: 200,
        headers: {},
        body: JSON.stringify({
          is_available: true,
          balance_infos: [{ currency: "CNY", total_balance: "NaN" }]
        })
      })
    });
    const result = await deepSeekQuotaAdapter.read(platform, { credentials: { apiKey: "k" } });
    expect(result.ok ? "" : result.error._tag).toBe("QuotaInvalidResponse");
  });
});
