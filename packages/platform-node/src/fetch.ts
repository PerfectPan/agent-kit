import type { PlatformFetch, PlatformHttpRequest, PlatformHttpResponse } from "@rivus/agent-kit-platform/public";

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

async function readBoundedText(response: Response): Promise<string> {
  if (response.body === null) {
    return "";
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return body + decoder.decode();
      }
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`response body exceeded ${MAX_RESPONSE_BYTES} bytes`);
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Performs an HTTP request using `globalThis.fetch`, enforcing `timeoutMs` alongside an optional caller
 * `AbortSignal` and normalizing response header keys to lowercase plain strings.
 */
export const nodeFetch: PlatformFetch = async (
  url: string,
  options: PlatformHttpRequest
): Promise<PlatformHttpResponse> => {
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? Math.ceil(options.timeoutMs) : 1;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
  const init: RequestInit = { method: options.method ?? "GET", signal };
  if (options.headers !== undefined) {
    init.headers = options.headers;
  }
  if (options.body !== undefined) {
    init.body = options.body;
  }
  const response = await globalThis.fetch(url, init);
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return {
    status: response.status,
    headers,
    body: await readBoundedText(response)
  };
};
