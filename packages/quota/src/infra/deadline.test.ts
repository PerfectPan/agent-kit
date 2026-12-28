import { ok } from "@rivus/agent-kit-catalog/public";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { withQuotaDeadline } from "./deadline.js";
import { DEFAULT_QUOTA_TIMEOUT_MS } from "./http.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("withQuotaDeadline", () => {
  it("clamps non-finite, negative, and oversized timeoutMs values safely", async () => {
    vi.useFakeTimers();

    const nanRes = await withQuotaDeadline("p", Number.NaN, undefined, async (_s, remaining) => {
      expect(remaining()).toBeLessThanOrEqual(DEFAULT_QUOTA_TIMEOUT_MS);
      expect(remaining()).toBeGreaterThan(DEFAULT_QUOTA_TIMEOUT_MS - 100);
      return ok(1);
    });
    expect(nanRes.ok).toBe(true);

    const infRes = await withQuotaDeadline("p", Number.POSITIVE_INFINITY, undefined, async (_s, remaining) => {
      expect(remaining()).toBeLessThanOrEqual(2_147_483_647);
      expect(remaining()).toBeGreaterThan(2_147_480_000);
      return ok(2);
    });
    expect(infRes.ok).toBe(true);

    const negPending = withQuotaDeadline("p", -50, undefined, async (stepSignal) => {
      await new Promise<void>((resolve) => {
        stepSignal.addEventListener("abort", () => resolve(), { once: true });
      });
      return ok(3);
    });
    await vi.advanceTimersByTimeAsync(1);
    const negRes = await negPending;
    expect(negRes.ok).toBe(true);
  });
});
