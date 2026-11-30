import { Link } from "@tanstack/react-router";
import { landingFacts } from "virtual:landing-facts";

import { EntryTable } from "../../components/landing/entry-table.tsx";
import { LandingSection } from "../../components/landing/landing-section.tsx";
import { entryGuide } from "../docs/index.ts";
import { text, type CopyKey, type Lang } from "./copy.ts";
import { groupedKitBudgets, type KitGroupId, type ShownBudget } from "./entry-budgets.ts";
import { INSTALL_COLLAB, INSTALL_KIT } from "./projects.ts";

const BLURB: Record<string, CopyKey> = {
  "/discovery": "blurbDiscovery",
  "/sessions": "blurbSessions",
  "/transcript": "blurbTranscript",
  "/transcript/usage": "blurbUsage",
  "/cost": "blurbCost",
  "/cost/prices": "blurbCostPrices",
  "/harness/events": "blurbEvents",
  "/harness": "blurbHarness",
  "/acp": "blurbAcp",
  "/redact": "blurbRedact",
  "/process-lock": "blurbLock",
  "/lease": "blurbLease",
  "/lanes": "blurbLanes"
};

const GROUP_COPY: Record<KitGroupId, CopyKey> = {
  read: "groupRead",
  hook: "groupHook",
  utilities: "groupUtilities"
};

function entryRow(entry: ShownBudget, lang: Lang) {
  const blurb = BLURB[entry.entry];
  const guide = entryGuide(entry.entry);
  return {
    id: entry.entry,
    link: (
      <Link to={guide.to} params={guide.params} className="group/entry">
        <code className="font-mono text-[14px] leading-[22px] font-medium text-ink [font-variant-ligatures:none] group-hover/entry:text-ochre group-hover/entry:underline">
          {entry.entry}
        </code>
      </Link>
    ),
    description: blurb ? text(lang, blurb) : entry.entry,
    size: entry.label,
    note: entry.noImports ? text(lang, "noDeps") : undefined
  };
}

export function PackagesSection({ lang }: { readonly lang: Lang }) {
  const groups = groupedKitBudgets(landingFacts.budgets.kit);
  const readGroup = groups.find((group) => group.id === "read");
  const secondaryGroups = groups.filter((group) => group.id !== "read");

  return (
    <LandingSection title={text(lang, "connectTitle")} body={text(lang, "connectBody")}>
      <div className="grid grid-cols-2 items-start gap-4 narrow:grid-cols-1">
        {readGroup ? (
          <div className="rounded-container bg-card p-5 shadow-card">
            <div className="mb-3 flex items-baseline justify-between gap-2 border-b border-line pb-2.5">
              <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">
                {text(lang, GROUP_COPY[readGroup.id])}
              </h3>
              <code className="font-mono text-xs text-muted-foreground">@rivus/agent-kit</code>
            </div>
            <EntryTable entries={readGroup.entries.map((entry) => entryRow(entry, lang))} />
          </div>
        ) : null}

        <div className="flex flex-col gap-4">
          <div className="rounded-container bg-card p-5 shadow-card">
            <div className="mb-3 flex items-baseline justify-between gap-2 border-b border-line pb-2.5">
              <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{text(lang, "groupHook")}</h3>
              <code className="font-mono text-xs text-muted-foreground">@rivus/agent-kit</code>
            </div>
            <EntryTable
              entries={secondaryGroups.flatMap((group) => group.entries).map((entry) => entryRow(entry, lang))}
            />
          </div>

          <div className="rounded-container bg-card p-5 shadow-card">
            <div className="mb-3 flex items-baseline justify-between gap-2 border-b border-line pb-2.5">
              <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{text(lang, "groupCollab")}</h3>
              <code className="font-mono text-xs text-muted-foreground">@rivus/agent-kit-collab</code>
            </div>
            <EntryTable entries={landingFacts.budgets.collab.map((entry) => entryRow(entry, lang))} />
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs text-muted-foreground">
        <p className="font-mono">
          {INSTALL_KIT}
          {" · "}
          {INSTALL_COLLAB}
        </p>
        <p>{text(lang, "legendBefore")}</p>
      </div>
    </LandingSection>
  );
}
