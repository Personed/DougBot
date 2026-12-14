import type { TFunction } from "i18next";
import type { AppNotification, UsageCapBucketTotals, UsageCapLimits, UsageCapState } from "../api/types";
import { formatPercent, formatTokensShort, formatUsd, upcomingAt } from "./format";
import { parseAmount } from "./text";

export type UsageCapFieldKey = keyof UsageCapLimits;

export interface UsageCapFieldSpec {
  key: UsageCapFieldKey;
  period: UsageCapState["period"];
  unit: UsageCapState["unit"];
  integer: boolean;
  money: boolean;
  labelKey: "usageCaps.dailyUsd" | "usageCaps.monthlyUsd" | "usageCaps.dailyTokens" | "usageCaps.monthlyTokens";
}

export const CAP_FIELDS: readonly UsageCapFieldSpec[] = [
  { key: "dailyUsd", period: "day", unit: "usd", integer: false, money: true, labelKey: "usageCaps.dailyUsd" },
  { key: "monthlyUsd", period: "month", unit: "usd", integer: false, money: true, labelKey: "usageCaps.monthlyUsd" },
  {
    key: "dailyTokens",
    period: "day",
    unit: "tokens",
    integer: true,
    money: false,
    labelKey: "usageCaps.dailyTokens",
  },
  {
    key: "monthlyTokens",
    period: "month",
    unit: "tokens",
    integer: true,
    money: false,
    labelKey: "usageCaps.monthlyTokens",
  },
];

export type UsageCapFormValues = Record<UsageCapFieldKey, string>;

/**
 * Whether the caps show dollars: to who may see money, where work bills per use (`usesApi`: on plans alone nothing
 * costs dollars, ADR 0063 §5), or where a dollar cap is already set, so it stays in sight to be changed or removed.
 * Token caps hold on plans too (docs/adr/doug-0134-usage-caps.md).
 */
export const capsShowMoney = (
  canSeeMoney: boolean,
  usesApi: boolean,
  limits: UsageCapLimits | undefined,
  states: readonly Pick<UsageCapState, "unit">[],
): boolean =>
  canSeeMoney && (usesApi || Boolean(limits?.dailyUsd || limits?.monthlyUsd) || states.some((s) => s.unit === "usd"));

const PERIOD_LABELS: Record<
  UsageCapState["period"],
  Record<
    UsageCapState["unit"],
    | "usageCaps.periodDailyUsd"
    | "usageCaps.periodMonthlyUsd"
    | "usageCaps.periodDailyTokens"
    | "usageCaps.periodMonthlyTokens"
  >
> = {
  day: { usd: "usageCaps.periodDailyUsd", tokens: "usageCaps.periodDailyTokens" },
  month: { usd: "usageCaps.periodMonthlyUsd", tokens: "usageCaps.periodMonthlyTokens" },
};

export function capFormFromLimits(limits?: UsageCapLimits): UsageCapFormValues {
  return {
    dailyUsd: typeof limits?.dailyUsd === "number" && limits.dailyUsd > 0 ? String(limits.dailyUsd) : "",
    monthlyUsd: typeof limits?.monthlyUsd === "number" && limits.monthlyUsd > 0 ? String(limits.monthlyUsd) : "",
    dailyTokens: typeof limits?.dailyTokens === "number" && limits.dailyTokens > 0 ? String(limits.dailyTokens) : "",
    monthlyTokens:
      typeof limits?.monthlyTokens === "number" && limits.monthlyTokens > 0 ? String(limits.monthlyTokens) : "",
  };
}

export function sameCapForm(a: UsageCapFormValues, b: UsageCapFormValues): boolean {
  return (
    a.dailyUsd === b.dailyUsd &&
    a.monthlyUsd === b.monthlyUsd &&
    a.dailyTokens === b.dailyTokens &&
    a.monthlyTokens === b.monthlyTokens
  );
}

export interface ParsedCapForm {
  valid: boolean;
  limits: UsageCapLimits;
  invalidFields: Partial<Record<UsageCapFieldKey, true>>;
}

export function parseCapForm(form: UsageCapFormValues, includeMoney: boolean, saved?: UsageCapLimits): ParsedCapForm {
  const limits: UsageCapLimits = {};
  const invalidFields: Partial<Record<UsageCapFieldKey, true>> = {};
  let valid = true;

  for (const field of CAP_FIELDS) {
    if (field.money && !includeMoney) {
      const existing = saved?.[field.key];
      if (typeof existing === "number" && existing > 0) limits[field.key] = existing;
      continue;
    }
    const raw = form[field.key].trim();
    if (!raw) continue;
    const n = parseAmount(raw);
    if (!Number.isFinite(n) || n < 0 || (field.integer && n > 0 && !Number.isInteger(n))) {
      invalidFields[field.key] = true;
      valid = false;
      continue;
    }
    if (n > 0) limits[field.key] = n;
  }

  return { valid, limits, invalidFields };
}

export const capPeriodLabel = (t: TFunction, period: UsageCapState["period"], unit: UsageCapState["unit"]): string =>
  t(PERIOD_LABELS[period][unit]);

export const DEFAULT_ALERT_PERCENTS: readonly number[] = [80];
export const ALERT_PERCENT_PRESETS: readonly number[] = [50, 75, 80, 90];
export const MAX_ALERT_PERCENTS = 5;

