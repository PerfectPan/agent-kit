import { Link } from "@tanstack/react-router";

import { Button } from "../../components/ui/button.tsx";
import { guide } from "../docs/index.ts";
import { text, type Lang } from "./copy.ts";

export function CloseCta({ lang }: { readonly lang: Lang }) {
  const start = guide("installation");
  const api = guide("api");
  return (
    <section
      className="reveal mt-12 flex flex-wrap items-center justify-between gap-6 rounded-container bg-card p-7 shadow-card phone:px-5 phone:py-6"
      aria-labelledby={`close-cta-heading-${lang}`}
    >
      <div className="max-w-[46ch]">
        <h2
          id={`close-cta-heading-${lang}`}
          className="text-section tracking-[-0.03em] text-balance text-ink zh:break-keep"
        >
          {text(lang, "guidesTitle")}
        </h2>
        <p className="mt-2 text-body-sm text-ink-2">{text(lang, "guidesBody")}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild size="lg">
          <Link to={start.to} params={start.params}>
            {text(lang, "getStarted")}
          </Link>
        </Button>
        <Button asChild variant="card" size="lg">
          <Link to={api.to} params={api.params}>
            {text(lang, "apiReference")}
          </Link>
        </Button>
      </div>
    </section>
  );
}
