import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  clampPercent,
  type QuotaBalance,
  type QuotaError,
  type QuotaPlatform,
  type QuotaReading,
  type QuotaWindow
} from "@rivus/agent-kit-quota/spi";
import * as z from "zod/mini";

import { CODEX_ID } from "../facts.js";
import { codexWindowLabel, mapCodexCredits, normalizeCodexPlan, parseCodexBalanceNumber } from "./format.js";

const RpcEnvelope = z.looseObject({
  id: z.optional(z.union([z.number(), z.string()])),
  result: z.optional(z.unknown()),
  error: z.optional(z.looseObject({ code: z.optional(z.number()), message: z.optional(z.string()) }))
});

const CodexAccount = z.looseObject({
  type: z.string(),
  email: z.optional(z.nullable(z.string()))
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
  remainingPercent: z.number(),
  resetsAt: z.number(),
  unit: z.optional(z.string())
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
  rateLimits: RpcSnapshot,
  rateLimitsByLimitId: z.optional(z.nullable(z.record(z.string(), RpcSnapshot)))
});

type RpcEnvelopeData = z.output<typeof RpcEnvelope>;

function mapRpcWindow(
  raw: z.output<typeof RpcWindow>,
  idPrefix: string,
  slot: "primary" | "secondary",
  group: string | undefined,
  defaultMins: number
): QuotaWindow {
  const mins = raw.windowDurationMins ?? defaultMins;
  const windowSeconds = Number.isFinite(mins) && mins > 0 ? Math.round(mins * 60) : null;
  const usedPercent = clampPercent(raw.usedPercent);
  const remainingPercent = usedPercent === null ? null : Math.max(0, Math.min(100, 100 - usedPercent));
  const resetsAtMs =
    typeof raw.resetsAt === "number" && Number.isFinite(raw.resetsAt) ? Math.round(raw.resetsAt * 1000) : null;
  const baseLabel = codexWindowLabel(windowSeconds, slot === "primary" ? "5h" : "7d");
  const id = idPrefix === "" ? baseLabel : `${idPrefix}:${slot}`;
  return definedFields({
    id,
    label: baseLabel,
    group,
    windowSeconds,
    remainingPercent,
    usedPercent,
    resetsAtMs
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
    windows.push(mapRpcWindow(snapshot.primary, idPrefix, "primary", group, 300));
  }
  if (snapshot.secondary !== undefined && snapshot.secondary !== null) {
    windows.push(mapRpcWindow(snapshot.secondary, idPrefix, "secondary", group, 10_080));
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
  if (lim !== undefined && lim !== null && lim.limit !== "unlimited") {
    const remPct = clampPercent(lim.remainingPercent);
    windows.push(
      definedFields({
        id: idPrefix === "" ? "spend-limit" : `${idPrefix}:spend-limit`,
        label: "Spend",
        group,
        windowSeconds: null,
        remainingPercent: remPct,
        usedPercent: remPct === null ? null : Math.max(0, Math.min(100, 100 - remPct)),
        limit: parseCodexBalanceNumber(lim.limit) ?? undefined,
        unit: "credits" as const,
        resetsAtMs: Number.isFinite(lim.resetsAt) ? Math.round(lim.resetsAt * 1000) : null
      })
    );
  }
}

function parseEnvelopeLine(line: string): RpcEnvelopeData | undefined {
  if (line === "") {
    return undefined;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(line);
  } catch {
    return undefined;
  }
  const env = z.safeParse(RpcEnvelope, parsedJson);
  return env.success ? env.data : undefined;
}

function recordEnvelope(
  line: string,
  state: { account: RpcEnvelopeData | undefined; limits: RpcEnvelopeData | undefined }
): void {
  const env = parseEnvelopeLine(line);
  if (env?.id === 2) {
    state.account = env;
  } else if (env?.id === 3) {
    state.limits = env;
  }
}

async function readAppServerEnvelopes(
  reader: ReadableStreamDefaultReader<Uint8Array>
): Promise<{ account: RpcEnvelopeData | undefined; limits: RpcEnvelopeData | undefined }> {
  const decoder = new TextDecoder();
  const state: { account: RpcEnvelopeData | undefined; limits: RpcEnvelopeData | undefined } = {
    account: undefined,
    limits: undefined
  };
  let buffer = "";

  while (state.account === undefined || state.limits === undefined) {
    const chunk = await reader.read();
    if (chunk.done) {
      buffer += decoder.decode();
      const tail = buffer.trim();
      if (tail !== "") {
        recordEnvelope(tail, state);
      }
      break;
    }
    buffer += decoder.decode(chunk.value, { stream: true });
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) {
        break;
      }
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      recordEnvelope(line, state);
    }
  }
  return state;
}

