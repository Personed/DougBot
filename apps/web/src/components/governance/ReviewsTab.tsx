import {
  ACCESS_REVIEW_CADENCES,
  type AccessReviewDecision,
  type AccessReviewItem,
  type AccessReviewStatus,
  type AccessScopeLevel,
  describeReviewScope,
  reviewLeft,
  useAccessReview,
  useAccessReviews,
  useCancelAccessReview,
  useCloseAccessReview,
  useDecideAccessReviewBatch,
  useDecideAccessReviewItem,
  useOpenAccessReview,
  useRefreshAccessReview,
  useSetAccessReviewCadence,
} from "@talos/client/lib/ai-governance";
import { errorText } from "@talos/client/lib/errors";
import { formatShortDate } from "@talos/client/lib/format";
import { can } from "@talos/client/lib/permissions";
import { Button, Card, CardHeader, Chip, type ChipTone, EmptyState, Select } from "@talos/ui";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** Each cadence's words, by how many months apart reviews open. */
const CADENCE_WORDS = { 0: "manual", 1: "monthly", 3: "quarterly", 6: "halfYearly", 12: "yearly" } as const;

const STATUS_TONE: Record<AccessReviewStatus, ChipTone> = {
  open: "waiting",
  done: "done",
  cancelled: "neutral",
};

const LEVEL_TONE: Record<AccessScopeLevel, ChipTone> = {
  read: "info",
  write: "neutral",
  admin: "waiting",
  tool: "neutral",
};

type ItemFilter = "all" | "pending" | "revoked";

