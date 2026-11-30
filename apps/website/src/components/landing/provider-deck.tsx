import { Link } from "@tanstack/react-router";
import { cva } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";
import { AgentIcon } from "../agent-icon.tsx";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group.tsx";

export type CapabilityState = "full" | "partial" | "none";

interface ProviderDeckFilter {
  readonly id: string;
  readonly label: string;
  readonly count: number;
}

interface ProviderDeckCapability {
  readonly id: string;
  readonly label: string;
  readonly state: CapabilityState;
  readonly title?: string;
}

interface ProviderDeckCard {
  readonly id: string;
  readonly name: string;
  readonly score: string;
  readonly complete: boolean;
  readonly dimmed: boolean;
  readonly note?: string;
  readonly capabilities: readonly ProviderDeckCapability[];
}

const capabilityPill = cva(
  "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-[background-color,color,box-shadow] duration-200 ease-settle",
  {
    variants: {
      state: {
        full: "bg-paper text-ink",
        partial: "bg-honey/18 text-ink",
        none: "bg-transparent text-ink-2/55 line-through decoration-line-2"
      },
      highlighted: {
        true: "",
        false: ""
      }
    },
    compoundVariants: [
      { state: "full", highlighted: true, class: "bg-sage/20 font-medium ring-1 ring-sage/60" },
      { state: "partial", highlighted: true, class: "bg-honey/28 font-medium ring-1 ring-honey/75" },
      { state: "none", highlighted: true, class: "bg-ochre/8 text-ochre/80 ring-1 ring-ochre/30" }
    ]
  }
);

const capabilityDot = cva("size-1.5 shrink-0 rounded-full", {
  variants: {
    state: {
      full: "bg-sage",
      partial: "bg-honey",
      none: "border border-ink-2/40 bg-transparent"
    }
  }
});

export function ProviderDeck({
  filterLabel,
  filters,
  activeFilter,
  onFilterChange,
  legend,
  cards,
  docsTarget,
  addCard
}: {
  readonly filterLabel: string;
  readonly filters: readonly ProviderDeckFilter[];
  readonly activeFilter: string;
  readonly onFilterChange: (value: string) => void;
  readonly legend: {
    readonly full: string;
    readonly partial: string;
    readonly none: string;
  };
  readonly cards: readonly ProviderDeckCard[];
  readonly docsTarget: { readonly to: "/docs/$"; readonly params: { readonly _splat: string } };
  readonly addCard: {
    readonly title: string;
    readonly body: string;
    readonly to: "/docs/$";
    readonly params: { readonly _splat: string };
  };
}) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ToggleGroup
          variant="paper"
          aria-label={filterLabel}
          value={activeFilter}
          onValueChange={onFilterChange}
          className="flex-wrap gap-0.5"
        >
          {filters.map((filter) => (
            <ToggleGroupItem key={filter.id} value={filter.id} className="inline-flex items-center gap-1.5">
              <span>{filter.label}</span>
              <span className="font-mono text-[11px] text-ink-2">{filter.count}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <div className="flex flex-wrap items-center gap-3.5 text-xs text-ink-2">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-full bg-sage" />
            {legend.full}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-full bg-honey" />
            {legend.partial}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-full border border-ink-2/45" />
            {legend.none}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3.5 narrow:grid-cols-2 phone:grid-cols-1">
        {cards.map((card) => (
          <Link
            key={card.id}
            to={docsTarget.to}
            params={docsTarget.params}
            hash={card.id}
            className={cn(
              "group flex flex-col justify-between gap-3.5 rounded-container bg-card p-4 shadow-card transition-[transform,opacity,box-shadow] duration-200 ease-settle hover:-translate-y-0.5 hover:shadow-[0_0_0_1px_var(--color-ochre),0_10px_24px_-14px_rgb(42_33_30/0.22)]",
              card.dimmed && "opacity-45 hover:opacity-90"
            )}
          >
            <div className="flex flex-col gap-3.5">
              <div className="flex items-start justify-between gap-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <AgentIcon id={card.id} size="lg" />
                  <div className="min-w-0">
                    <div className="truncate text-[15px] leading-snug font-semibold tracking-[-0.01em] text-ink group-hover:text-ochre">
                      {card.name}
                    </div>
                    <div className="truncate font-mono text-xs text-ink-2">{card.id}</div>
                  </div>
                </div>
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium text-ink",
                    card.complete ? "bg-sage/18" : "bg-honey/24"
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn("size-1.5 rounded-full", card.complete ? "bg-sage" : "bg-honey")}
                  />
                  {card.score}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {card.capabilities.map((capability) => (
                  <span
                    key={capability.id}
                    title={capability.title}
                    className={capabilityPill({
                      state: capability.state,
                      highlighted: activeFilter === capability.id
                    })}
                  >
                    <span aria-hidden="true" className={capabilityDot({ state: capability.state })} />
                    <span className="truncate">{capability.label}</span>
                  </span>
                ))}
              </div>
            </div>

            {card.note !== undefined && (
              <p className="border-t border-line/80 pt-2.5 text-xs/snug text-ink-2">{card.note}</p>
            )}
          </Link>
        ))}

        <Link
          to={addCard.to}
          params={addCard.params}
          className="group flex flex-col items-center justify-center gap-2.5 rounded-container border border-dashed border-line-2 bg-paper-2/50 p-5 text-center transition-[border-color,background-color,transform] duration-200 ease-settle hover:-translate-y-0.5 hover:border-ochre hover:bg-card"
        >
          <span
            aria-hidden="true"
            className="inline-flex size-9 items-center justify-center rounded-[10px] border border-dashed border-ochre/50 bg-ochre/8 font-mono text-lg font-medium text-ochre transition-transform duration-200 ease-settle group-hover:scale-105"
          >
            +
          </span>
          <div className="flex flex-col gap-1">
            <span className="text-[15px] font-semibold text-ink group-hover:text-ochre">{addCard.title}</span>
            <span className="max-w-[26ch] text-xs/relaxed text-ink-2">{addCard.body}</span>
          </div>
        </Link>
      </div>
    </div>
  );
}
