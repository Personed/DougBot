import { formatPercent, formatTokensShort, formatUsd } from "@talos/client/lib/format";
import { planModelUsage } from "@talos/client/lib/plan-usage";
import { planName } from "@talos/client/lib/plans";
import { Icon, modelQuota, ProviderLogo, planWindowSections, planWindows, useNow } from "@talos/ui";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { planMeterText } from "@/lib/plan-usage";
import {
  type ApiSpendSummary,
  apiBudgetLevel,
  leftOf,
  paceOf,
  type RailAiRow,
  resetIn,
  ringLevel,
} from "./rail-usage-model";

const CLOCK_MS = 30_000;

/** Hover card body for `RailUsage`, lazy-loaded so `ProviderLogo` marks stay off the boot path. */
export function RailUsageCard({
  rows,
  apiSummary,
  credits,
  creditsName,
  walletOn,
  onOpenDetails,
}: {
  rows: readonly RailAiRow[];
  apiSummary: ApiSpendSummary | null;
  credits: number | null;
  creditsName: string;
  walletOn: boolean;
  onOpenDetails: () => void;
}) {
  const { t, i18n } = useTranslation();
  const now = useNow(CLOCK_MS);
  const text = planMeterText(t, i18n.language, new Date(now));
  const number = new Intl.NumberFormat(i18n.language);

  return (
    <>
      <header className="lab-usage__head">
        <span className="lab-usage__heading">
          <Icon name="chart" size={16} />
          <h2 className="lab-usage__title">{t("lab.aiUsage")}</h2>
        </span>
        <button type="button" className="lab-usage__open" onClick={onOpenDetails}>
          <span>{t("channel.routineCard.details")}</span>
          <Icon name="chevronRight" size={14} />
        </button>
      </header>
      <div className="lab-usage__body">
        {rows.length > 0 && (
          <ul className="lab-usage__plans">
            {rows.map((row) => {
              const windows = row.usage ? planWindows(row.usage, now) : [];
              const modelLimits = planModelUsage(t, i18n.language, row.usage, row.provider, new Date(now));
              const planLabel = row.plan ? planName(row.plan) : null;
              const planBadge =
                planLabel && !row.name.toLowerCase().includes(planLabel.toLowerCase()) ? planLabel : null;
              const sections = windows.length > 0 ? planWindowSections(windows) : null;
              const windowItems = sections ?? windows.map((w) => ({ w, group: null as string | null, first: false }));
              const hasDetail = windows.length > 0 || modelLimits.length > 0;
              return (
                <li key={row.key} className="lab-usage__plan">
                  <ProviderLogo id={row.logo} size="xs" className="lab-usage__mark" />
                  {hasDetail ? (
                    <>
                      <span className="lab-usage__name-row">
                        <strong className="lab-usage__name">{row.name}</strong>
                        {planBadge && <span className="lab-usage__chip">{planBadge}</span>}
                      </span>
                      {windows.length > 0 && (
                        <span className="lab-usage__windows">
                          {windowItems.map(({ w, group, first }, i) => {
                            const left = leftOf(w.used);
                            const pace = paceOf(w, now);
                            const quota = modelQuota(w);
                            const label = sections && quota ? text.window({ kind: quota.kind }) : text.window(w);
                            return (
                              <Fragment key={`${w.kind}:${w.label ?? i}`}>
                                {sections && first && <span className="lab-usage__group">{text.group(group)}</span>}
                                <span className="lab-usage__window" data-level={ringLevel(w.used)}>
                                  <span className="lab-usage__label">{label}</span>
                                  <span className="lab-usage__bar" aria-hidden="true">
                                    <span className="lab-usage__fill" style={{ inlineSize: `${left}%` }} />
                                    {pace !== null && (
                                      <span className="lab-usage__pace" style={{ insetInlineStart: `${pace}%` }} />
                                    )}
                                  </span>
                                  <strong className="lab-usage__pct">{t("lab.aiUsageLeft", { percent: left })}</strong>
                                  <span className="lab-usage__reset">{resetIn(t, w.resetsAt, now)}</span>
                                </span>
                              </Fragment>
                            );
                          })}
                        </span>
                      )}
                      {modelLimits.length > 0 && (
                        <span className="lab-usage__models">
                          {modelLimits.map((m) => (
                            <span key={m.id} className="lab-usage__model">
                              <span className="lab-usage__model-name">{m.label}</span>
                              <small className="lab-usage__model-text">{m.text}</small>
                            </span>
                          ))}
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="lab-usage__copy">
                        <strong className="lab-usage__name">{row.name}</strong>
                        <span className="lab-usage__meta">
                          {row.apiKey ? t("lab.aiUsageNoReading") : t("lab.aiUsageNoLimit")}
                        </span>
                      </span>
                      <strong className="lab-usage__value" data-level={row.usage?.limited ? "limited" : undefined}>
                        {row.apiKey
                          ? t("lab.aiUsageNotReported")
                          : row.usage?.limited
                            ? text.limited(null)
                            : t("lab.aiUsageUnavailable")}
                      </strong>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {apiSummary !== null && (
          <ul className="lab-usage__plans lab-usage__api" aria-label={t("usageViews.api.title")}>
            <li className="lab-usage__plan">
              <Icon name="key" size={16} />
              <span className="lab-usage__copy">
                <strong className="lab-usage__name">{t("usageViews.api.title")}</strong>
                <span className="lab-usage__meta">
                  {[
                    t("usageViews.tokens", { tokens: formatTokensShort(t, i18n.language, apiSummary.tokens) }),
                    apiSummary.costUsd !== undefined ? formatUsd(i18n.language, apiSummary.costUsd) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <strong className="lab-usage__value" data-level={apiBudgetLevel(apiSummary)}>
                {formatPercent(i18n.language, apiSummary.maxBudgetPercent)}
              </strong>
            </li>
          </ul>
        )}
        {credits !== null && (
          <ul className="lab-usage__plans lab-usage__credits" aria-label={creditsName}>
            <li className="lab-usage__plan">
              <Icon name={walletOn ? "wallet" : "image"} size={16} />
              <span className="lab-usage__copy">
                <strong className="lab-usage__name">{creditsName}</strong>
                <span className="lab-usage__meta">{t("lab.aiUsageCredits")}</span>
              </span>
              <strong className="lab-usage__value">{number.format(credits)}</strong>
            </li>
          </ul>
        )}
      </div>
    </>
  );
}
