import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  isEaccesError,
  QuotaAbortedError,
  raceAbort,
  withQuotaDeadline,
  type QuotaBalance,
  type QuotaError,
  type QuotaPlatform,
  type QuotaReading,
  type QuotaWindow
} from "@rivus/agent-kit-quota/spi";
import * as z from "zod/mini";

import { CODEX_ID } from "../facts.js";
import { buildCodexWindow, mapCodexCredits, mapCodexSpendControl, normalizeCodexPlan } from "./format.js";
import { drainStream, exchangeAppServerEnvelopes, type RpcEnvelopeData } from "./rpc.js";

const CodexAccount = z.looseObject({
  type: z.string(),
  email: z.optional(z.nullable(z.string())),
  planType: z.optional(z.nullable(z.string()))
});

const GetAccountResult = z.looseObject({
  account: z.optional(z.nullable(CodexAccount)),
  userId: z.optional(z.nullable(z.string())),
  requiresOpenaiAuth: z.optional(z.boolean()),
  workspaceRouting: z.optional(z.nullable(z.looseObject({ chatgptAccountId: z.optional(z.string()) })))
});

const RpcWindow = z.looseObject({
  usedPercent: z.number(),
  windowDurationMins: z.optional(z.nullable(z.number())),
  resetsAt: z.optional(z.nullable(z.number()))
});

const RpcCredits = z.looseObject({
  hasCredits: z.boolean(),
  unlimited: z.boolean(),
  balance: z.optional(z.nullable(z.string()))
});

const RpcSpendControl = z.looseObject({
  limit: z.string(),
  used: z.optional(z.nullable(z.string())),
  remainingPercent: z.optional(z.nullable(z.number())),
  resetsAt: z.optional(z.nullable(z.number())),
  unit: z.optional(z.nullable(z.string()))
});

const RpcSnapshot = z.looseObject({
  limitId: z.optional(z.nullable(z.string())),
  limitName: z.optional(z.nullable(z.string())),
  planType: z.optional(z.nullable(z.string())),
  primary: z.optional(z.nullable(RpcWindow)),
  secondary: z.optional(z.nullable(RpcWindow)),
  credits: z.optional(z.nullable(RpcCredits)),
  individualLimit: z.optional(z.nullable(RpcSpendControl))
});

const GetRateLimitsResult = z.looseObject({
  accountId: z.optional(z.nullable(z.string())),
  rateLimits: RpcSnapshot,
  rateLimitsByLimitId: z.optional(z.nullable(z.record(z.string(), RpcSnapshot)))
});

function mapRpcWindow(
  raw: z.output<typeof RpcWindow>,
  idPrefix: string,
  slot: "primary" | "secondary",
  group: string | undefined
): QuotaWindow {
  return buildCodexWindow({
    idPrefix,
    slot,
    group,
    usedPercent: raw.usedPercent,
    windowMinutes: raw.windowDurationMins,
    resetsAtSec: raw.resetsAt
  });
}

function pushRpcSnapshot(
  snapshot: z.output<typeof RpcSnapshot>,
  idPrefix: string,
  group: string | undefined,
  windows: QuotaWindow[],
  balances: QuotaBalance[]
): void {
  if (snapshot.primary !== undefined && snapshot.primary !== null) {
    windows.push(mapRpcWindow(snapshot.primary, idPrefix, "primary", group));
  }
  if (snapshot.secondary !== undefined && snapshot.secondary !== null) {
    windows.push(mapRpcWindow(snapshot.secondary, idPrefix, "secondary", group));
  }
  if (snapshot.credits !== undefined && snapshot.credits !== null) {
    const id = idPrefix === "" ? "credits" : `${idPrefix}:credits`;
    const balance = mapCodexCredits(
      id,
      snapshot.credits.hasCredits,
      snapshot.credits.unlimited,
      snapshot.credits.balance
    );
    if (balance !== undefined) {
      balances.push(balance);
    }
  }
  const lim = snapshot.individualLimit;
  if (lim !== undefined && lim !== null) {
    const spend = mapCodexSpendControl(idPrefix, group, lim);
    if (spend !== undefined) {
      windows.push(spend);
    }
  }
}

