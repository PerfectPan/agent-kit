import { definedFields } from "@rivus/agent-kit-catalog/spi";
import { clampPercent, type QuotaBalance, type QuotaUnit, type QuotaWindow } from "@rivus/agent-kit-quota/spi";

/** Input shape for a single Codex rate-limit window (normalized from RPC or log events). */
interface CodexWindowInput {
  readonly usedPercent: number;
  readonly windowMinutes?: number | null | undefined;
  readonly resetsAtSec?: number | null | undefined;
}

/** Input shape for a Codex credits balance (normalized from RPC or log events). */
interface CodexCreditsInput {
  readonly hasCredits: boolean;
  readonly unlimited: boolean;
  readonly balance?: string | number | null | undefined;
}

/** Input shape for a Codex spend-control limit (normalized from RPC or log events). */
interface CodexSpendControlInput {
  readonly limit: string;
  readonly used?: string | number | null | undefined;
  readonly remainingPercent?: number | null | undefined;
  readonly resetsAt?: number | null | undefined;
  readonly unit?: string | null | undefined;
}

/** Input shape for pushing one Codex rate-limit bucket into normalized window and balance arrays. */
export interface CodexRateLimitBucketInput {
  readonly idPrefix: string;
  readonly group: string | undefined;
  readonly primary: CodexWindowInput | null | undefined;
  readonly secondary: CodexWindowInput | null | undefined;
  readonly credits: CodexCreditsInput | null | undefined;
  readonly spend: CodexSpendControlInput | null | undefined;
}

/** Formats a quota window duration into a compact label such as `5h` or `7d`. */
function codexWindowLabel(seconds: number | null, fallback: string): string {
  if (seconds === null) {
    return fallback;
  }
  if (seconds === 18_000) {
    return "5h";
  }
  if (seconds === 604_800) {
    return "7d";
  }
  if (seconds >= 86_400 && seconds % 86_400 === 0) {
    return `${seconds / 86_400}d`;
  }
  if (seconds >= 3_600 && seconds % 3_600 === 0) {
    return `${seconds / 3_600}h`;
  }
  return `${Math.round(seconds / 60)}m`;
}

/** Builds a normalized Codex rate-limit window without fabricating missing durations. */
function buildCodexWindow(
  idPrefix: string,
  slot: "primary" | "secondary",
  group: string | undefined,
  raw: CodexWindowInput
): QuotaWindow {
  const { windowMinutes, resetsAtSec } = raw;
  const windowSeconds =
    typeof windowMinutes === "number" && Number.isFinite(windowMinutes) && windowMinutes > 0
      ? Math.round(windowMinutes * 60)
      : null;
  const usedPercent = clampPercent(raw.usedPercent);
  const remainingPercent = usedPercent === null ? null : Math.max(0, Math.min(100, 100 - usedPercent));
  const resetsAtMs =
    typeof resetsAtSec === "number" && Number.isFinite(resetsAtSec) ? Math.round(resetsAtSec * 1000) : null;
  const baseLabel =
    windowSeconds === null ? (slot === "primary" ? "Primary" : "Secondary") : codexWindowLabel(windowSeconds, slot);
  const id = idPrefix !== "" ? `${idPrefix}:${slot}` : windowSeconds === null ? slot : baseLabel;
  return definedFields({ id, label: baseLabel, group, windowSeconds, remainingPercent, usedPercent, resetsAtMs });
}

/** Parses a numeric balance string or number, returning `null` for missing, blank, or invalid values. */
function parseCodexBalanceNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") {
      return null;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  return Number.isFinite(value) ? value : null;
}

/** Normalizes a Codex `planType` string, treating `"unknown"` and empty values as absent. */
export function normalizeCodexPlan(planType: string | null | undefined): string | undefined {
  if (planType === undefined || planType === null || planType === "" || planType === "unknown") {
    return undefined;
  }
  return planType;
}

/** Converts a Codex credits object into a `QuotaBalance` when credits data is present. */
function mapCodexCredits(id: string, credits: CodexCreditsInput): QuotaBalance | undefined {
  const remaining = parseCodexBalanceNumber(credits.balance);
  if (!credits.hasCredits && !credits.unlimited && remaining === null) {
    return undefined;
  }
  return {
    id,
    unit: "credits",
    available: credits.hasCredits || credits.unlimited,
    unlimited: credits.unlimited,
    remaining
  };
}

function mapSpendUnit(raw: string | null | undefined): QuotaUnit | undefined {
  if (raw === undefined || raw === null) {
    return "credits";
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "usd") {
    return "USD";
  }
  if (normalized === "credit" || normalized === "credits") {
    return "credits";
  }
  return undefined;
}

/** Converts a Codex spend-control (`individualLimit` / `individual_limit`) object into a `QuotaWindow`. */
function mapCodexSpendControl(
  idPrefix: string,
  group: string | undefined,
  lim: CodexSpendControlInput
): QuotaWindow | undefined {
  const id = idPrefix === "" ? "spend-limit" : `${idPrefix}:spend-limit`;
  const used = parseCodexBalanceNumber(lim.used) ?? undefined;
  const unit = mapSpendUnit(lim.unit);
  const resetsAtMs =
    typeof lim.resetsAt === "number" && Number.isFinite(lim.resetsAt) ? Math.round(lim.resetsAt * 1000) : null;
  const isUnlimited = lim.limit === "unlimited";
  const remainingPercent =
    isUnlimited || lim.remainingPercent === undefined || lim.remainingPercent === null
      ? null
      : clampPercent(lim.remainingPercent);
  const usedPercent = remainingPercent === null ? null : Math.max(0, Math.min(100, 100 - remainingPercent));
  const limit = isUnlimited ? undefined : (parseCodexBalanceNumber(lim.limit) ?? undefined);
  if (!isUnlimited && limit === undefined && used === undefined && remainingPercent === null) {
    return undefined;
  }
  return definedFields({
    id,
    label: "Spend",
    group,
    windowSeconds: null,
    remainingPercent,
    usedPercent,
    limit,
    used,
    unit,
    resetsAtMs
  });
}

/** Appends normalized windows, credits, and spend-control entries for a single Codex rate-limit bucket. */
export function pushCodexRateLimitBucket(
  bucket: CodexRateLimitBucketInput,
  windows: QuotaWindow[],
  balances: QuotaBalance[]
): void {
  const { idPrefix, group, primary, secondary, credits, spend } = bucket;
  if (primary !== undefined && primary !== null) {
    windows.push(buildCodexWindow(idPrefix, "primary", group, primary));
  }
  if (secondary !== undefined && secondary !== null) {
    windows.push(buildCodexWindow(idPrefix, "secondary", group, secondary));
  }
  if (credits !== undefined && credits !== null) {
    const mapped = mapCodexCredits(idPrefix === "" ? "credits" : `${idPrefix}:credits`, credits);
    if (mapped !== undefined) {
      balances.push(mapped);
    }
  }
  if (spend !== undefined && spend !== null) {
    const mapped = mapCodexSpendControl(idPrefix, group, spend);
    if (mapped !== undefined) {
      windows.push(mapped);
    }
  }
}
