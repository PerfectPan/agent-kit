/** Epoch milliseconds from a record's time field: seconds or milliseconds, or an ISO string. Missing is `undefined`. */
export function timeOf(value: number | string | undefined): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string" && value) {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) {
      return ms;
    }
  }
  return undefined;
}

/** Expands a mutable `{ startedAt, lastAt }` span to include `time` when defined. */
export function noteTimeRange(range: { startedAt?: number; lastAt?: number }, time: number | undefined): void {
  if (time === undefined) {
    return;
  }
  range.startedAt = Math.min(range.startedAt ?? time, time);
  range.lastAt = Math.max(range.lastAt ?? time, time);
}

/** Expands a mutable `{ startedAt, lastAt }` span to include every positive event timestamp. */
export function noteEventsTimeRange(
  range: { startedAt?: number; lastAt?: number },
  events: readonly { readonly ts: number }[]
): void {
  for (const event of events) {
    if (event.ts > 0) {
      noteTimeRange(range, event.ts);
    }
  }
}
