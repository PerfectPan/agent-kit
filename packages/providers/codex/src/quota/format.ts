import { type QuotaBalance } from "@rivus/agent-kit-quota/spi";

/** Formats a quota window duration into a compact label such as `5h` or `7d`. */
export function codexWindowLabel(seconds: number | null, fallback: string): string {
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

/** Parses a numeric balance string or number, returning `null` for missing or invalid values. */
export function parseCodexBalanceNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : null;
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
