import { err, homeFromRule, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  DEFAULT_QUOTA_TIMEOUT_MS,
  findExecutable,
  type QuotaAdapter,
  type QuotaError,
  type QuotaPlatform,
  type QuotaReadOptions,
  type QuotaReading
} from "@rivus/agent-kit-quota/spi";

import { CODEX_HOME, CODEX_ID } from "./facts.js";
import { readCodexViaAppServer } from "./quota/app-server.js";
import { readCodexFromLogs } from "./quota/logs.js";

function resolveCodexHome(platform: QuotaPlatform, options?: QuotaReadOptions): string {
  const custom = options?.credentials?.home;
  if (custom !== undefined && custom !== "") {
    return custom;
  }
  return homeFromRule(CODEX_ID, CODEX_HOME, platform).path;
}

function shouldReturnLiveResult(live: Result<QuotaReading, QuotaError>, signal?: AbortSignal): boolean {
  return live.ok || live.error._tag === "QuotaAccountUnsupported" || signal?.aborted === true;
}

export const codexQuota: QuotaAdapter = {
  specificationVersion: "quota-v1",
  provider: CODEX_ID,
  async read(platform: QuotaPlatform, options?: QuotaReadOptions): Promise<Result<QuotaReading, QuotaError>> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_QUOTA_TIMEOUT_MS;
    const signal = options?.signal;
    if (signal?.aborted) {
      return err({ _tag: "QuotaTimeout", provider: CODEX_ID, timeoutMs });
    }
    const codexHome = resolveCodexHome(platform, options);
    const allowFallback = options?.allowLogFallback !== false;

    const executable = await findExecutable(platform, CODEX_ID);
    if (executable !== undefined && platform.process.spawn !== undefined) {
      const live = await readCodexViaAppServer(platform, executable, codexHome, timeoutMs, signal);
      if (shouldReturnLiveResult(live, signal) || !allowFallback) {
        return live;
      }
      const fallback = await readCodexFromLogs(platform, codexHome, signal, timeoutMs);
      return fallback.ok || fallback.error._tag === "QuotaTimeout" ? fallback : live;
    }

    if (!allowFallback) {
      return err({ _tag: "QuotaUnavailable", provider: CODEX_ID, message: "codex binary not found on PATH" });
    }
    return readCodexFromLogs(platform, codexHome, signal, timeoutMs);
  }
};
