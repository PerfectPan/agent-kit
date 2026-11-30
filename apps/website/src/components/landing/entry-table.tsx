import type { ReactNode } from "react";

export function EntryTable({
  entries
}: {
  readonly entries: readonly {
    readonly id: string;
    readonly link: ReactNode;
    readonly description: string;
    readonly size: string;
    readonly note?: string;
  }[];
}) {
  return (
    <ul className="divide-y divide-line/80">
      {entries.map((entry) => (
        <li key={entry.id} className="flex items-start justify-between gap-4 py-2.5 first:pt-1 last:pb-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {entry.link}
              {entry.note ? (
                <span className="rounded-full bg-sage/18 px-2 py-0.5 font-sans text-[11px] font-medium text-ink">
                  {entry.note}
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-ui-sm/relaxed text-ink-2">{entry.description}</p>
          </div>
          <span className="shrink-0 pt-0.5 font-mono text-xs font-medium text-muted-foreground tabular-nums">
            {entry.size}
          </span>
        </li>
      ))}
    </ul>
  );
}