/**
 * Governança › Revisões (docs/adr/doug-0152-auditable-ai-governance.md, part 2): access reviews, one line per grant an
 * agent holds, each kept or cut by who manages the agent. A cut takes the grant off the agent at once. The cadence,
 * opening one now, syncing, cancelling and closing are owners' and administrators'; the server checks each.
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
                  <Chip tone={STATUS_TONE[r.status]}>{t(`aiGov.reviews.status.${r.status}`)}</Chip>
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
      {shown && <ReviewCard key={shown} reviewId={shown} admin={admin} />}
    </>
  );
}

function ReviewCard({ reviewId, admin }: { reviewId: string; admin: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const detail = useAccessReview(org.id, reviewId);
  const decide = useDecideAccessReviewItem(org.id, reviewId);
  const decideBatch = useDecideAccessReviewBatch(org.id, reviewId);
  const refresh = useRefreshAccessReview(org.id);
  const cancel = useCancelAccessReview(org.id);
  const close = useCloseAccessReview(org.id);
  const [filter, setFilter] = useState<ItemFilter>("all");
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const [confirmCancel, setConfirmCancel] = useState(false);

  const failed = (err: unknown) => toast.show(errorText(t, err), "error");
  const data = detail.data;
  const isOpen = data?.review.status === "open";
  const allItems = data?.items ?? [];

  const agents = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of allItems) map.set(i.agentId, i.agentName);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [allItems]);

  const counts = useMemo(
    () => ({
      all: allItems.length,
      pending: allItems.filter((i) => i.decision === null).length,
      revoked: allItems.filter((i) => !i.currentlyGranted).length,
    }),
    [allItems],
  );

  const filtered = useMemo(
    () =>
      allItems.filter((i) => {
        if (agentFilter !== "all" && i.agentId !== agentFilter) return false;
        if (filter === "pending" && i.decision !== null) return false;
        if (filter === "revoked" && i.currentlyGranted) return false;
        return true;
      }),
    [allItems, agentFilter, filter],
  );

  const groups = useMemo(() => {
    const map = new Map<string, { agentId: string; agentName: string; items: AccessReviewItem[] }>();
    for (const item of filtered) {
      const existing = map.get(item.agentId);
      if (existing) existing.items.push(item);
      else map.set(item.agentId, { agentId: item.agentId, agentName: item.agentName, items: [item] });
    }
    return [...map.values()].sort((a, b) => a.agentName.localeCompare(b.agentName));
  }, [filtered]);

  const scopeLabel = (i: AccessReviewItem): string => {
    const info = describeReviewScope(i.scope);
    const base: string = info.scopeKey
      ? String(t(`aiGov.reviews.scopes.${info.scopeKey}`))
      : info.toolName
        ? String(t("aiGov.reviews.toolScope", { tool: info.toolName }))
        : i.connectionLabel
          ? i.scope
          : String(t("aiGov.reviews.builtin", { scope: i.scope }));
    return i.connectionLabel ? `${i.connectionLabel} · ${base}` : base;
  };

  const runBatch = (items: AccessReviewItem[], decision: AccessReviewDecision) => {
    const itemIds = items
      .filter((i) => i.canDecide && (decision === "keep" || i.cuttable) && i.decision !== decision)
      .map((i) => i.id);
    if (itemIds.length === 0) return;
    decideBatch.mutate(
      { itemIds, decision },
      {
        onSuccess: (res) => toast.show(t("aiGov.reviews.batchDone", { count: res.decided })),
        onError: failed,
      },
    );
  };

  const batchKeepable = filtered.filter((i) => i.canDecide && i.decision !== "keep");
  const batchCuttable = filtered.filter((i) => i.canDecide && i.cuttable && i.decision !== "cut");

  return (
    <Card aria-labelledby="aigov-review">
      <CardHeader
        id="aigov-review"
        icon="shield"
        title={data ? t("aiGov.reviews.reviewTitle", { period: data.review.period }) : t("aiGov.reviews.title")}
        subtitle={isOpen ? t("aiGov.reviews.reviewLead") : undefined}
      />
      {detail.isPending ? (
        <LoadingList count={3} avatar={false} />
      ) : detail.isError || !data ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      ) : allItems.length === 0 ? (
        <EmptyState icon="shield" size="inline">
          {t("aiGov.reviews.noItems")}
        </EmptyState>
      ) : (
        <>
          <div className="aigov-toolbar">
            <div className="aigov-toolbar__filters">
              <Select
                size="sm"
                aria-label={t("aiGov.reviews.items")}
                value={filter}
                onValueChange={(v) => setFilter(v as ItemFilter)}
                options={[
                  { value: "all", label: t("aiGov.reviews.filterAll", { count: counts.all }) },
                  { value: "pending", label: t("aiGov.reviews.filterPending", { count: counts.pending }) },
                  { value: "revoked", label: t("aiGov.reviews.filterRevoked", { count: counts.revoked }) },
                ]}
              />
              {agents.length > 1 && (
                <Select
                  size="sm"
                  aria-label={t("aiGov.reviews.filterAgentAll")}
                  value={agentFilter}
                  onValueChange={setAgentFilter}
                  options={[
                    { value: "all", label: t("aiGov.reviews.filterAgentAll") },
                    ...agents.map(([id, name]) => ({ value: id, label: name })),
                  ]}
                />
              )}
            </div>
            {isOpen && (batchKeepable.length > 0 || batchCuttable.length > 0) && (
              <div className="aigov-pair">
                {batchKeepable.length > 0 && (
                  <Button size="sm" disabled={decideBatch.isPending} onClick={() => runBatch(batchKeepable, "keep")}>
                    {t("aiGov.reviews.keepAll", { count: batchKeepable.length })}
                  </Button>
                )}
                {batchCuttable.length > 0 && (
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={decideBatch.isPending}
                    onClick={() => runBatch(batchCuttable, "cut")}
                  >
                    {t("aiGov.reviews.cutAll", { count: batchCuttable.length })}
                  </Button>
                )}
              </div>
            )}
          </div>
          {groups.length === 0 ? (
            <EmptyState icon="shield" size="inline">
              {t("aiGov.reviews.noFilteredItems")}
            </EmptyState>
          ) : (
            <section className="aigov-groups" aria-label={t("aiGov.reviews.items")}>
              {groups.map((group) => {
                const groupKeepable = group.items.filter((i) => i.canDecide && i.decision !== "keep");
                const groupCuttable = group.items.filter((i) => i.canDecide && i.cuttable && i.decision !== "cut");
                return (
                  <section key={group.agentId} className="aigov-group" data-agent={group.agentId}>
                    <div className="aigov-group__head">
                      <h4 className="aigov-group__title">{group.agentName}</h4>
                      {isOpen && group.items.length > 1 && (groupKeepable.length > 0 || groupCuttable.length > 0) && (
                        <span className="aigov-pair">
                          {groupKeepable.length > 0 && (
                            <Button
                              size="sm"
                              disabled={decideBatch.isPending}
                              onClick={() => runBatch(groupKeepable, "keep")}
                            >
                              {t("aiGov.reviews.keepAll", { count: groupKeepable.length })}
                            </Button>
                          )}
                          {groupCuttable.length > 0 && (
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={decideBatch.isPending}
                              onClick={() => runBatch(groupCuttable, "cut")}
                            >
                              {t("aiGov.reviews.cutAll", { count: groupCuttable.length })}
                            </Button>
                          )}
                        </span>
                      )}
                    </div>
                    <ul className="gov-list">
                      {group.items.map((i) => {
                        const busy = decideBatch.isPending || (decide.isPending && decide.variables?.itemId === i.id);
                        const { level } = describeReviewScope(i.scope);
                        const isDeny = i.scope.startsWith("deny:");
                        return (
                          <li key={i.id} className="gov-list__row" data-item={i.id}>
                            <span className="gov-list__text">
                              <span className="gov-list__name">{scopeLabel(i)}</span>
                              <code className="aigov-scope-code">{i.scope}</code>
                              {!i.cuttable && isOpen && (
                                <span className="gov-list__meta">
                                  {isDeny ? t("aiGov.errors.denyNotCuttable") : t("aiGov.reviews.cutElsewhere")}
                                </span>
                              )}
                            </span>
                            <span className="gov-list__chips">
                              <Chip tone={LEVEL_TONE[level]}>{t(`aiGov.reviews.level.${level}`)}</Chip>
                              {!i.currentlyGranted && <Chip tone="waiting">{t("aiGov.reviews.alreadyRevoked")}</Chip>}
                              {i.decision && (
                                <Chip tone={i.decision === "cut" ? "waiting" : "done"}>
                                  {t(`aiGov.reviews.decision.${i.decision}`)}
                                </Chip>
                              )}
                            </span>
                            {isOpen && i.canDecide && (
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
                  </section>
                );
              })}
            </section>
          )}
        </>
      )}
      {admin && isOpen && data && (
        <div className="ac-acts aigov-pair">
          <Button
            variant="primary"
            loading={close.isPending}
            disabled={reviewLeft(data.review) > 0 && allItems.some((i) => !i.decision)}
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
          <Button
            loading={refresh.isPending}
            onClick={() =>
              refresh.mutate(reviewId, {
                onSuccess: (res) =>
                  toast.show(
                    res.added === 0 && res.removed === 0
                      ? t("aiGov.reviews.upToDate")
                      : t("aiGov.reviews.refreshed", { added: res.added, removed: res.removed }),
                  ),
                onError: failed,
              })
            }
          >
            {t("aiGov.reviews.refresh")}
          </Button>
          {confirmCancel ? (
            <Button
              variant="danger"
              loading={cancel.isPending}
              onClick={() =>
                cancel.mutate(reviewId, {
                  onSuccess: () => {
                    setConfirmCancel(false);
                    toast.show(t("aiGov.reviews.cancelled"));
                    void detail.refetch();
                  },
                  onError: failed,
                })
              }
            >
              {t("aiGov.reviews.cancelConfirm")}
            </Button>
          ) : (
            <Button variant="danger" onClick={() => setConfirmCancel(true)}>
              {t("aiGov.reviews.cancel")}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}
