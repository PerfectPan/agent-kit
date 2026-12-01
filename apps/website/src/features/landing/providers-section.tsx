import { useReducer } from "react";
import { landingFacts } from "virtual:landing-facts";

import { LandingSection } from "../../components/landing/landing-section.tsx";
import { ProviderDeck, type CapabilityState } from "../../components/landing/provider-deck.tsx";
import { guide } from "../docs/index.ts";
import { text, type CopyKey, type Lang } from "./copy.ts";
import { CAPABILITIES, type Capability } from "./support.ts";

const COLUMN_LABEL: Record<Capability, CopyKey> = {
  discovery: "colDetect",
  hooks: "colHooks",
  install: "colInstall",
  sessions: "colSessions",
  usage: "colUsage",
  acp: "colAcp"
};

const ALL_FILTER = "all";

type FilterValue = typeof ALL_FILTER | Capability;

function filterReducer(_state: FilterValue, next: string): FilterValue {
  if (next === ALL_FILTER) {
    return ALL_FILTER;
  }
  return CAPABILITIES.find((capability) => capability === next) ?? ALL_FILTER;
}

function capabilityState(agentId: string, capability: Capability, supported: boolean): CapabilityState {
  if (!supported) {
    return "none";
  }
  if (agentId === "dsh" && capability === "install") {
    return "partial";
  }
  return "full";
}

function cardNote(agentId: string, lang: Lang): string | undefined {
  if (agentId === "cline") {
    return text(lang, "noteCline");
  }
  if (agentId === "amp") {
    return text(lang, "noteAmp");
  }
  if (agentId === "droid") {
    return text(lang, "noteDroid");
  }
  if (agentId === "kilo") {
    return text(lang, "noteKilo");
  }
  if (agentId === "cursor") {
    return text(lang, "noteCursor");
  }
  if (agentId === "dsh") {
    return text(lang, "noteDsh");
  }
  return undefined;
}

export function ProvidersSection({ lang }: { readonly lang: Lang }) {
  const [activeFilter, setFilter] = useReducer(filterReducer, ALL_FILTER);
  const providersGuide = guide("concepts/providers");
  const agentsGuide = guide("agents");

  const filters = [
    { id: ALL_FILTER, label: text(lang, "filterAll"), count: landingFacts.support.length },
    ...CAPABILITIES.map((capability) => ({
      id: capability,
      label: text(lang, COLUMN_LABEL[capability]),
      count: landingFacts.support.filter((row) => row[capability]).length
    }))
  ];

  const cards = landingFacts.support.map((row) => {
    const supportedCount = CAPABILITIES.filter((capability) => row[capability]).length;
    const isComplete = supportedCount === CAPABILITIES.length && row.id !== "dsh";
    return {
      id: row.id,
      name: row.name ?? row.id,
      score: `${supportedCount}/${CAPABILITIES.length}`,
      complete: isComplete,
      dimmed: activeFilter !== ALL_FILTER && !row[activeFilter],
      note: cardNote(row.id, lang),
      capabilities: CAPABILITIES.map((capability) => {
        const state = capabilityState(row.id, capability, row[capability]);
        return {
          id: capability,
          label: text(lang, COLUMN_LABEL[capability]),
          state,
          title: state === "partial" ? text(lang, "dshInstallNote") : undefined
        };
      })
    };
  });

  return (
    <LandingSection
      aria-labelledby={`providers-heading-${lang}`}
      headingId={`providers-heading-${lang}`}
      title={text(lang, "providersTitle")}
      body={text(lang, "providersBody")}
    >
      <ProviderDeck
        filterLabel={text(lang, "filterByCapability")}
        filters={filters}
        activeFilter={activeFilter}
        onFilterChange={setFilter}
        legend={{
          full: text(lang, "supported"),
          partial: text(lang, "partial"),
          none: text(lang, "unsupported")
        }}
        cards={cards}
        docsTarget={agentsGuide}
        addCard={{
          title: text(lang, "addProvider"),
          body: text(lang, "addProviderBody"),
          to: providersGuide.to,
          params: providersGuide.params
        }}
      />
    </LandingSection>
  );
}