/** Effective alert threshold marks for a progress bar, falling back to `[80]`. */
export function effectiveAlertMarks(alertPercents?: readonly number[] | null): number[] {
  if (!alertPercents || alertPercents.length === 0) return [...DEFAULT_ALERT_PERCENTS];
  return [...new Set(alertPercents.filter((n) => Number.isInteger(n) && n >= 1 && n <= 99))]
    .sort((a, b) => a - b)
    .slice(0, MAX_ALERT_PERCENTS);
}

/** Formats alert percentages for the comma-separated input (`"50, 75, 90"`). */
export function formatAlertPercentsInput(alertPercents?: readonly number[] | null): string {
  return effectiveAlertMarks(alertPercents).join(", ");
}

/** Parses comma/space-separated integer percentages in `1..99` (max 5). Empty resets to default `[80]`. */
export function parseAlertPercentsInput(raw: string): { valid: boolean; percents: number[]; isDefaultReset: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, percents: [...DEFAULT_ALERT_PERCENTS], isDefaultReset: true };
  const parts = trimmed.split(/[,;\s]+/).filter(Boolean);
  const unique = new Set<number>();
  for (const part of parts) {
    const clean = part.endsWith("%") ? part.slice(0, -1).trim() : part;
    if (!/^\d+$/.test(clean)) return { valid: false, percents: [], isDefaultReset: false };
    const n = Number(clean);
    if (!Number.isInteger(n) || n < 1 || n > 99) return { valid: false, percents: [], isDefaultReset: false };
    unique.add(n);
  }
  if (unique.size === 0 || unique.size > MAX_ALERT_PERCENTS) {
    return { valid: false, percents: [], isDefaultReset: false };
  }
  return { valid: true, percents: [...unique].sort((a, b) => a - b), isDefaultReset: false };
}

/** Toggles a preset threshold inside the current list (respecting the max of 5). */
export function toggleAlertPercent(current: readonly number[], preset: number): number[] {
  if (current.includes(preset)) {
    return current.filter((n) => n !== preset);
  }
  if (current.length >= MAX_ALERT_PERCENTS) return [...current];
  return [...current, preset].sort((a, b) => a - b);
}

export function sameAlertPercents(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Highest configured alert threshold crossed by `percent` (`< 100`), or null if none. */
export function crossedAlertPercent(percent: number, marks?: readonly number[] | null): number | null {
  let highest: number | null = null;
  for (const m of effectiveAlertMarks(marks)) {
    if (percent >= m) highest = m;
  }
  return highest;
}

export const capLevelOf = (state: Pick<UsageCapState, "warn" | "reached">): "limited" | "almost" | "ok" =>
  state.reached ? "limited" : state.warn ? "almost" : "ok";

export function capProgressLine(t: TFunction, locale: string, state: UsageCapState, canSeeMoney: boolean): string {
  const pct = formatPercent(locale, Math.min(100, state.percent));
  if (state.unit === "tokens") {
    return `${formatTokensShort(t, locale, state.used)} / ${formatTokensShort(t, locale, state.limit)} · ${pct}`;
  }
  if (!canSeeMoney) return pct;
  return `${formatUsd(locale, state.used)} / ${formatUsd(locale, state.limit)} · ${pct}`;
}

export const capResetLine = (t: TFunction, locale: string, resetsAt: string): string =>
  t("usageCaps.resetsAt", { when: upcomingAt(t, locale, resetsAt) });

export function capTotalsSummary(
  t: TFunction,
  locale: string,
  totals: UsageCapBucketTotals,
  canSeeMoney: boolean,
): { today: string; month: string } {
  const todayBase = t("usageCaps.todaySummary", { tokens: formatTokensShort(t, locale, totals.today.tokens) });
  const monthBase = t("usageCaps.monthSummary", { tokens: formatTokensShort(t, locale, totals.month.tokens) });
  return {
    today:
      canSeeMoney && totals.today.usd !== undefined
        ? `${todayBase} · ${formatUsd(locale, totals.today.usd)}`
        : todayBase,
    month:
      canSeeMoney && totals.month.usd !== undefined
        ? `${monthBase} · ${formatUsd(locale, totals.month.usd)}`
        : monthBase,
  };
}

function parseCapReasonCode(
  reason: string | undefined,
): { period: UsageCapState["period"]; unit: UsageCapState["unit"] } | null {
  if (!reason) return null;
  const match = /^(?:workspace|agent)_(day|month)_(usd|tokens)$/.exec(reason);
  if (!match) return null;
  return {
    period: match[1] as UsageCapState["period"],
    unit: match[2] as UsageCapState["unit"],
  };
}

export function usageCapNoticeLine(t: TFunction, locale: string, n: Pick<AppNotification, "latest">): string {
  const l = n.latest;
  const parsed = parseCapReasonCode(l.reason);
  const period = parsed ? capPeriodLabel(t, parsed.period, parsed.unit) : undefined;
  let detail: string | undefined;
  if (typeof l.limitUsd === "number") {
    detail = formatUsd(locale, l.limitUsd);
  } else if (typeof l.limitTokens === "number") {
    detail = formatTokensShort(t, locale, l.limitTokens);
  } else if (typeof l.percent === "number") {
    detail = formatPercent(locale, l.percent);
  }
  const resets = l.expiresAt ? t("usageCaps.notice.resets", { when: upcomingAt(t, locale, l.expiresAt) }) : undefined;
  return [period, detail, resets].filter(Boolean).join(" · ") || l.text || "";
}
