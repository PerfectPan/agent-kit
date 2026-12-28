import { err, ok, type Result } from "@rivus/agent-kit-catalog/public";
import type { PlatformHttpRequest, PlatformHttpResponse } from "@rivus/agent-kit-platform/public";

import { DEEPSEEK_QUOTA_ID, deepSeekEndpoint, parseDeepSeekBalanceResponse } from "../lib/deepseek.js";
import type { QuotaError, QuotaReadOptions, QuotaReading } from "../lib/quota.js";
import { ZHIPU_QUOTA_ID, parseZhipuQuotaResponse, zhipuEndpoint } from "../lib/zhipu.js";
import type { QuotaAdapter, QuotaPlatform } from "./read-quota.js";

export const DEFAULT_QUOTA_TIMEOUT_MS = 8_000;

function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

/** Issues an HTTP request through `platform.fetch` and maps failures and auth/rate-limit statuses to `QuotaError`. */
async function fetchQuotaJson(
  platform: QuotaPlatform,
  provider: string,
  url: string,
  request: PlatformHttpRequest
): Promise<Result<PlatformHttpResponse, QuotaError>> {
  if (platform.fetch === undefined) {
    return err({
      _tag: "QuotaUnavailable",
      provider,
      message: "this platform does not provide HTTP fetch"
    });
  }
  let response: PlatformHttpResponse;
  try {
    response = await platform.fetch(url, request);
  } catch (error) {
    if (request.signal?.aborted || isAbortLike(error)) {
      return err({ _tag: "QuotaTimeout", provider, timeoutMs: request.timeoutMs });
    }
    const message = error instanceof Error ? error.message : String(error);
    return err({ _tag: "QuotaUnavailable", provider, message });
  }
  if (response.status === 401 || response.status === 403) {
    return err({
      _tag: "QuotaUnauthenticated",
      provider,
      message: `HTTP ${response.status}`
    });
  }
  if (response.status === 429) {
    return err({
      _tag: "QuotaRateLimited",
      provider,
      message: "HTTP 429 rate limited"
    });
  }
  if (response.status < 200 || response.status >= 300) {
    return err({
      _tag: "QuotaUnavailable",
      provider,
      message: `HTTP ${response.status}`
    });
  }
  return ok(response);
}

function createApiKeyQuotaAdapter(config: {
  readonly provider: string;
  readonly label: string;
  readonly endpoint: (options?: QuotaReadOptions) => string;
  readonly authorization: (apiKey: string) => string;
  readonly parse: (provider: string, body: string, observedAtMs: number) => Result<QuotaReading, QuotaError>;
}): QuotaAdapter {
  return {
    specificationVersion: "quota-v1",
    provider: config.provider,
    async read(platform: QuotaPlatform, options?: QuotaReadOptions): Promise<Result<QuotaReading, QuotaError>> {
      const apiKey = options?.credentials?.apiKey?.trim();
      if (apiKey === undefined || apiKey === "") {
        return err({
          _tag: "QuotaNotConfigured",
          provider: config.provider,
          reason: `an API key is required to query ${config.label}`
        });
      }
      const timeoutMs = options?.timeoutMs ?? DEFAULT_QUOTA_TIMEOUT_MS;
      const baseRequest: PlatformHttpRequest = {
        method: "GET",
        headers: {
          Authorization: config.authorization(apiKey),
          Accept: "application/json",
          "Accept-Language": "en-US,en"
        },
        timeoutMs
      };
      const request = options?.signal === undefined ? baseRequest : { ...baseRequest, signal: options.signal };
      const response = await fetchQuotaJson(platform, config.provider, config.endpoint(options), request);
      if (!response.ok) {
        return response;
      }
      return config.parse(config.provider, response.value.body, platform.clock.now());
    }
  };
}

export const deepSeekQuotaAdapter: QuotaAdapter = createApiKeyQuotaAdapter({
  provider: DEEPSEEK_QUOTA_ID,
  label: "DeepSeek balance",
  endpoint: deepSeekEndpoint,
  authorization: (apiKey) => `Bearer ${apiKey}`,
  parse: parseDeepSeekBalanceResponse
});

// Per zai-org/zai-coding-plugins, /api/monitor/usage/quota/limit authenticates with the bare key.
export const zhipuQuotaAdapter: QuotaAdapter = createApiKeyQuotaAdapter({
  provider: ZHIPU_QUOTA_ID,
  label: "Zhipu GLM Coding Plan quota",
  endpoint: zhipuEndpoint,
  authorization: (apiKey) => apiKey,
  parse: parseZhipuQuotaResponse
});