function checkCodexAccount(accountEnvelope: RpcEnvelopeData | undefined): Result<string | undefined, QuotaError> {
  if (accountEnvelope?.result === undefined) {
    return ok(undefined);
  }
  const parsed = z.safeParse(GetAccountResult, accountEnvelope.result);
  if (!parsed.success) {
    return ok(undefined);
  }
  const acct = parsed.data.account;
  if (acct !== undefined && acct !== null && acct.type !== "chatgpt") {
    return err({
      _tag: "QuotaAccountUnsupported",
      provider: CODEX_ID,
      reason: `Codex account type "${acct.type}" has no subscription rate limits`
    });
  }
  if ((acct === undefined || acct === null) && parsed.data.requiresOpenaiAuth === true) {
    return err({
      _tag: "QuotaUnauthenticated",
      provider: CODEX_ID,
      message: "Codex account authentication required"
    });
  }
  const rawId =
    parsed.data.workspaceRouting?.chatgptAccountId ?? parsed.data.userId ?? parsed.data.account?.email ?? undefined;
  return ok(rawId === "" ? undefined : rawId);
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
  if (limitsEnvelope === undefined) {
    return err({
      _tag: "QuotaUnavailable",
      provider: CODEX_ID,
      message: "codex app-server closed before returning rate limits"
    });
  }
  if (limitsEnvelope.error !== undefined) {
    const msg = limitsEnvelope.error.message ?? "RPC error reading rate limits";
    const _tag = /auth|sign in|login/i.test(msg) ? "QuotaUnauthenticated" : "QuotaUnavailable";
    return err({ _tag, provider: CODEX_ID, message: msg });
  }
  const parsedLimits = z.safeParse(GetRateLimitsResult, limitsEnvelope.result);
  if (!parsedLimits.success) {
    return err({
      _tag: "QuotaInvalidResponse",
      provider: CODEX_ID,
      message: "codex app-server rate limits response did not match schema"
    });
  }

  const windows: QuotaWindow[] = [];
  const balances: QuotaBalance[] = [];
  const primary = parsedLimits.data.rateLimits;
  pushRpcSnapshot(primary, "", undefined, windows, balances);

  const byId = parsedLimits.data.rateLimitsByLimitId;
  if (byId !== undefined && byId !== null) {
    for (const [limitId, snapshot] of Object.entries(byId)) {
      if (limitId === primary.limitId || (primary.limitId == null && limitId === "codex")) {
        continue;
      }
      pushRpcSnapshot(snapshot, limitId, snapshot.limitName ?? limitId, windows, balances);
    }
  }

  return ok(
    definedFields({
      provider: CODEX_ID,
      accountId: accountCheck.value,
      plan: normalizeCodexPlan(primary.planType),
      observedAtMs,
      source: "live" as const,
      windows,
      balances
    })
  );
}

class AppServerStoppedError extends Error {}

/** Reads live account and rate-limit snapshots from `codex app-server` over stdio JSON-RPC. */
export async function readCodexViaAppServer(
  platform: QuotaPlatform,
  executable: string,
  codexHome: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Result<QuotaReading, QuotaError>> {
  if (signal?.aborted) {
    return err({ _tag: "QuotaTimeout", provider: CODEX_ID, timeoutMs });
  }
  const spawn = platform.process.spawn;
  if (spawn === undefined) {
    return err({
      _tag: "QuotaUnavailable",
      provider: CODEX_ID,
      message: "this platform does not support spawning codex app-server"
    });
  }

  const controller = new AbortController();
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  try {
    child = spawn(executable, ["app-server"], {
      cwd: platform.home,
      env: { ...platform.env, CODEX_HOME: codexHome },
      signal: controller.signal
    });
    writer = child.stdin.getWriter();
    reader = child.stdout.getReader();

    const activeWriter = writer;
    const activeReader = reader;
    const stopPromise = new Promise<never>((_resolve, reject) => {
      const stop = (reason: string): void => {
        controller.abort();
        reject(new AppServerStoppedError(reason));
      };
      timer = setTimeout(() => stop("timeout"), timeoutMs);
      if (signal !== undefined) {
        onAbort = () => stop("aborted");
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener("abort", onAbort, { once: true });
        }
      }
    });

    const exchange = (async () => {
      const send = (payload: unknown): Promise<void> =>
        activeWriter.write(encoder.encode(`${JSON.stringify(payload)}\n`));
      await send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { clientInfo: { name: "agent-kit", version: "1.0.0" } }
      });
      await send({ jsonrpc: "2.0", method: "initialized" });
      await send({ jsonrpc: "2.0", id: 2, method: "account/read", params: {} });
      await send({ jsonrpc: "2.0", id: 3, method: "account/rateLimits/read", params: null });
      return readAppServerEnvelopes(activeReader);
    })();

    const { account, limits } = await Promise.race([exchange, stopPromise]);
    return buildAppServerReading(account, limits, platform.clock.now());
  } catch (error) {
    if (error instanceof AppServerStoppedError || signal?.aborted) {
      return err({ _tag: "QuotaTimeout", provider: CODEX_ID, timeoutMs });
    }
    return err({
      _tag: "QuotaUnavailable",
      provider: CODEX_ID,
      message: error instanceof Error ? error.message : String(error)
    });
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (onAbort !== undefined && signal !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
    controller.abort();
    if (writer !== undefined) {
      writer.close().catch(() => undefined);
    }
    if (reader !== undefined) {
      reader.cancel().catch(() => undefined);
    }
    if (child !== undefined) {
      child.stderr.cancel().catch(() => undefined);
      try {
        child.kill("SIGTERM");
      } catch {
        // Child already exited.
      }
    }
  }
}
