import { and, type Database, eq, inArray, isNull, schema, sql } from "@talos/db";

const { portalCards, portalLists, portalPosts } = schema;

/**
 * A calendar day written `YYYY-MM-DD` (alone or with its time after it) that exists: "2027-02-28" is one,
 * "2027-02-30" and "2027-13-01" are not. Card dates are free text, from people and from the agents' tool, so nothing
 * reads one as a day before this says it is.
 */
export function realDay(value: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(value ?? "");
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(Date.UTC(y, mo - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === mo - 1 && at.getUTCDate() === d
    ? `${m[1]}-${m[2]}-${m[3]}`
    : null;
}

/**
 * Why an agent's card day is refused, in words it can act on (the `portal_card` and `portal_plan` tools), or null.
 * `produce_on` is a day that exists; a `post_on`/`date` written as a day (`YYYY-MM-DD…`) must exist too, while words
 * ("semana que vem") pass.
 */
export function cardDayRefusal(field: string, value: string | null | undefined, kind: "day" | "date"): string | null {
  if (!value) return null;
  if (kind === "day") {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && realDay(value)
      ? null
      : `\`${field}\` is a day that exists, YYYY-MM-DD: "${value}" isn't one. Send it again with a real day.`;
  }
  return /^\d{4}-\d{2}-\d{2}/.test(value) && !realDay(value)
    ? `\`${field}\` "${value}" isn't a day that exists. Send it again with a real day, YYYY-MM-DDTHH:MM (for example 2027-02-28T10:00).`
    : null;
}

/** How many lists one pass looks at. */
const BACKFILL_BATCH = 200;

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

/**
 * The week a list's posts cover (their days, `YYYY-MM-DD`, any order, repeats counted): the span from the first to the
 * last when it fits in seven days; past that, the seven-day window that holds the most of them (the earliest on a
 * tie), from its first post to its last. Null with no day.
 */
export function weekOfDays(days: string[]): { from: string; to: string } | null {
  const sorted = [...days].sort();
  let best: { from: string; to: string; count: number } | null = null;
  for (let i = 0; i < sorted.length; i++) {
    const start = dayNumber(sorted[i] as string);
    let j = i;
    while (j + 1 < sorted.length && dayNumber(sorted[j + 1] as string) - start <= 6) j++;
    const count = j - i + 1;
    if (!best || count > best.count) best = { from: sorted[i] as string, to: sorted[j] as string, count };
  }
  return best ? { from: best.from, to: best.to } : null;
}

/**
 * Schedule lists made before a list held its own week (docs/adr/doug-0057-redesign-vidro-celular.md, addenda of
 * 2026-11-22) take it once, from the days of all their posts, sent to the client or not (a sent one's day is the one
 * the client has, as the board reads it: the portal's scheduled day, else the card's own), through `weekOfDays`. It
 * runs after boot on the workers' tick, never in the boot path (a card's date is tenant data), and marks every list it
 * looks at (`week_backfilled`), so each is read once: a week a person cleared, or a list made without one, stays so.
 * Dates that aren't real days (`realDay`) are skipped. Returns how many lists it looked at.
 */
export async function backfillListWeeks(db: Database): Promise<number> {
  const lists = await db
    .select({ id: portalLists.id, kind: portalLists.kind, startsOn: portalLists.startsOn })
    .from(portalLists)
    .where(isNull(portalLists.weekBackfilled))
    .limit(BACKFILL_BATCH);
  if (lists.length === 0) return 0;
  const ids = lists.map((l) => l.id);
  const cards = await db
    .select({
      list: portalCards.list,
      date: portalCards.date,
      scheduledFor: portalPosts.scheduledFor,
    })
    .from(portalCards)
    .leftJoin(portalPosts, eq(sql`${portalPosts.id}::text`, portalCards.item))
    .where(inArray(portalCards.list, ids));
  for (const list of lists) {
    let week: { from: string; to: string } | null = null;
    if (list.kind === "plan" && !list.startsOn) {
      const days = cards
        .filter((c) => c.list === list.id)
        .flatMap((c) => realDay(c.scheduledFor ? c.scheduledFor.toISOString() : c.date) ?? []);
      week = weekOfDays(days);
    }
    await db
      .update(portalLists)
      .set({ weekBackfilled: true, ...(week ? { startsOn: week.from, endsOn: week.to } : {}) })
      .where(and(eq(portalLists.id, list.id), isNull(portalLists.weekBackfilled)));
  }
  return lists.length;
}
