import type { PortalItem } from "@talos/client";
import {
  portalAhead,
  portalDayOf,
  portalSendDate,
  portalSendIn,
  portalTimeOf,
  portalWallIn,
  zoneToday,
} from "@talos/client/lib/portal";
import { type ClockTime, dayChoices, dayOffsetOf, defaultCustom } from "../reminders/logic";

/**
 * "Pronto para agendar" (ADR 9001, addendum 2026-11-17), on Pendentes: approved posts nobody scheduled yet, each
 * scheduled from a sheet with the app's own day and time picker. Pure, so it is unit-tested. The rules are the
 * web's `ScheduleDialog`: a day and a time on the clock of the zone picked (`zone`; Brasília's, the portal's own, by
 * default), sent as the same moment on Brasília's (`portalSendIn`), confirmed only while they are ahead in that zone,
 * and starting on the post's own proposed date when it has one still ahead. Without a zone, this device's clock.
 */

/** Days the picker offers by default: today and the next 13. */
export const SCHEDULE_DAYS = 14;
/** At most this many days, so a far proposed date still shows as picked. */
const MAX_DAYS = 62;

export interface SchedulePick {
  dayOffset: number;
  time: ClockTime;
}

/** The rows: approved posts not released yet (the list may lag a schedule from elsewhere by one read). */
export const toScheduleRows = <T extends Pick<PortalItem, "status" | "released">>(items: readonly T[]): T[] =>
  items.filter((i) => i.status === "approved" && !i.released);

/** A local midnight as the portal's day (`YYYY-MM-DD`), without `toISOString` (UTC would move the day). */
export function ymdOf(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** `HH:MM` of a time of day. */
export const hhmmOf = (t: ClockTime) => `${String(t.hour).padStart(2, "0")}:${String(t.minute).padStart(2, "0")}`;

/**
 * Where the sheet starts and how many days it offers: the post's proposed date while ahead, else the reminder's start.
 * The days are `zone`'s calendar, as local midnights carrying its numbers (`zoneToday`).
 */
export function scheduleStart(
  item: Pick<PortalItem, "scheduledFor">,
  now = new Date(),
  zone?: string,
): { days: Date[]; pick: SchedulePick } {
  const clock = zone ? zoneToday(now, zone) : now;
  const wall = zone
    ? portalWallIn(item.scheduledFor, zone)
    : { day: portalDayOf(item.scheduledFor), time: portalTimeOf(item.scheduledFor) };
  const day = wall?.day;
  const time = wall?.time;
  if (day && time && portalAhead(day, time, now, zone)) {
    const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
    const [hour = 0, minute = 0] = time.split(":").map(Number);
    const offset = dayOffsetOf(new Date(y, m - 1, d), clock);
    if (offset >= 0 && offset < MAX_DAYS)
      return {
        days: dayChoices(clock, Math.max(SCHEDULE_DAYS, offset + 1)),
        pick: { dayOffset: offset, time: { hour, minute } },
      };
  }
  return { days: dayChoices(clock, SCHEDULE_DAYS), pick: defaultCustom(clock) };
}

/**
 * The days offered after the zone changed: as many, from that zone's today, the pick kept on the same date when it
 * is still offered (its first day otherwise).
 */
export function scheduleRezone(
  days: readonly Date[],
  pick: SchedulePick,
  zone: string,
  now = new Date(),
): { days: Date[]; pick: SchedulePick } {
  const picked = days[pick.dayOffset];
  const next = dayChoices(zoneToday(now, zone), days.length);
  const offset = picked ? next.findIndex((d) => ymdOf(d) === ymdOf(picked)) : -1;
  return { days: next, pick: { ...pick, dayOffset: Math.max(0, offset) } };
}

/** The pick as the portal takes it (`YYYY-MM-DDTHH:MM`, Brasília's clock), or null when the day isn't one offered. */
export function scheduleSendOf(days: readonly Date[], pick: SchedulePick, zone?: string): string | null {
  const day = days[pick.dayOffset];
  if (!day) return null;
  return zone ? portalSendIn(ymdOf(day), hhmmOf(pick.time), zone) : portalSendDate(ymdOf(day), hhmmOf(pick.time));
}

/** The pick on its own zone's clock (`YYYY-MM-DDTHH:MM`), to show as picked; null when the day isn't one offered. */
export function schedulePicked(days: readonly Date[], pick: SchedulePick): string | null {
  const day = days[pick.dayOffset];
  return day ? portalSendDate(ymdOf(day), hhmmOf(pick.time)) : null;
}

/** Whether the pick may be confirmed: a day offered and a time still ahead in `zone` (this device's, without one). */
export function scheduleReady(days: readonly Date[], pick: SchedulePick, now = new Date(), zone?: string): boolean {
  const day = days[pick.dayOffset];
  return Boolean(day) && portalAhead(day ? ymdOf(day) : null, hhmmOf(pick.time), now, zone);
}

/** The Pendentes tab's badge: what needs you plus the approved posts ready to schedule, the two sections' counts. */
export const pendingBadge = (waiting: number, toSchedule: number) => Math.max(0, waiting) + Math.max(0, toSchedule);
