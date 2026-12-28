import { err, homeFromRule, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  DEFAULT_QUOTA_TIMEOUT_MS,
  findExecutableCandidates,
  isEaccesError,
  raceAbort,
  withQuotaDeadline,
  type QuotaAdapter,
  type QuotaError,
  type QuotaPlatform,
  type QuotaReadOptions,
  type QuotaReading
} from "@rivus/agent-kit-quota/spi";

import { AGY_COMMAND, AGY_HOME, AGY_ID, HOME_ENV } from "./facts.js";
import { classifyAgyErrorMessage, parseAgyUsageOutput } from "./quota/parse.js";

function classifyAgyExitFailure(
  code: number | null,
  signal: string | null,
  stdout: string,
  stderr: string
): QuotaError {
  return classifyAgyErrorMessage(`${stderr}\n${stdout}`, `agy usage exited with status ${code ?? signal ?? "unknown"}`);
}

export const agyQuota: QuotaAdapter = {
  specificationVersion: "quota-v1",
  provider: AGY_ID,
  async read(platform: QuotaPlatform, options?: QuotaReadOptions): Promise<Result<QuotaReading, QuotaError>> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_QUOTA_TIMEOUT_MS;
    return withQuotaDeadline(AGY_ID, timeoutMs, options?.signal, async (stepSignal, remainingMs) => {
      const candidates = await findExecutableCandidates(platform, AGY_COMMAND, stepSignal);
      if (candidates.length === 0) {
        return err({ _tag: "QuotaUnavailable", provider: AGY_ID, message: "agy binary not found on PATH" });
      }
      const customHome = options?.credentials?.home;
      const env =
        customHome !== undefined && customHome !== ""
          ? { ...platform.env, [HOME_ENV]: customHome }
          : { ...platform.env, [HOME_ENV]: homeFromRule(AGY_ID, AGY_HOME, platform).path };
      let result;
      let lastError: unknown;
      for (const executable of candidates) {
        try {
          result = await raceAbort(
            platform.process.run(executable, ["usage", "--json"], {
              timeoutMs: remainingMs(),
              env,
              signal: stepSignal
            }),
            stepSignal
          );
          lastError = undefined;
          break;
        } catch (error) {
          if (stepSignal.aborted) {
            return err({ _tag: "QuotaTimeout", provider: AGY_ID, timeoutMs });
          }
          lastError = error;
          if (!isEaccesError(error)) {
            break;
          }
        }
      }
      if (result === undefined) {
        return err({
          _tag: "QuotaUnavailable",
          provider: AGY_ID,
          message: lastError instanceof Error ? lastError.message : String(lastError)
        });
      }
      if (result.timedOut) {
        return err({ _tag: "QuotaTimeout", provider: AGY_ID, timeoutMs });
      }
      if (result.code !== 0) {
        return err(classifyAgyExitFailure(result.code, result.signal, result.stdout, result.stderr));
      }
      return parseAgyUsageOutput(result.stdout, platform.clock.now());
    });
  }
};
