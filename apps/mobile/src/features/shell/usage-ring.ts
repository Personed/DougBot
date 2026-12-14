import type { PlanAccountUsage } from "@talos/client";
import { brandOf } from "@talos/client/lib/plan-usage";
import { type PlanLevel, planLevel, planState, planWindows } from "@talos/ui/plan-state";
import type { Scheme } from "@/ui/palette";
import { tightestAccount } from "../usage/sheet-logic";

/** Pure selection and concentric-ring arc geometry for `HeaderUsageRing`. */

/**
 * Concentric ring geometry for `HeaderUsageRing`: matches `ICON_BUTTON_SIZE` (40 pt) so the usage button aligns with
 * `NoticesButton` and the account avatar in `TabTop`, with clean radial clearance between the two rings and the 14 pt
 * centered provider mark.
 */
export const USAGE_RING_GEOMETRY = {
  box: 40,
  center: 20,
  outerR: 16.5,
  innerR: 12.8,
  outerStroke: 2.3,
  innerStroke: 1.8,
} as const;

/**
 * Touch slop for `HeaderUsageRing`: keeps the 40 pt circle at or above Apple's 44 pt touch target (`40 + 2 + 2 = 44`
 * horizontally, `40 + 4 + 4 = 48` vertically) while leaving a 2 pt dead zone before the adjacent `NoticesButton`
 * (`hitSlop = 4`, `gap = 8` in `TabScreen`: `2 + 4 = 6 < 8`).
 */
export const USAGE_RING_HIT_SLOP = { top: 4, bottom: 4, left: 2, right: 2 } as const;

export interface HeaderUsageSummary {
  markId: string;
  brand: string;
  outerPercent: number;
  innerPercent: number | null;
  level: PlanLevel;
}

export interface UsageRingWords {
  a11y: (brand: string, percent: number) => string;
}

const WORDS: Record<"pt" | "en", UsageRingWords> = {
  pt: { a11y: (brand, percent) => `Uso de IA: ${brand}, ${percent}%` },
  en: { a11y: (brand, percent) => `AI usage: ${brand}, ${percent}%` },
};

export function usageRingWords(lang: string | undefined): UsageRingWords {
  return lang?.toLowerCase().startsWith("pt") ? WORDS.pt : WORDS.en;
}

function clampPercent(v: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

/**
 * The tightest signed-in AI plan account with active usage windows (`tightestAccount`, the sheet's too): its primary +
 * optional secondary window percentages for concentric rings. Returns `null` when no usage data is present.
 */
export function selectHeaderUsage(accounts: readonly PlanAccountUsage[], now = Date.now()): HeaderUsageSummary | null {
  const account = tightestAccount(accounts, now);
  if (!account?.usage) return null;
  const windows = planWindows(account.usage, now);
  const first = windows[0];
  if (!first) return null;
  const outerPercent = clampPercent(first.used);
  const second = windows.length > 1 ? windows[1] : undefined;
  return {
    markId: account.provider ?? account.kind,
    brand: brandOf(account),
    outerPercent,
    innerPercent: second ? clampPercent(second.used) : null,
    level: planLevel(outerPercent, planState(account.usage, now).state === "limited"),
  };
}

export function ringStrokeDashoffset(percent: number, radius: number): { circumference: number; dashOffset: number } {
  const r = typeof radius === "number" && Number.isFinite(radius) && radius > 0 ? radius : 1;
  const pct = clampPercent(percent);
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - pct / 100);
  return { circumference, dashOffset };
}

export function ringToneColor(level: PlanLevel, scheme: Scheme): string {
  const dark = scheme === "dark";
  if (level === "limited" || level === "critical") return dark ? "#FF5A5F" : "#DC2626";
  if (level === "almost") return dark ? "#F59E0B" : "#B45309";
  return dark ? "#D97706" : "#8c7100";
}
