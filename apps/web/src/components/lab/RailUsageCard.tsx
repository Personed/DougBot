import type { PlanUsage } from "@talos/client";
import { Icon, type PlanLevel, ProviderLogo, planWindows } from "@talos/ui";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { planMeterText } from "@/lib/plan-usage";
import type { AiRow } from "./RailUsage";

/** A window's length in minutes, for the card's pace mark (where an even use would stand now). */
const MINUTES: Record<string, number> = {
  five_hour: 300,
  seven_day: 10_080,
  seven_day_opus: 10_080,
  seven_day_sonnet: 10_080,
  monthly: 43_200,
};

type Window = ReturnType<typeof planWindows<PlanUsage["windows"][number]>>[number];

const leftOf = (used: number) => Math.max(0, Math.round(100 - used));

function ringLevel(used: number, limited = false): PlanLevel {
  const left = 100 - used;
  if (limited || left <= 0) return "limited";
  if (left < 10) return "critical";
  return left < 30 ? "almost" : "ok";
}

function resetIn(t: TFunction, iso: string | undefined, now: number) {
  if (!iso) return "";
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const total = Math.ceil(ms / 60_000);
  const days = Math.floor(total / 1_440);
  const hours = Math.floor((total % 1_440) / 60);
  const minutes = total % 60;
  if (days > 0) return t("lab.aiUsageResetDays", { days, hours });
  if (hours > 0) return t("lab.aiUsageResetHours", { hours, minutes });
  return t("lab.aiUsageResetMinutes", { minutes });
}

function paceOf(w: Window, now: number): number | null {
  const length = MINUTES[w.kind];
  if (!length || !w.resetsAt) return null;
  const left = (Date.parse(w.resetsAt) - now) / 60_000;
  if (!(left > 0) || left > length * 1.05) return null;
  return Math.min(100, (left / length) * 100);
}

/** Hover card body for `RailUsage`, lazy-loaded so `ProviderLogo` marks stay off the boot path. */
export function RailUsageCard({
  rows,
  credits,
  creditsName,
  walletOn,
}: {
  rows: readonly AiRow[];
  credits: number | null;
  creditsName: string;
  walletOn: boolean;
}) {
  const { t, i18n } = useTranslation();
  const text = planMeterText(t, i18n.language);
  const now = Date.now();
  const number = new Intl.NumberFormat(i18n.language);
  return (
    <>
      {rows.length > 0 && (
        <>
          <header className="lab-usage__head">
            <Icon name="chart" size={16} />
            <h2 className="lab-usage__title">{t("lab.aiUsage")}</h2>
          </header>
          <ul className="lab-usage__plans">
            {rows.map((row) => {
              const windows = row.usage ? planWindows(row.usage) : [];
              return (
                <li key={row.key} className="lab-usage__plan">
                  <ProviderLogo id={row.logo} size="xs" className="lab-usage__mark" />
                  {windows.length > 0 ? (
                    <>
                      <strong className="lab-usage__name">{row.name}</strong>
                      <span className="lab-usage__windows">
                        {windows.map((w, i) => {
                          const left = leftOf(w.used);
                          const pace = paceOf(w, now);
                          return (
                            <span
                              key={`${w.kind}:${w.label ?? i}`}
                              className="lab-usage__window"
                              data-level={ringLevel(w.used)}
                            >
                              <span className="lab-usage__label">{text.window(w)}</span>
                              <span className="lab-usage__bar" aria-hidden="true">
                                <span className="lab-usage__fill" style={{ inlineSize: `${left}%` }} />
                                {pace !== null && (
                                  <span className="lab-usage__pace" style={{ insetInlineStart: `${pace}%` }} />
                                )}
                              </span>
                              <strong className="lab-usage__pct">{t("lab.aiUsageLeft", { percent: left })}</strong>
                              <span className="lab-usage__reset">{resetIn(t, w.resetsAt ?? undefined, now)}</span>
                            </span>
                          );
                        })}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="lab-usage__copy">
                        <strong className="lab-usage__name">{row.name}</strong>
                        <span className="lab-usage__meta">
                          {row.apiKey ? t("lab.aiUsageNoReading") : t("lab.aiUsageNoLimit")}
                        </span>
                      </span>
                      <strong className="lab-usage__value">
                        {row.apiKey ? t("lab.aiUsageNotReported") : t("lab.aiUsageUnavailable")}
                      </strong>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </>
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
    </>
  );
}
