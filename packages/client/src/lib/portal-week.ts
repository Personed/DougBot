import type { PlanCard, PortalWeek } from "../api/types";
import { portalDayOf } from "./portal";

/*
 * A card carried to another week of the schedule (docs/adr/doug-0057-redesign-vidro-celular.md, item 9, and its
 * addenda of 2026-11-22): a schedule list is a week of its own (`PortalList.week`, its first and last day), so the card
 * goes out on the same weekday of that week, at the same time. Only the list's week decides, never the dates of the
 * cards in it. One rule for the web and the phone: both compute the date here and save it with the move
 * (`PortalMove.date`).
 */

type MovedCard = Pick<PlanCard, "id" | "item" | "done" | "material" | "postOn"> & { date?: string | null };

/** A `YYYY-MM-DD` as a count of days, and back: the arithmetic of a move by whole weeks, free of time zones. */
const dayCount = (ymd: string) =>
  Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86_400_000;
const dayOfCount = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
/** Monday to Friday. */
const workingDay = (n: number) => {
  const weekday = new Date(n * 86_400_000).getUTCDay();
  return weekday >= 1 && weekday <= 5;
};

/** Whether a day (`YYYY-MM-DD`, or with its time) falls inside the week, its first and last day included. */
export const inWeek = (day: string, week: PortalWeek) => {
  const d = day.slice(0, 10);
  return d >= week.from && d <= week.to;
};

/** The list's first working day (Monday to Friday) within its week, else its first day: where an undated card goes. */
export function firstWorkingDay(week: PortalWeek): string {
  const from = dayCount(week.from);
  const to = dayCount(week.to);
  for (let n = from; n <= to; n++) if (workingDay(n)) return dayOfCount(n);
  return week.from;
}

/**
 * What a card carried into a list with this `week` does with its date:
 * - `moved`: it takes `date`, the same weekday and time in that week (the nearest day of the week when the week has
 *   no such weekday), or the week's first working day when it had no date;
 * - `kept`: it was sent to the client on the portal, so its date stays (`day`, the date the client has), and the apps
 *   say so;
 * - null: nothing changes and nothing is said (already in that week, the list has no week, a date in words, finished, a
 *   material).
 */
export type WeekMove = { kind: "moved"; date: string } | { kind: "kept"; day: string } | null;

export function weekMoveFor(card: MovedCard, week: PortalWeek | null | undefined): WeekMove {
  if (card.material || card.done || !week) return null;
  if (card.item) {
    const day = portalDayOf(card.postOn ?? card.date);
    return day && !inWeek(day, week) ? { kind: "kept", day } : null;
  }
  if (!card.date) return { kind: "moved", date: firstWorkingDay(week) };
  const day = portalDayOf(card.date);
  if (!day || inWeek(day, week)) return null;
  const from = dayCount(week.from);
  const to = dayCount(week.to);
  const shifted = dayCount(day) + Math.round(((from + to) / 2 - dayCount(day)) / 7) * 7;
  const landed = Math.min(to, Math.max(from, shifted));
  // Only the day changes: its time, and whatever else the portal wrote after it, stay as they were.
  return { kind: "moved", date: `${dayOfCount(landed)}${card.date.slice(10)}` };
}

/** The date a card carried into a list with this `week` takes; null when it keeps its own (`weekMoveFor`). */
export function weekMoveOf(card: MovedCard, week: PortalWeek | null | undefined): string | null {
  const move = weekMoveFor(card, week);
  return move?.kind === "moved" ? move.date : null;
}

/** A card sent to the client whose date falls outside its list's week: the card says "fora da semana". */
export function outsideWeek(card: MovedCard, week: PortalWeek | null | undefined): boolean {
  if (!week || !card.item || card.material) return false;
  const day = portalDayOf(card.postOn ?? card.date);
  return Boolean(day && !inWeek(day, week));
}

/**
 * A week asked for a list that came back without one: an outside approval portal from before weeks made the list but
 * doesn't keep its week. The apps say so in plain words (`portal.plan.weekUnsupported`), never a silent save.
 */
export const weekNotKept = (asked: PortalWeek | null | undefined, list: { week?: PortalWeek | null }) =>
  Boolean(asked && !list.week);
