/*
 * Revisão in the lab's shape (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26): the pieces as a grid, by where
 * they stand (to review, changes asked, approved), each with its picture, its title, who made it, its version and its
 * open notes, and "Espera você" on what waits for a decision. "Mandar para revisão" sends a piece. A piece opens on its
 * own page (`VideoReviewDetailPage`): the player, notes on a second, a stretch or a point, its versions, Aprovar and
 * Pedir ajustes. Production's data and routes (docs/adr/doug-0007-video-review.md).
 *
 * Everything that waits on the person is here (addendum 2026-11-27): two parts, Materiais (the pieces) and Decisões
 * (the same list as the Decisões page, `NotificationsPage waitingOnly`, its rows and actions unchanged). It opens on
 * the part with something waiting, Decisões first, and remembers nothing else.
 */
import type { VideoReviewStatus, VideoReviewSummary } from "@talos/client";
import { useNotificationCount, useVideoReviews } from "@talos/client";
import { Button, EmptyState, Icon, TabPanel, Tabs } from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { SendWorkDialog } from "@/components/video-review/SendWork";
import { useReviewWords } from "@/components/video-review/words";
import { useDecisionsCount } from "@/hooks/useDecisionsCount";
import { NotificationsPage } from "../NotificationsPage";
import { StatusChip } from "../VideoReviewPage";
import "./lab-pages.css";

const ORDER: readonly VideoReviewStatus[] = ["in_review", "changes", "approved"];

export type ReviewPart = "materials" | "decisions";

/** The part Revisão opens on: Decisões when any wait, else Materiais (pieces in review or none at all). */
export const openingPart = (decisions: number): ReviewPart => (decisions > 0 ? "decisions" : "materials");

/** `part`: a link that names one (`?part=decisions`, the lab's Decisões); else the one with something waiting. */
export function LabReview({ part, request }: { part?: ReviewPart; request?: string }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const w = useReviewWords();
  const reviews = useVideoReviews(org.id);
  const [sending, setSending] = useState(false);
  const all = reviews.data ?? [];
  const inReview = all.filter((r) => r.status === "in_review").length;
  const decisions = useDecisionsCount();
  // The count is null until the server's counts arrive; one that failed counts none rather than waiting forever.
  const countSettled = useNotificationCount(org.id).isFetched;
  const ready = !reviews.isPending && (decisions !== null || countSettled);
  // Chosen once, when both counts are known: deciding the last decision never moves the page under the hand.
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<ReviewPart | null>(null);
  const shown = part ?? chosen ?? (ready ? openingPart(decisions ?? 0) : null);
  useEffect(() => {
    if (!chosen && shown) setChosen(shown);
  }, [chosen, shown]);

  const card = (r: VideoReviewSummary) => {
    const by = r.agent?.name ?? r.sender?.name ?? null;
    const waits = r.status === "in_review" && r.sender?.id !== me.user.id;
    return (
      <li key={r.id}>
        <Link to="/org/$orgId/review/$reviewId" params={{ orgId: org.id, reviewId: r.id }} className="lab-piece">
          <span className="lab-piece__picture">
            {r.medium === "design" && r.cover ? (
              <img src={api.artifacts.fileUrl(org.id, r.cover)} alt="" loading="lazy" />
            ) : r.medium === "video" && r.artifactId ? (
              <video src={`${api.artifacts.fileUrl(org.id, r.artifactId)}#t=1`} preload="metadata" muted playsInline />
            ) : (
              <Icon name={r.medium === "design" ? "image" : "video"} size={20} />
            )}
            <span className="lab-piece__kind">
              {r.medium === "design" ? t("lab.review.design") : t("lab.review.video")}
            </span>
          </span>
          <span className="lab-piece__words">
            <span className="lab-piece__title">{r.title}</span>
            <span className="lab-piece__meta">
              {r.agent ? (
                <AgentAvatar agentId={r.agent.id} size="xs" name={r.agent.name} />
              ) : r.sender ? (
                <PersonAvatar id={r.sender.id} size="xs" name={r.sender.name} />
              ) : null}
              <span>
                {[by, r.client, w.version(r.version), r.openNotes > 0 ? w.notesOpen(r.openNotes) : ""]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span className="lab-piece__chips">
              {waits && <span className="lab-piece__waits">{t("lab.review.needsYou")}</span>}
              <StatusChip status={r.status} w={w} />
            </span>
          </span>
        </Link>
      </li>
    );
  };

  const materials = reviews.isPending ? (
    <LoadingLine />
  ) : reviews.isError ? (
    <ErrorState error={reviews.error} onRetry={() => void reviews.refetch()} />
  ) : all.length === 0 ? (
    <EmptyState icon="video" title={w.empty}>
      {w.emptyText}
    </EmptyState>
  ) : (
    ORDER.map((status) => {
      const list = all.filter((r) => r.status === status);
      if (list.length === 0) return null;
      return (
        <section key={status} className="lab-page__section" aria-label={w.status[status]}>
          <h2 className="lab-page__section-title">
            {w.status[status]}
            <span className="lab-page__count">{list.length}</span>
          </h2>
          <ul className="lab-pieces">{list.map(card)}</ul>
        </section>
      );
    })
  );

  return (
    <div className="lab-page">
      <header className="lab-page__head">
        <div>
          <h1 className="lab-page__title">{shown === "decisions" ? t("lab.review.decisions") : w.title}</h1>
          <p className="lab-page__subtitle">
            {t(shown === "decisions" ? "ux.decisionContents" : "lab.review.subtitle")}
          </p>
        </div>
        {shown === "materials" && (
          <Button variant="primary" icon="upload" onClick={() => setSending(true)}>
            {t("ux.reviewWithTeam")}
          </Button>
        )}
      </header>
      {sending && <SendWorkDialog onClose={() => setSending(false)} />}
      {shown === null ? (
        <LoadingLine />
      ) : (
        <div className="lab-review__parts">
          <Tabs
            value={shown}
            onValueChange={(value) => {
              void navigate({ to: "/org/$orgId/review", params: { orgId: org.id }, search: { part: value } });
            }}
            label={t("lab.review.parts")}
            items={[
              { value: "materials", label: t("lab.review.materials"), count: inReview || undefined },
              { value: "decisions", label: t("lab.review.decisions"), count: decisions || undefined },
            ]}
          >
            <TabPanel value="materials">{materials}</TabPanel>
            <TabPanel value="decisions">
              <NotificationsPage waitingOnly embedded request={request} />
            </TabPanel>
          </Tabs>
        </div>
      )}
    </div>
  );
}
