import { landingFacts } from "virtual:landing-facts";

import { AgentIcon } from "../../components/agent-icon.tsx";
import { useLanguage } from "../../hooks/use-language.ts";
import { cn } from "../../lib/utils.ts";
import { CAPABILITIES, text, type Capability, type SupportRow } from "../landing/index.ts";
import { AGENT_IDENTITY } from "./agent-identity.ts";

const COLUMN_LABEL: Record<
  Capability,
  "colDetect" | "colHooks" | "colInstall" | "colSessions" | "colUsage" | "colAcp"
> = {
  discovery: "colDetect",
  hooks: "colHooks",
  install: "colInstall",
  sessions: "colSessions",
  usage: "colUsage",
  acp: "colAcp"
};

const COPY = {
  en: {
    agent: "Agent",
    detailsHeading: "Agent details",
    aliases: "Aliases",
    home: "Home & override",
    none: "None"
  },
  zh: {
    agent: "Agent",
    detailsHeading: "各 Agent 详情",
    aliases: "别名",
    home: "主目录与环境变量覆盖",
    none: "无"
  }
} as const;

type JoinedRow = SupportRow & (typeof AGENT_IDENTITY)[number];

function rows(): readonly JoinedRow[] {
  const byId = new Map(AGENT_IDENTITY.map((identity) => [identity.id, identity]));
  const joined = landingFacts.support.map((row) => {
    const identity = byId.get(row.id);
    if (!identity) {
      throw new Error(`No identity for ${row.id}`);
    }
    byId.delete(row.id);
    return { ...identity, ...row };
  });
  if (byId.size > 0) {
    throw new Error(`Identity without a provider: ${[...byId.keys()].join(", ")}`);
  }
  return joined;
}

function cellState(id: string, capability: Capability, supported: boolean): "full" | "partial" | "none" {
  if (!supported) {
    return "none";
  }
  if (id === "dsh" && capability === "install") {
    return "partial";
  }
  return "full";
}

export function AgentSupportTable() {
  const { lang } = useLanguage();
  const labels = COPY[lang];
  const table = rows();

  return (
    <div className="my-6 flex flex-col gap-6">
      <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-card">
        <table className="my-0! w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border bg-secondary/50 text-left text-xs font-semibold text-muted-foreground">
              <th scope="col" className="py-2.5 pr-3 pl-4">
                {labels.agent}
              </th>
              {CAPABILITIES.map((capability) => (
                <th key={capability} scope="col" className="p-2.5 text-center whitespace-nowrap">
                  {text(lang, COLUMN_LABEL[capability])}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70">
            {table.map((row) => (
              <tr key={row.id} className="transition-colors hover:bg-secondary/40">
                <th scope="row" className="py-2.5 pr-3 pl-4 text-left font-normal whitespace-nowrap">
                  <a href={`#${row.id}`} className="group inline-flex items-center gap-2.5 no-underline">
                    <AgentIcon id={row.id} size="sm" />
                    <span className="font-medium text-foreground group-hover:text-primary">{row.name}</span>
                    <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                      {row.id}
                    </code>
                  </a>
                </th>
                {CAPABILITIES.map((capability) => {
                  const state = cellState(row.id, capability, row[capability]);
                  const srLabel =
                    state === "full"
                      ? text(lang, "supported")
                      : state === "partial"
                        ? text(lang, "partial")
                        : text(lang, "unsupported");
                  return (
                    <td
                      key={capability}
                      className="p-2.5 text-center"
                      title={state === "partial" ? text(lang, "dshInstallNote") : undefined}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "inline-flex size-5 items-center justify-center rounded-full font-mono text-xs font-semibold",
                          state === "full" && "bg-sage/20 text-foreground",
                          state === "partial" && "bg-honey/25 text-foreground",
                          state === "none" && "text-muted-foreground/50"
                        )}
                      >
                        {state === "full" ? "✓" : state === "partial" ? "◐" : "–"}
                      </span>
                      <span className="sr-only">{srLabel}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-3">
        <div className="text-sm font-semibold text-foreground">{labels.detailsHeading}</div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {table.map((row) => {
            const count = CAPABILITIES.filter((capability) => row[capability]).length;
            const complete = count === CAPABILITIES.length && row.id !== "dsh";
            return (
              <div
                key={row.id}
                id={row.id}
                className="scroll-mt-24 rounded-xl border border-border bg-card p-4 shadow-card"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <AgentIcon id={row.id} size="md" />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-foreground">{row.name}</div>
                      <code className="font-mono text-xs text-muted-foreground">{row.id}</code>
                    </div>
                  </div>
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-mono text-xs font-medium text-foreground",
                      complete ? "bg-sage/20" : "bg-honey/25"
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn("size-1.5 rounded-full", complete ? "bg-sage" : "bg-honey")}
                    />
                    {count}/{CAPABILITIES.length}
                  </span>
                </div>

                <dl className="mt-3 flex flex-col gap-2 border-t border-border/70 pt-3 text-xs">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="shrink-0 text-muted-foreground">{labels.aliases}</dt>
                    <dd className="flex flex-wrap justify-end gap-1">
                      {row.aliases.length === 0 ? (
                        <span className="text-muted-foreground">{labels.none}</span>
                      ) : (
                        row.aliases.map((alias) => (
                          <code key={alias} className="rounded bg-secondary px-1.5 py-0.5 font-mono text-foreground">
                            {alias}
                          </code>
                        ))
                      )}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1">
                    <dt className="text-muted-foreground">{labels.home}</dt>
                    <dd className="rounded-md bg-secondary/70 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-foreground">
                      {row.home[lang]}
                    </dd>
                  </div>
                </dl>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