interface AccountCheckInfo {
  readonly accountId: string | undefined;
  readonly accountType: string | undefined;
  readonly planType: string | undefined;
}

function checkCodexAccount(accountEnvelope: RpcEnvelopeData | undefined): Result<AccountCheckInfo, QuotaError> {
  if (accountEnvelope?.result === undefined) {
    return ok({ accountId: undefined, accountType: undefined, planType: undefined });
  }
  const parsed = z.safeParse(GetAccountResult, accountEnvelope.result);
  if (!parsed.success) {
    return ok({ accountId: undefined, accountType: undefined, planType: undefined });
  }
  const acct = parsed.data.account;
  if ((acct === undefined || acct === null) && parsed.data.requiresOpenaiAuth === true) {
    return err({
      _tag: "QuotaUnauthenticated",
      provider: CODEX_ID,
      message: "Codex account authentication required"
    });
  }
  const rawId =
    parsed.data.workspaceRouting?.chatgptAccountId ?? parsed.data.userId ?? parsed.data.account?.email ?? undefined;
  return ok({
    accountId: rawId === "" ? undefined : rawId,
    accountType: acct?.type,
    planType: acct?.planType ?? undefined
  });
}

function unsupportedAccountError(accountType: string | undefined): QuotaError {
  return {
    _tag: "QuotaAccountUnsupported",
    provider: CODEX_ID,
    reason: `Codex account type "${accountType}" has no subscription rate limits`
  };
}

function parseLimitsEnvelope(
  limitsEnvelope: RpcEnvelopeData | undefined,
  isNonChatgpt: boolean,
  accountType: string | undefined
): Result<z.output<typeof GetRateLimitsResult>, QuotaError> {
  if (limitsEnvelope === undefined) {
    return err(
      isNonChatgpt
        ? unsupportedAccountError(accountType)
        : {
            _tag: "QuotaUnavailable",
            provider: CODEX_ID,
            message: "codex app-server closed before returning rate limits"
          }
    );
  }
  if (limitsEnvelope.error !== undefined) {
    if (isNonChatgpt) {
      return err(unsupportedAccountError(accountType));
    }
    const msg = limitsEnvelope.error.message ?? "RPC error reading rate limits";
    const _tag = /auth|sign in|login/i.test(msg) ? "QuotaUnauthenticated" : "QuotaUnavailable";
    return err({ _tag, provider: CODEX_ID, message: msg });
  }
  const parsedLimits = z.safeParse(GetRateLimitsResult, limitsEnvelope.result);
  if (!parsedLimits.success) {
    return err(
      isNonChatgpt
        ? unsupportedAccountError(accountType)
        : {
            _tag: "QuotaInvalidResponse",
            provider: CODEX_ID,
            message: "codex app-server rate limits response did not match schema"
          }
    );
  }
  return ok(parsedLimits.data);
}

function collectRateLimitItems(data: z.output<typeof GetRateLimitsResult>): {
  windows: QuotaWindow[];
  balances: QuotaBalance[];
} {
  const windows: QuotaWindow[] = [];
  const balances: QuotaBalance[] = [];
  const primary = data.rateLimits;
  const primaryId = primary.limitId?.trim() || "codex";
  const primaryPrefix = primaryId === "codex" ? "" : primaryId;
  const primaryGroup = primaryId === "codex" ? undefined : primary.limitName?.trim() || primaryId;
  pushRpcSnapshot(primary, primaryPrefix, primaryGroup, windows, balances);

  const byId = data.rateLimitsByLimitId;
  if (byId !== undefined && byId !== null) {
    for (const [limitId, snapshot] of Object.entries(byId)) {
      if (limitId === primaryId) {
        continue;
      }
      const prefix = limitId === "codex" ? "" : limitId;
      const group = limitId === "codex" ? undefined : snapshot.limitName?.trim() || limitId;
      pushRpcSnapshot(snapshot, prefix, group, windows, balances);
    }
  }
  return { windows, balances };
}

