import type { PortalItem } from "@talos/client";
import type { TFunction } from "i18next";

/*
 * The phone browser's places in plain functions (1:1 with the iPhone app, `apps/mobile/src/features/shell/places.ts`):
 * the badge's words, what is ready to schedule, and the top bar's bell for what waits on the person (the owner,
 * 4 December 2026, docs/adr/doug-0045-simple-mode.md). Apart from `Places.tsx`, so the top bar reads them without
 * importing the shell around it.
 */

/** Where the bell goes: Notificações in the lab's shape, Decisões with Modo Dev (as the app's `noticesButton`). */
export const noticesTo = (lab: boolean) => (lab ? "/org/$orgId/notifications" : "/org/$orgId/waiting");

/** The text of a tab's badge: nothing at zero, the count up to 99, then "99+" (matches `apps/mobile/src/lib/nav.ts`). */
export function mobileTabBadge(count: number): string | undefined {
  if (!Number.isFinite(count) || count <= 0) return undefined;
  return count > 99 ? "99+" : String(Math.floor(count));
}

/** Approved portal items ready to schedule (matches `apps/mobile/src/features/portal/schedule.ts`). */
export function countToSchedule(items: readonly Pick<PortalItem, "status" | "released">[]): number {
  return items.filter((item) => item.status === "approved" && !item.released).length;
}

/** The bell's page is open (`noticesTo`). */
export const onNoticesPage = (pathname: string, lab: boolean) =>
  new RegExp(`^/org/[^/]+/${lab ? "notifications" : "waiting"}(?:/|$)`).test(pathname);

/**
 * The top bar's bell on a phone browser, as the app's (`noticesButton`): Notificações in the lab's shape, Decisões'
 * mark with Modo Dev, the count of what waits on the person and what is ready to schedule as the tab's badge was, and
 * what a screen reader hears of both. `active` on its own page.
 */
export function phoneNotices(
  t: TFunction,
  orgId: string,
  pathname: string,
  count: number,
  lab: boolean,
): { href: string; icon: "bell" | "decide"; label: string; badge?: string; active: boolean } {
  const n = Math.max(0, Math.floor(count || 0));
  const word = lab ? t("notifications.title") : t("places.decisions");
  const badge = mobileTabBadge(n);
  return {
    href: noticesTo(lab).replace("$orgId", orgId),
    icon: lab ? "bell" : "decide",
    label: badge ? `${word}, ${t("notifications.summaryWaiting", { count: n })}` : word,
    ...(badge ? { badge } : {}),
    active: onNoticesPage(pathname, lab),
  };
}
