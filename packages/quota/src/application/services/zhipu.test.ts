import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { zhipuQuotaAdapter } from "./zhipu.js";

const NOW = 1_790_000_000_000;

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

  it("uses the global Z.ai endpoint when region is global", async () => {
    let seenUrl = "";
    const platform = createMemoryPlatform({
      now: () => NOW,
      fetch: async (url) => {
        seenUrl = url;
        return { status: 200, headers: {}, body: JSON.stringify({ code: 200, success: true, data: { limits: [] } }) };
      }
    });

    const result = await zhipuQuotaAdapter.read(platform, {
      credentials: { apiKey: "zai-key", region: "global" }
    });
    expect(seenUrl).toBe("https://api.z.ai/api/monitor/usage/quota/limit");
    expect(result.ok).toBe(true);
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

    const code1002 = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => ({
        status: 200,
        headers: {},
        body: JSON.stringify({ code: 1002, success: false, msg: "invalid key" })
      })
    });
    const r2 = await zhipuQuotaAdapter.read(code1002, { credentials: { apiKey: "bad" } });
    expect(r2.ok ? "" : r2.error._tag).toBe("QuotaUnauthenticated");

    const code1002NullData = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => ({
        status: 200,
        headers: {},
        body: JSON.stringify({ code: 1002, msg: "bad key", data: null })
      })
    });
    const r3 = await zhipuQuotaAdapter.read(code1002NullData, { credentials: { apiKey: "bad" } });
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

  it("accepts null msg and data.level fields", async () => {
    const okNulls = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => ({
        status: 200,
        headers: {},
        body: JSON.stringify({ code: 200, msg: null, success: true, data: { level: null, limits: [] } })
      })
    });
    const r1 = await zhipuQuotaAdapter.read(okNulls, { credentials: { apiKey: "k" } });
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.value.plan).toBeUndefined();
    }

    const errNullMsg = createMemoryPlatform({
      now: () => NOW,
      fetch: async () => ({
        status: 200,
        headers: {},
        body: JSON.stringify({ code: 1001, msg: null, success: false })
      })
    });
    const r2 = await zhipuQuotaAdapter.read(errNullMsg, { credentials: { apiKey: "k" } });
    expect(r2.ok ? "" : r2.error._tag).toBe("QuotaUnauthenticated");
  });
});
