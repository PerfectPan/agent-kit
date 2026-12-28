import { err, homeFromRule, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  DEFAULT_QUOTA_TIMEOUT_MS,
  findExecutableCandidates,
  withQuotaDeadline,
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
  if (live.ok || signal?.aborted === true) {
    return true;
  }
  const tag = live.error._tag;
  return tag === "QuotaAccountUnsupported" || tag === "QuotaUnauthenticated" || tag === "QuotaTimeout";
}

function isRetryableEacces(result: Result<QuotaReading, QuotaError>): boolean {
  return !result.ok && result.error._tag === "QuotaUnavailable" && /\bEACCES\b/.test(result.error.message);
}

function normalizeTimeout(
  result: Result<QuotaReading, QuotaError>,
  timeoutMs: number
): Result<QuotaReading, QuotaError> {
  if (!result.ok && result.error._tag === "QuotaTimeout") {
    return err({ _tag: "QuotaTimeout", provider: CODEX_ID, timeoutMs });
  }
  return result;
}

export const codexQuota: QuotaAdapter = {
  specificationVersion: "quota-v1",
  provider: CODEX_ID,
  async read(platform: QuotaPlatform, options?: QuotaReadOptions): Promise<Result<QuotaReading, QuotaError>> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_QUOTA_TIMEOUT_MS;
    const codexHome = resolveCodexHome(platform, options);
    const allowFallback = options?.allowLogFallback !== false;

    return withQuotaDeadline(CODEX_ID, timeoutMs, options?.signal, async (stepSignal, remainingMs) => {
      const candidates = await findExecutableCandidates(platform, CODEX_ID, stepSignal);
      if (candidates.length > 0 && platform.process.spawn !== undefined) {
        let live: Result<QuotaReading, QuotaError> = err({
          _tag: "QuotaUnavailable",
          provider: CODEX_ID,
          message: "codex binary not found on PATH"
        });
        for (const executable of candidates) {
          live = await readCodexViaAppServer(platform, executable, codexHome, remainingMs(), stepSignal);
          if (stepSignal.aborted) {
            return err({ _tag: "QuotaTimeout", provider: CODEX_ID, timeoutMs });
          }
          if (!isRetryableEacces(live)) {
            break;
          }
        }
        if (shouldReturnLiveResult(live, stepSignal) || !allowFallback) {
          return normalizeTimeout(live, timeoutMs);
        }
        const fallback = normalizeTimeout(
          await readCodexFromLogs(platform, codexHome, stepSignal, remainingMs()),
          timeoutMs
        );
        return fallback.ok || fallback.error._tag === "QuotaTimeout" ? fallback : live;
      }

      if (!allowFallback) {
        const message =
          candidates.length > 0
            ? "this platform does not support spawning codex app-server"
            : "codex binary not found on PATH";
        return err({ _tag: "QuotaUnavailable", provider: CODEX_ID, message });
      }
      return normalizeTimeout(await readCodexFromLogs(platform, codexHome, stepSignal, remainingMs()), timeoutMs);
    });
  }
};
