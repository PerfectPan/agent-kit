import { err, ok } from "@rivus/agent-kit-catalog/public";
import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { readQuota } from "./quota.js";

describe("readQuota routing", () => {
  it("returns QuotaProviderUnsupported for unknown providers and prototype keys", async () => {
    const platform = createMemoryPlatform();

    const unknown = await readQuota(platform, "nonexistent");
    expect(unknown).toEqual(err({ _tag: "QuotaProviderUnsupported", provider: "nonexistent" }));

    const proto = await readQuota(platform, "toString");
    expect(proto).toEqual(err({ _tag: "QuotaProviderUnsupported", provider: "toString" }));
  });

  it("routes to custom providers and allows overriding built-in ids", async () => {
    const platform = createMemoryPlatform();
    const custom = {
      specificationVersion: "quota-v1" as const,
      provider: "custom-llm",
      async read() {
        return ok({
          provider: "custom-llm",
          observedAtMs: 123,
          source: "live" as const,
          windows: [],
          balances: []
        });
      }
    };
    const override = {
      ...custom,
      provider: "codex"
    };

    const customRes = await readQuota(platform, "custom-llm", { providers: [custom] });
    expect(customRes.ok).toBe(true);
    if (customRes.ok) {
      expect(customRes.value.provider).toBe("custom-llm");
      expect(customRes.value.observedAtMs).toBe(123);
    }

    const overrideRes = await readQuota(platform, "codex", { providers: [override] });
    expect(overrideRes.ok).toBe(true);
    if (overrideRes.ok) {
      expect(overrideRes.value.observedAtMs).toBe(123);
    }
  });
});
