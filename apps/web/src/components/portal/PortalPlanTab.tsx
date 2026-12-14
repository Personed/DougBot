import type { PlanCard, PortalItem, PortalListKind, PortalPlan } from "@talos/client";
import { usePortalPlan } from "@talos/client";
import { EmptyState } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { ItemDialog } from "./ItemDialog";
import { PlanBoard } from "./PlanBoard";
import { PlanCalendar } from "./PlanCalendar";
import { PortalNotices } from "./PortalNotices";
import { resolvePortalLink, usePortalClientLinks } from "./portal-link";

/**
 * A client's strategic schedule (ADR 9001 §8): its lists as a board, or the same cards on a calendar; the legend of
 * stages and labels is in the page's "···" (docs/adr/doug-0055-redesign-vidro.md). A card opens in its dialog (`onOpen`); a post at the portal no card
 * stands for opens the post's own dialog for who may change it, and at the portal for everyone else.
 *
 * With `section="materials"`, the client's materials instead (ADR 9001 §20): the lists the team keeps logins, links
 * and references in, on the same board with no calendar and no stages; nothing there is anyone's work.
 *
 * A client on a production board (`production`, ADR 9001 §21) has no calendar and no dates: its lists are the work's
 * states. The client's finance lists, which the server sends an administrator alone, close the schedule's board under
 * their own heading, so a delivered card is dragged straight to "to charge".
 */
export function PortalPlanTab({
  client,
  view,
  changes,
  onOpen,
  onSend,
  section = "plan",
  production = false,
  clientLinks,
}: {
  client: string;
  view: "board" | "calendar";
  changes: boolean;
  onOpen: (cardId: string) => void;
  /** A card the team approved in Review, sent from its face. */
  onSend?: (card: PlanCard) => void;
  section?: PortalListKind;
  /** The client's board is one of production states, with no dates. */
  production?: boolean;
  clientLinks?: Record<string, string>;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const fallbackLinks = usePortalClientLinks();
  const links = clientLinks ?? fallbackLinks;
  const plan = usePortalPlan(org.id, client);
  const [item, setItem] = useState<PortalItem | null>(null);
  if (plan.isLoading) return <LoadingCards count={3} />;
  if (!plan.data) return <ErrorState error={plan.error} onRetry={() => void plan.refetch()} />;
  const materials = section === "materials";
  // Each part shows its own lists; the cards in no list belong to the schedule.
  const shown: PortalPlan = {
    ...plan.data,
    // The finance lists (an administrator's alone) end the schedule's board, after its own lists.
    lists: [
      ...plan.data.lists.filter((l) => l.kind === section),
      ...(materials ? [] : plan.data.lists.filter((l) => l.kind === "finance")),
    ],
    unlisted: materials ? [] : plan.data.unlisted,
    loose: materials ? [] : plan.data.loose,
  };
  const elsewhere = plan.data.lists.filter((l) => (materials ? l.kind !== section : l.kind === "materials"));
  const empty = shown.lists.length === 0 && shown.unlisted.length === 0;
  const openItem = (next: PortalItem) => {
    if (changes) return setItem(next);
    const link = resolvePortalLink(next.link, { orgId: org.id, client: next.client, links });
    if (link) window.open(link, "_blank", "noopener,noreferrer");
  };
  return (
    <div className="portal-plan">
      <PortalNotices state={plan.data.state} />
      {materials && !empty && <p className="muted portal-plan__hint">{t("portal.materials.intro")}</p>}
      {view === "calendar" && !materials && !production ? (
        <PlanCalendar plan={shown} onOpen={onOpen} onItem={openItem} />
      ) : (
        <>
          {empty && !changes && (
            <EmptyState
              size="page"
              icon={materials ? "archive" : "layers"}
              title={t(materials ? "portal.materials.empty" : "portal.plan.empty")}
            >
              {materials ? t("portal.materials.intro") : undefined}
            </EmptyState>
          )}
          {empty && changes && (
            <p className="muted portal-plan__hint">
              {materials
                ? t("common.joinSentences", { a: t("portal.materials.intro"), b: t("portal.materials.emptyText") })
                : t("portal.plan.emptyText")}
            </p>
          )}
          {(!empty || changes) && (
            <PlanBoard
              plan={shown}
              changes={changes}
              onOpen={onOpen}
              onSend={onSend}
              section={section}
              elsewhere={elsewhere}
              production={production}
              clientLinks={links}
            />
          )}
        </>
      )}
      <ItemDialog item={item} onClose={() => setItem(null)} />
    </div>
  );
}
