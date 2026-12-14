import { useApplyTeamTemplate, useDougTemplate } from "@talos/client";
import { missingDougAgents } from "@talos/client/lib/team-plan";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import { Button, Card, Chip, GroupHeading, matchesWords } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { DougUnavailable } from "@/components/DougUnavailable";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { useMarketplaceError, useMarketplaceWords } from "./words";

/**
 * The Doug team in the Marketplace's highlight (docs/adr/doug-0051-team-by-business.md, addenda 2026-12-06 and
 * 2026-12-09): each of its agents the workspace lacks (a lead with the people it brings), first on the page, added in
 * one click to the team that is here (`add`). Every workspace and every member sees it, personal ones included; gone
 * only once every one is on the team. While the server can't open the team's texts, its card says why and tries again
 * (`DougUnavailable`) instead of the page going without it in silence.
 */
export function DougHighlight({ query, canAdd }: { query: string; canAdd: boolean }) {
  const { i18n } = useTranslation();
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const doug = useDougTemplate(org.id, i18n.language);
  const away = useDougUnavailable(org.id, i18n.language);
  const apply = useApplyTeamTemplate(org.id);
  const [adding, setAdding] = useState<string | null>(null);
  const missing = missingDougAgents(doug.data).filter(
    (m) => !query.trim() || matchesWords([m.name, m.handle, m.role, m.line].join(" "), query),
  );
  if (away.unavailable && !query.trim())
    return (
      <section aria-labelledby="mp-doug">
        <GroupHeading id="mp-doug" title={w.doug.title} />
        <DougUnavailable unavailable={away.unavailable} asking={away.asking} onRetry={away.retry} />
      </section>
    );
  if (missing.length === 0) return null;
  const add = (m: (typeof missing)[number]) => {
    setAdding(m.handle);
    apply.mutate(
      { templateId: "doug", locale: i18n.language, handles: m.adds, add: true },
      {
        onSuccess: (out) => {
          if (out.state === "created") toast.show(w.doug.added(m.name));
          else toast.show(w.doug.failed(m.name), "error");
        },
        onError: (e) => toast.show(say(e), "error"),
        onSettled: () => setAdding(null),
      },
    );
  };
  return (
    <section aria-labelledby="mp-doug">
      <GroupHeading id="mp-doug" title={w.doug.title} count={missing.length} />
      <ul className="mp-grid" aria-labelledby="mp-doug">
        {missing.map((m) => (
          <li key={m.handle}>
            <Card as="article" className="mp-card mp-card--doug" aria-label={m.name}>
              <div className="mp-card__head ac-actline">
                <span className="mp-card__who ac-iconline">
                  <AgentAvatar agent={{ name: m.name, handle: m.handle, role: m.role }} size="sm" name={m.name} />
                  <span className="mp-card__names">
                    <b className="mp-card__name">{m.name}</b> <span className="mp-card__meta">@{m.handle}</span>
                  </span>
                </span>
                <span className="mp-chips">
                  <Chip icon="star" tone="info">
                    {w.doug.chip}
                  </Chip>
                </span>
              </div>
              <p className="mp-card__role">{m.role}</p>
              <p className="mp-card__about">{m.line}</p>
              {m.crew > 0 && <p className="mp-card__meta">{w.doug.crew(m.crew)}</p>}
              {canAdd && (
                <div className="mp-card__acts ac-acts">
                  <Button
                    variant="primary"
                    size="sm"
                    loading={adding === m.handle}
                    disabled={adding !== null}
                    aria-label={w.doug.addNamed(m.name)}
                    onClick={() => add(m)}
                  >
                    {w.doug.add}
                  </Button>
                </div>
              )}
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}
