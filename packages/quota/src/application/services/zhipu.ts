import { parseZhipuQuotaResponse } from "../../domain/quota/adapters/zhipu.js";
import type { QuotaReadOptions } from "../../domain/quota/value-objects/quota.js";
import type { QuotaAdapter } from "../spi.js";
import { createApiKeyQuotaAdapter } from "./http.js";

const ZHIPU_CN_URL = "https://open.bigmodel.cn/api/monitor/usage/quota/limit";
const ZHIPU_GLOBAL_URL = "https://api.z.ai/api/monitor/usage/quota/limit";

export const ZHIPU_QUOTA_ID = "zhipu";

function zhipuEndpoint(options?: QuotaReadOptions): string {
  const override = options?.credentials?.baseUrl;
  if (override !== undefined && override !== "") {
    const normalized = override.replace(/\/+$/, "");
    return normalized.endsWith("/api/monitor/usage/quota/limit")
      ? normalized
      : `${normalized}/api/monitor/usage/quota/limit`;
  }
  return options?.credentials?.region === "global" ? ZHIPU_GLOBAL_URL : ZHIPU_CN_URL;
}

// Per zai-org/zai-coding-plugins, /api/monitor/usage/quota/limit authenticates with the bare key.
export const zhipuQuotaAdapter: QuotaAdapter = createApiKeyQuotaAdapter({
  provider: ZHIPU_QUOTA_ID,
  label: "Zhipu GLM Coding Plan quota",
  endpoint: zhipuEndpoint,
  authorization: (apiKey) => apiKey,
  parse: parseZhipuQuotaResponse
});
