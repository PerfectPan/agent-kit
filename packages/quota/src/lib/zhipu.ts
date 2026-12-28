import { definedFields, err, ok, type Result } from "@rivus/agent-kit-catalog/public";
import * as z from "zod/mini";

import {
  clampPercent,
  parseQuotaPayload,
  type QuotaError,
  type QuotaReadOptions,
  type QuotaReading,
  type QuotaUnit,
  type QuotaWindow
} from "./quota.js";

const ZHIPU_CN_URL = "https://open.bigmodel.cn/api/monitor/usage/quota/limit";
const ZHIPU_GLOBAL_URL = "https://api.z.ai/api/monitor/usage/quota/limit";

export const ZHIPU_QUOTA_ID = "zhipu";

const ZhipuLimitItem = z.looseObject({
  type: z.string(),
  unit: z.optional(z.number()),
  number: z.optional(z.number()),
  usage: z.optional(z.number()),
  currentValue: z.optional(z.number()),
  remaining: z.optional(z.number()),
  percentage: z.optional(z.number()),
  nextResetTime: z.optional(z.nullable(z.number()))
});

const ZhipuResponse = z.looseObject({
  code: z.optional(z.number()),
  msg: z.optional(z.nullable(z.string())),
  success: z.optional(z.boolean()),
  data: z.optional(
    z.nullable(
      z.looseObject({
        level: z.optional(z.nullable(z.string())),
        limits: z.optional(z.nullable(z.array(ZhipuLimitItem)))
      })
    )
  )
});

function finiteOrUndefined(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) ? value : undefined;
}

interface WindowDescriptor {
  readonly id: string;
  readonly label: string;
  readonly group?: string;
  readonly windowSeconds: number | null;
  readonly unit: QuotaUnit;
}

function classifyZhipuWindow(item: z.output<typeof ZhipuLimitItem>): WindowDescriptor | undefined {
  if (item.type === "TIME_LIMIT") {
    return {
      id: item.unit === 5 ? "mcp-1mo" : `time-${item.unit ?? "custom"}`,
      label: item.unit === 5 ? "MCP 1mo" : "Tool quota",
      group: "MCP",
      windowSeconds: item.unit === 5 ? 2_592_000 : null,
      unit: "requests"
    };
  }
  if (item.type !== "TOKENS_LIMIT" && item.type !== "CREDIT_LIMIT") {
    return undefined;
  }
  const unit: QuotaUnit = item.type === "TOKENS_LIMIT" ? "tokens" : "credits";
  if (item.unit === 3) {
    return { id: "5h", label: "5h", windowSeconds: 18_000, unit };
  }
  if (item.unit === 6) {
    return { id: "7d", label: "7d", windowSeconds: 604_800, unit };
  }
  const span = finiteOrUndefined(item.number) ?? 1;
  return {
    id: `${item.type.toLowerCase()}-${item.unit ?? "custom"}-${span}`,
    label: item.type === "CREDIT_LIMIT" ? "Credits" : "Tokens",
    windowSeconds: null,
    unit
  };
}

function mapZhipuWindow(item: z.output<typeof ZhipuLimitItem>): QuotaWindow | undefined {
  const desc = classifyZhipuWindow(item);
  if (desc === undefined) {
    return undefined;
  }
  const usedPercent = item.percentage === undefined ? null : clampPercent(item.percentage);
  const remainingPercent = usedPercent === null ? null : Math.max(0, Math.min(100, 100 - usedPercent));
  const rawLimit = finiteOrUndefined(item.usage);
  const limit = rawLimit !== undefined && rawLimit > 0 ? rawLimit : undefined;
  const used = limit === undefined ? undefined : finiteOrUndefined(item.currentValue);
  const remaining = limit === undefined ? undefined : finiteOrUndefined(item.remaining);
  const rawReset = finiteOrUndefined(item.nextResetTime ?? undefined);
  const resetsAtMs = rawReset !== undefined && rawReset > 0 ? rawReset : null;

  return definedFields({
    id: desc.id,
    label: desc.label,
    group: desc.group,
    windowSeconds: desc.windowSeconds,
    remainingPercent,
    usedPercent,
    remaining,
    limit,
    used,
    unit: desc.unit,
    resetsAtMs
  });
}

export function zhipuEndpoint(options?: QuotaReadOptions): string {
  const override = options?.credentials?.baseUrl;
  if (override !== undefined && override !== "") {
    const normalized = override.replace(/\/+$/, "");
    return normalized.endsWith("/api/monitor/usage/quota/limit")
      ? normalized
      : `${normalized}/api/monitor/usage/quota/limit`;
  }
  return options?.credentials?.region === "global" ? ZHIPU_GLOBAL_URL : ZHIPU_CN_URL;
}

/** Parses a Zhipu BigModel / Z.ai GLM Coding Plan `/api/monitor/usage/quota/limit` JSON payload. */
export function parseZhipuQuotaResponse(
  provider: string,
  body: string,
  observedAtMs: number
): Result<QuotaReading, QuotaError> {
  const parsed = parseQuotaPayload(provider, body, ZhipuResponse, "response does not match quota limit schema");
  if (!parsed.ok) {
    return parsed;
  }
  const payload = parsed.value;
  if (payload.code === 401 || payload.code === 403 || payload.code === 1001 || payload.code === 1002) {
    return err({
      _tag: "QuotaUnauthenticated",
      provider,
      message: payload.msg ?? `authentication failed (code ${payload.code})`
    });
  }
  if (payload.success === false || (payload.code !== undefined && payload.code !== 200)) {
    return err({
      _tag: "QuotaUnavailable",
      provider,
      message: payload.msg ?? `API error (code ${payload.code ?? "unknown"})`
    });
  }
  const limits = payload.data?.limits;
  if (limits === undefined || limits === null) {
    return err({ _tag: "QuotaInvalidResponse", provider, message: "missing data.limits array" });
  }
  const windows: QuotaWindow[] = [];
  for (const item of limits) {
    const mapped = mapZhipuWindow(item);
    if (mapped !== undefined) {
      windows.push(mapped);
    }
  }
  const plan = payload.data?.level && payload.data.level.length > 0 ? payload.data.level : undefined;
  return ok(
    definedFields({
      provider,
      plan,
      observedAtMs,
      source: "live" as const,
      windows,
      balances: []
    })
  );
}
