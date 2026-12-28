import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { deepSeekQuotaAdapter, zhipuQuotaAdapter } from "./http.js";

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

describe("zhipuQuotaAdapter", () => {
  it("parses CN Coding Plan limits using bare Authorization header", async () => {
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
            code: 200,
            success: true,
            data: {
              level: "pro",
              limits: [
                {
                  type: "TOKENS_LIMIT",
                  unit: 3,
                  number: 5,
                  usage: 40_000_000,
                  currentValue: 10_000_000,
                  remaining: 30_000_000,
                  percentage: 25,
                  nextResetTime: NOW + 3_600_000
                },
                {
                  type: "TOKENS_LIMIT",
                  unit: 6,
                  percentage: 31,
                  usage: 0,
                  remaining: 0,
                  nextResetTime: NOW + 86_400_000
                },
                {
                  type: "TIME_LIMIT",
                  unit: 5,
                  usage: 100,
                  currentValue: 12,
                  remaining: 88,
                  percentage: 12,
                  nextResetTime: NOW + 864_000_000
                }
              ]
            }
          })
        };
      }
    });

    const result = await zhipuQuotaAdapter.read(platform, {
      credentials: { apiKey: "zp-secret-key", region: "cn" }
    });

    expect(seenUrl).toBe("https://open.bigmodel.cn/api/monitor/usage/quota/limit");
    expect(seenAuth).toBe("zp-secret-key");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.plan).toBe("pro");
    expect(result.value.observedAtMs).toBe(NOW);
    expect(result.value.source).toBe("live");
    expect(result.value.windows).toEqual([
      {
        id: "5h",
        label: "5h",
        windowSeconds: 18_000,
        remainingPercent: 75,
        usedPercent: 25,
        remaining: 30_000_000,
        limit: 40_000_000,
        used: 10_000_000,
        unit: "tokens",
        resetsAtMs: NOW + 3_600_000
      },
      {
        id: "7d",
        label: "7d",
        windowSeconds: 604_800,
        remainingPercent: 69,
        usedPercent: 31,
        unit: "tokens",
        resetsAtMs: NOW + 86_400_000
      },
      {
        id: "mcp-1mo",
        label: "MCP 1mo",
        group: "MCP",
        windowSeconds: 2_592_000,
        remainingPercent: 88,
        usedPercent: 12,
        remaining: 88,
        limit: 100,
        used: 12,
        unit: "requests",
        resetsAtMs: NOW + 864_000_000
      }
    ]);
  });

  it("uses the global Z.ai endpoint and omits plan when msg and data.level are null", async () => {
    let seenUrl = "";
    const platform = createMemoryPlatform({
      now: () => NOW,
      fetch: async (url) => {
        seenUrl = url;
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ code: 200, msg: null, success: true, data: { level: null, limits: [] } })
        };
      }
    });

    const result = await zhipuQuotaAdapter.read(platform, {
      credentials: { apiKey: "zai-key", region: "global" }
    });
    expect(seenUrl).toBe("https://api.z.ai/api/monitor/usage/quota/limit");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.plan).toBeUndefined();
    }
  });

  it("reports QuotaNotConfigured when apiKey is missing", async () => {
    const platform = createMemoryPlatform({ now: () => NOW });
    const result = await zhipuQuotaAdapter.read(platform);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error._tag).toBe("QuotaNotConfigured");
    }
  });

  it("maps HTTP 401 and auth business codes to QuotaUnauthenticated", async () => {
    const http401 = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => ({ status: 401, headers: {}, body: "" })
    });
    const r1 = await zhipuQuotaAdapter.read(http401, { credentials: { apiKey: "bad" } });
    expect(r1.ok ? "" : r1.error._tag).toBe("QuotaUnauthenticated");

    const code1002NullData = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => ({
        status: 200,
        headers: {},
        body: JSON.stringify({ code: 1002, msg: "bad key", data: null })
      })
    });
    const r2 = await zhipuQuotaAdapter.read(code1002NullData, { credentials: { apiKey: "bad" } });
    expect(r2.ok ? "" : r2.error._tag).toBe("QuotaUnauthenticated");

    const errNullMsg = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => ({
        status: 200,
        headers: {},
        body: JSON.stringify({ code: 1001, msg: null, success: false })
      })
    });
    const r3 = await zhipuQuotaAdapter.read(errNullMsg, { credentials: { apiKey: "bad" } });
    expect(r3.ok ? "" : r3.error._tag).toBe("QuotaUnauthenticated");
  });

  it("maps invalid JSON or missing limits to QuotaInvalidResponse", async () => {
    const platform = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => ({ status: 200, headers: {}, body: "{not-json" })
    });
    const result = await zhipuQuotaAdapter.read(platform, { credentials: { apiKey: "k" } });
    expect(result.ok ? "" : result.error._tag).toBe("QuotaInvalidResponse");
  });
});
