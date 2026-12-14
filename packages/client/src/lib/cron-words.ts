import type { TFunction } from "i18next";
import { joinNames } from "./format";

/*
 * A routine kept as a cron that no rule says (`cronToRule` reads none of an hour range or a step of the month's days:
 * the ronda every hour, the Doug team's research every two days), said in the person's words on every app. The
 * server's own description is English, for the models.
 */

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

/** `1-3,5` as weekdays; null for anything else. */
function weekdaysOf(field: string) {
  const out: (typeof DAYS)[number][] = [];
  for (const part of field.split(",")) {
    const range = /^([0-7])(?:-([0-7]))?$/.exec(part);
    if (!range) return null;
    const from = Number(range[1]);
    const to = Number(range[2] ?? range[1]);
    if (to < from) return null;
    for (let d = from; d <= to; d++) out.push(DAYS[d % 7] as (typeof DAYS)[number]);
  }
  return [...new Set(out)];
}

const clock = (hour: number, minute: number) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

/** "A cada 30 minutos" for a cron every N minutes (`*\/N * * * *`); null for any other. */
export function everyMinutes(cron: string): number | null {
  const c = cron.trim();
  const every = /^\*\/(\d+) \* \* \* \*$/.exec(c)?.[1] ?? (c === "* * * * *" ? "1" : null);
  return every ? Number(every) : null;
}

/** When a routine kept as `cron` runs, in the reader's words. */
export const cronSentence = (t: TFunction, cron: string): string =>
  cronSaid(t, cron) ?? t("recurrence.s.custom", { cron: cron.trim() });

/** The same, or null for a cron no sentence here says. */
export function cronSaid(t: TFunction, cron: string): string | null {
  const c = cron.trim();
  const minutes = everyMinutes(c);
  if (minutes) return t("recurrence.s.minutely", { count: minutes });
  const hourly = /^([0-5]?\d) \*(?:\/(\d{1,2}))? \* \* \*$/.exec(c);
  if (hourly) {
    const minute = Number(hourly[1]);
    const hours = Number(hourly[2] ?? 1);
    if (hours > 0 && hours < 24 && 24 % hours === 0) {
      const interval = t("recurrence.s.hourly", { count: hours });
      return minute === 0 ? interval : t("recurrence.s.hourStep", { interval, time: clock(0, minute) });
    }
  }
  const range = /^([0-5]?\d) (\d{1,2})-(\d{1,2}) \* \* (\S+)$/.exec(c);
  if (range) {
    const [minute, first, last] = [Number(range[1]), Number(range[2]), Number(range[3])];
    const field = range[4] as string;
    if (first < last && last < 24) {
      const times = { from: clock(first, minute), to: clock(last, minute) };
      if (field === "*") return t("recurrence.s.hourRange", times);
      if (field === "1-5") return t("recurrence.s.hourRangeBusiness", times);
      const days = weekdaysOf(field);
      if (days)
        return t("recurrence.s.hourRangeOn", {
          ...times,
          days: joinNames(
            days.map((d) => t(`recurrence.wd.${d}.abbr`)),
            t,
          ),
        });
    }
  }
  const step = /^([0-5]?\d) (\d{1,2}) \*\/(\d{1,2}) \* \*$/.exec(c);
  if (step) {
    const [minute, hour, n] = [Number(step[1]), Number(step[2]), Number(step[3])];
    if (hour < 24 && n >= 2 && n <= 31) {
      const time = clock(hour, minute);
      return n === 2 ? t("recurrence.s.oddDays", { time }) : t("recurrence.s.monthStep", { n, time });
    }
  }
  return null;
}