function buildAppServerReading(
  accountEnvelope: RpcEnvelopeData | undefined,
  limitsEnvelope: RpcEnvelopeData | undefined,
  observedAtMs: number
): Result<QuotaReading, QuotaError> {
  const accountCheck = checkCodexAccount(accountEnvelope);
  if (!accountCheck.ok) {
    return accountCheck;
  }
  const { accountId: fallbackAccountId, accountType, planType: accountPlan } = accountCheck.value;
  const isNonChatgpt = accountType !== undefined && accountType !== "chatgpt";
  const parsedLimits = parseLimitsEnvelope(limitsEnvelope, isNonChatgpt, accountType);
  if (!parsedLimits.ok) {
    return parsedLimits;
  }

  const { windows, balances } = collectRateLimitItems(parsedLimits.value);
  if (isNonChatgpt && windows.length === 0 && balances.length === 0) {
    return err(unsupportedAccountError(accountType));
  }

  const limitsAccountId = parsedLimits.value.accountId?.trim();
  const accountId = limitsAccountId !== undefined && limitsAccountId !== "" ? limitsAccountId : fallbackAccountId;
  return ok(
    definedFields({
      provider: CODEX_ID,
      accountId,
      plan: normalizeCodexPlan(parsedLimits.value.rateLimits.planType) ?? normalizeCodexPlan(accountPlan),
      observedAtMs,
      source: "live" as const,
      windows,
      balances
    })
  );
}

/** Reads live account and rate-limit snapshots from `codex app-server` over stdio JSON-RPC. */
export async function readCodexViaAppServer(
  platform: QuotaPlatform,
  executable: string,
  codexHome: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Result<QuotaReading, QuotaError>> {
  const spawn = platform.process.spawn;
  if (spawn === undefined) {
    return err({
      _tag: "QuotaUnavailable",
      provider: CODEX_ID,
      message: "this platform does not support spawning codex app-server"
    });
  }
  return withQuotaDeadline(CODEX_ID, timeoutMs, signal, async (stepSignal) => {
    const controller = new AbortController();
    const onAbort = (): void => {
      controller.abort();
    };
    stepSignal.addEventListener("abort", onAbort, { once: true });
    let child: ReturnType<typeof spawn> | undefined;
    let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let stderrReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      child = spawn(executable, ["app-server"], {
        cwd: platform.home,
        env: { ...platform.env, CODEX_HOME: codexHome },
        signal: controller.signal
      });
      stderrReader = drainStream(child.stderr);
      writer = child.stdin.getWriter();
      reader = child.stdout.getReader();
      let spawnError: unknown;
      const hasSpawnError = { set: false };
      const spawnFailure = new Promise<never>((_resolve, reject) => {
        child?.exited.then(
          () => undefined,
          (error: unknown) => {
            spawnError = error;
            hasSpawnError.set = true;
            reject(error);
          }
        );
      });
      const exchange = exchangeAppServerEnvelopes(writer, reader);
      exchange.catch(() => undefined);
      spawnFailure.catch(() => undefined);
      const { account, limits } = await raceAbort(Promise.race([exchange, spawnFailure]), stepSignal);
      if (hasSpawnError.set && (account === undefined || limits === undefined)) {
        throw spawnError;
      }
      return buildAppServerReading(account, limits, platform.clock.now());
    } catch (error) {
      if (error instanceof QuotaAbortedError || stepSignal.aborted) {
        throw error;
      }
      const rawMsg = error instanceof Error ? error.message : String(error);
      const message = isEaccesError(error) && !/\bEACCES\b/.test(rawMsg) ? `EACCES: ${rawMsg}` : rawMsg;
      return err({ _tag: "QuotaUnavailable", provider: CODEX_ID, message });
    } finally {
      stepSignal.removeEventListener("abort", onAbort);
      controller.abort();
      writer?.close().catch(() => undefined);
      reader?.cancel().catch(() => undefined);
      stderrReader?.cancel().catch(() => undefined);
      try {
        child?.kill("SIGTERM");
      } catch {
        // Child already exited.
      }
    }
  });
}
