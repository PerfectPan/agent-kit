import { err, type Result } from "@rivus/agent-kit-catalog/public";

import type { QuotaError } from "../../domain/quota/value-objects/quota.js";
import { DEFAULT_QUOTA_TIMEOUT_MS } from "./http.js";

const MAX_TIMEOUT_MS = 2_147_483_647;

function clampBudgetMs(timeoutMs: number): number {
  if (Number.isNaN(timeoutMs)) {
    return Math.max(1, DEFAULT_QUOTA_TIMEOUT_MS);
  }
  if (timeoutMs === Number.POSITIVE_INFINITY) {
    return MAX_TIMEOUT_MS;
  }
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, timeoutMs));
}

/** Internal sentinel thrown when a quota step is interrupted by a deadline or caller `AbortSignal`. */
export class QuotaAbortedError extends Error {
  constructor() {
    super("Quota operation aborted");
    this.name = "QuotaAbortedError";
  }
}

/** Races `promise` against `signal` abort, suppressing late rejections from the abandoned promise. */
export async function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) {
    return promise;
  }
  if (signal.aborted) {
    promise.catch(() => undefined);
    throw new QuotaAbortedError();
  }
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          promise.catch(() => undefined);
          reject(new QuotaAbortedError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
      })
    ]);
  } finally {
    if (onAbort !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

/**
 * Runs `fn` under a single combined timeout and caller `AbortSignal` budget.
 * Maps `QuotaAbortedError` (and any error thrown once the step signal aborts) to `QuotaTimeout`.
 */
export async function withQuotaDeadline<T>(
  provider: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  fn: (stepSignal: AbortSignal, remainingMs: () => number) => Promise<Result<T, QuotaError>>
): Promise<Result<T, QuotaError>> {
  if (signal?.aborted) {
    return err({ _tag: "QuotaTimeout", provider, timeoutMs });
  }
  const budgetMs = clampBudgetMs(timeoutMs);
  const deadlineAt = performance.now() + budgetMs;
  const controller = new AbortController();
  const remainingMs = (): number => Math.max(1, Math.ceil(deadlineAt - performance.now()));

  const onAbort = (): void => {
    controller.abort();
  };
  if (signal !== undefined) {
    signal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort();
  }, budgetMs);

  try {
    return await fn(controller.signal, remainingMs);
  } catch (error) {
    if (error instanceof QuotaAbortedError || controller.signal.aborted) {
      return err({ _tag: "QuotaTimeout", provider, timeoutMs });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (signal !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}
