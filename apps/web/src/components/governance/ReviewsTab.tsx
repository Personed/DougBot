import {
  ACCESS_REVIEW_CADENCES,
  type AccessReviewItem,
  reviewLeft,
  useAccessReview,
  useAccessReviews,
  useCloseAccessReview,
  useDecideAccessReviewItem,
  useOpenAccessReview,
  useSetAccessReviewCadence,
} from "@talos/client/lib/ai-governance";
import { errorText } from "@talos/client/lib/errors";
import { formatShortDate } from "@talos/client/lib/format";
import { can } from "@talos/client/lib/permissions";
import { Button, Card, CardHeader, Chip, EmptyState, Select } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** Each cadence's words, by how many months apart reviews open. */
const CADENCE_WORDS = { 0: "manual", 1: "monthly", 3: "quarterly", 6: "halfYearly", 12: "yearly" } as const;

/**
 * Governança › Revisões (docs/adr/doug-0152-auditable-ai-governance.md, part 2): access reviews, one line per grant an
 * agent holds, each kept or cut by who manages the agent. A cut takes the grant off the agent at once. The cadence,
 * opening one now and closing are owners' and administrators'; the server checks each.
 */
export function ReviewsTab() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const admin = can(org, "administrator");
  const reviews = useAccessReviews(org.id);
  const open = useOpenAccessReview(org.id);
  const cadence = useSetAccessReviewCadence(org.id);
  const [chosen, setChosen] = useState<string | null>(null);
  const failed = (err: unknown) => toast.show(errorText(t, err), "error");
  const list = reviews.data?.reviews ?? [];
  const shown = chosen ?? list.find((r) => r.status === "open")?.id ?? null;
  const everyMonths = (cadence.isPending ? cadence.variables : undefined) ?? reviews.data?.everyMonths ?? 3;
  return (
    <>
      <Card aria-labelledby="aigov-reviews">
        <CardHeader
          id="aigov-reviews"
          icon="calendar"
          title={t("aiGov.reviews.title")}
          subtitle={t("aiGov.reviews.lead")}
        />
        {admin && (
          <div className="settings-rows">
            <div className="settings-row ac-actrow">
              <div className="settings-row__text ac-actrow__text">
                <span className="settings-row__label" id="aigov-cadence">
                  {t("aiGov.reviews.cadence")}
                </span>
              </div>
              <div className="settings-row__control">
                <Select
                  size="sm"
                  aria-labelledby="aigov-cadence"
                  value={String(everyMonths)}
                  disabled={!reviews.data}
                  onValueChange={(v) => cadence.mutate(Number(v), { onError: failed })}
                  options={ACCESS_REVIEW_CADENCES.map((n) => ({
                    value: String(n),
                    label: t(`aiGov.reviews.every.${CADENCE_WORDS[n]}`),
                  }))}
                />
              </div>
            </div>
          </div>
        )}
        {reviews.isPending ? (
          <LoadingList count={2} avatar={false} />
        ) : reviews.isError ? (
          <ErrorState error={reviews.error} onRetry={() => void reviews.refetch()} />
        ) : list.length === 0 ? (
          <EmptyState icon="calendar" size="inline">
            {t("aiGov.reviews.empty")}
          </EmptyState>
        ) : (
          <ul className="gov-list" aria-label={t("aiGov.reviews.title")}>
            {list.map((r) => (
              <li key={r.id} className="gov-list__row" data-review={r.id}>
                <span className="gov-list__text">
                  <span className="gov-list__name">{r.period}</span>
                  <span className="gov-list__meta">
                    {t("aiGov.reviews.progress", { decided: r.decided, items: r.items, cut: r.cut })} ·{" "}
                    {formatShortDate(i18n.language, r.openedAt)}
                  </span>
                </span>
                <span className="gov-list__chips">
                  <Chip tone={r.status === "open" ? "waiting" : "done"}>{t(`aiGov.reviews.status.${r.status}`)}</Chip>
                </span>
                <Button size="sm" disabled={shown === r.id} onClick={() => setChosen(r.id)}>
                  {t("aiGov.reviews.see")}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {admin && !list.some((r) => r.status === "open") && (
          <div className="ac-acts">
            <Button
              loading={open.isPending}
              onClick={() => open.mutate(undefined, { onSuccess: (r) => setChosen(r.id), onError: failed })}
            >
              {t("aiGov.reviews.openNow")}
            </Button>
          </div>
        )}
      </Card>
      {shown && <ReviewCard reviewId={shown} admin={admin} />}
    </>
  );
}

function ReviewCard({ reviewId, admin }: { reviewId: string; admin: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const detail = useAccessReview(org.id, reviewId);
  const decide = useDecideAccessReviewItem(org.id, reviewId);
  const close = useCloseAccessReview(org.id);
  const failed = (err: unknown) => toast.show(errorText(t, err), "error");
  const data = detail.data;
  const what = (i: AccessReviewItem) =>
    i.connectionLabel ? `${i.connectionLabel} · ${i.scope}` : t("aiGov.reviews.builtin", { scope: i.scope });
  return (
    <Card aria-labelledby="aigov-review">
      <CardHeader
        id="aigov-review"
        icon="shield"
        title={data ? t("aiGov.reviews.reviewTitle", { period: data.review.period }) : t("aiGov.reviews.title")}
        subtitle={data?.review.status === "open" ? t("aiGov.reviews.reviewLead") : undefined}
      />
      {detail.isPending ? (
        <LoadingList count={3} avatar={false} />
      ) : detail.isError || !data ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      ) : data.items.length === 0 ? (
        <EmptyState icon="shield" size="inline">
          {t("aiGov.reviews.noItems")}
        </EmptyState>
      ) : (
        <ul className="gov-list" aria-label={t("aiGov.reviews.items")}>
          {data.items.map((i) => {
            const busy = decide.isPending && decide.variables?.itemId === i.id;
            return (
              <li key={i.id} className="gov-list__row" data-item={i.id}>
                <span className="gov-list__text">
                  <span className="gov-list__name">{i.agentName}</span>
                  <span className="gov-list__meta">{what(i)}</span>
                  {!i.cuttable && data.review.status === "open" && (
                    <span className="gov-list__meta">{t("aiGov.reviews.cutElsewhere")}</span>
                  )}
                </span>
                <span className="gov-list__chips">
                  {i.decision && (
                    <Chip tone={i.decision === "cut" ? "waiting" : "done"}>
                      {t(`aiGov.reviews.decision.${i.decision}`)}
                    </Chip>
                  )}
                </span>
                {data.review.status === "open" && i.canDecide && (
                  <span className="aigov-pair">
                    <Button
                      size="sm"
                      disabled={busy || i.decision === "keep"}
                      onClick={() => decide.mutate({ itemId: i.id, decision: "keep" }, { onError: failed })}
                    >
                      {t("aiGov.reviews.keep")}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy || !i.cuttable || i.decision === "cut"}
                      onClick={() => decide.mutate({ itemId: i.id, decision: "cut" }, { onError: failed })}
                    >
                      {t("aiGov.reviews.cut")}
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {admin && data?.review.status === "open" && (
        <div className="ac-acts">
          <Button
            variant="primary"
            loading={close.isPending}
            disabled={reviewLeft(data.review) > 0 && data.items.some((i) => !i.decision)}
            onClick={() =>
              close.mutate(reviewId, {
                onSuccess: () => {
                  toast.show(t("aiGov.reviews.closed"));
                  void detail.refetch();
                },
                onError: failed,
              })
            }
          >
            {t("aiGov.reviews.close")}
          </Button>
        </div>
      )}
    </Card>
  );
}
