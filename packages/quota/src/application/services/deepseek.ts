import { parseDeepSeekBalanceResponse } from "../../domain/quota/adapters/deepseek.js";
import type { QuotaReadOptions } from "../../domain/quota/value-objects/quota.js";
import type { QuotaAdapter } from "../spi.js";
import { createApiKeyQuotaAdapter } from "./http.js";

const DEEPSEEK_BASE_URL = "https://api.deepseek.com";

export const DEEPSEEK_QUOTA_ID = "deepseek";

function deepSeekEndpoint(options?: QuotaReadOptions): string {
  const override = options?.credentials?.baseUrl;
  const base = override !== undefined && override !== "" ? override.replace(/\/+$/, "") : DEEPSEEK_BASE_URL;
  return base.endsWith("/user/balance") ? base : `${base}/user/balance`;
}

export const deepSeekQuotaAdapter: QuotaAdapter = createApiKeyQuotaAdapter({
  provider: DEEPSEEK_QUOTA_ID,
  label: "DeepSeek balance",
  endpoint: deepSeekEndpoint,
  authorization: (apiKey) => `Bearer ${apiKey}`,
  parse: parseDeepSeekBalanceResponse
});
