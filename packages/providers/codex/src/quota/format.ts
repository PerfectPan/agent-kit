import { definedFields } from "@rivus/agent-kit-catalog/spi";
import { clampPercent, type QuotaBalance, type QuotaUnit, type QuotaWindow } from "@rivus/agent-kit-quota/spi";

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
export function buildCodexWindow(input: {
  readonly idPrefix: string;
  readonly slot: "primary" | "secondary";
  readonly group: string | undefined;
  readonly usedPercent: number;
  readonly windowMinutes: number | null | undefined;
  readonly resetsAtSec: number | null | undefined;
}): QuotaWindow {
  const { idPrefix, slot, group, windowMinutes, resetsAtSec } = input;
  const windowSeconds =
    typeof windowMinutes === "number" && Number.isFinite(windowMinutes) && windowMinutes > 0
      ? Math.round(windowMinutes * 60)
      : null;
  const usedPercent = clampPercent(input.usedPercent);
  const remainingPercent = usedPercent === null ? null : Math.max(0, Math.min(100, 100 - usedPercent));
  const resetsAtMs =
    typeof resetsAtSec === "number" && Number.isFinite(resetsAtSec) ? Math.round(resetsAtSec * 1000) : null;
  const baseLabel =
    windowSeconds === null ? (slot === "primary" ? "Primary" : "Secondary") : codexWindowLabel(windowSeconds, slot);
  const id = idPrefix !== "" ? `${idPrefix}:${slot}` : windowSeconds === null ? slot : baseLabel;
  return definedFields({ id, label: baseLabel, group, windowSeconds, remainingPercent, usedPercent, resetsAtMs });
}

/**
 * Parses a numeric balance string or number, returning `null` for missing, blank, or invalid values.
 *
 * @internal
 */
export function parseCodexBalanceNumber(value: string | number | null | undefined): number | null {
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
export function mapCodexCredits(
  id: string,
  hasCredits: boolean,
  unlimited: boolean,
  balance: string | number | null | undefined
): QuotaBalance | undefined {
  const remaining = parseCodexBalanceNumber(balance);
  if (!hasCredits && !unlimited && remaining === null) {
    return undefined;
  }
  return {
    id,
    unit: "credits",
    available: hasCredits || unlimited,
    unlimited,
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
export function mapCodexSpendControl(
  idPrefix: string,
  group: string | undefined,
  lim: {
    readonly limit: string;
    readonly used?: string | null | undefined;
    readonly remainingPercent?: number | null | undefined;
    readonly resetsAt?: number | null | undefined;
    readonly unit?: string | null | undefined;
  }
): QuotaWindow | undefined {
  const id = idPrefix === "" ? "spend-limit" : `${idPrefix}:spend-limit`;
  const used = parseCodexBalanceNumber(lim.used) ?? undefined;
  const unit = mapSpendUnit(lim.unit);
  const resetsAtMs =
    typeof lim.resetsAt === "number" && Number.isFinite(lim.resetsAt) ? Math.round(lim.resetsAt * 1000) : null;

  if (lim.limit === "unlimited") {
    return definedFields({
      id,
      label: "Spend",
      group,
      windowSeconds: null,
      remainingPercent: null,
      usedPercent: null,
      used,
      unit,
      resetsAtMs
    });
  }

  const remPct =
    lim.remainingPercent === undefined || lim.remainingPercent === null ? null : clampPercent(lim.remainingPercent);
  const limit = parseCodexBalanceNumber(lim.limit) ?? undefined;
  if (limit === undefined && used === undefined && remPct === null) {
    return undefined;
  }
  return definedFields({
    id,
    label: "Spend",
    group,
    windowSeconds: null,
    remainingPercent: remPct,
    usedPercent: remPct === null ? null : Math.max(0, Math.min(100, 100 - remPct)),
    limit,
    used,
    unit,
    resetsAtMs
  });
}
