import { and, type Database, eq, gte, inArray, isNotNull, isNull, lte, schema, sql } from "@talos/db";
import { sweepKanbanRoutineEvents } from "./kanban-events";
import { can, getMembership } from "./organizations";
import { RONDA_KANBAN_STALE_HOURS, RONDA_WHATSAPP_UNANSWERED_MS } from "./ronda-changes";
import { fireRoutineEvent } from "./routines";

const { calendarEvents, issues, routines, whatsappAccounts, whatsappChats } = schema;

/** Default window before a meeting starts to fire `calendar.event_starting_soon` (30 minutes). */
export const CALENDAR_STARTING_SOON_MS = 30 * 60_000;
/** How far back `calendar.event_ended` looks so an event that just ended isn't missed between sweeps (2 hours). */
export const CALENDAR_ENDED_LOOKBACK_MS = 2 * 3_600_000;

export interface ProactiveSweepResult {
  calendarStartingSoon: number;
  calendarEnded: number;
  issueOverdue: number;
  kanbanDueSoon: number;
  kanbanStale: number;
  whatsappUnanswered: number;
}

/**
 * Lightweight time-based sweep for proactive routine events (ADR doug-0089):
 * - `calendar.event_starting_soon`
 * - `calendar.event_ended`
 * - `issue.overdue`
 * - `kanban.card_due_soon`
 * - `kanban.card_stale`
 * - `whatsapp.chat_unanswered`
 *
 * Only queries tables for organizations that actually have an active routine listening to that event, and uses
 * deterministic window-scoped `dedupeKey`s so the same window never triggers twice.
 */
export async function sweepProactiveRoutineEvents(
  deps: { db: Database },
  options: {
    now?: Date;
    calendarStartingSoonMs?: number;
    calendarEndedLookbackMs?: number;
    kanbanStaleHours?: number;
    whatsappUnansweredMs?: number;
  } = {},
): Promise<ProactiveSweepResult> {
  const { db } = deps;
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const startingSoonMs = options.calendarStartingSoonMs ?? CALENDAR_STARTING_SOON_MS;
  const endedLookbackMs = options.calendarEndedLookbackMs ?? CALENDAR_ENDED_LOOKBACK_MS;
  const whatsappUnansweredMs = options.whatsappUnansweredMs ?? RONDA_WHATSAPP_UNANSWERED_MS;

  const active = await db
    .selectDistinct({ orgId: routines.orgId, event: routines.event })
    .from(routines)
    .where(
      and(
        eq(routines.active, true),
        isNull(routines.deletedAt),
        eq(routines.triggerType, "event"),
        inArray(routines.event, [
          "calendar.event_starting_soon",
          "calendar.event_ended",
          "issue.overdue",
          "kanban.card_due_soon",
          "kanban.card_stale",
          "whatsapp.chat_unanswered",
        ]),
      ),
    );

  const result: ProactiveSweepResult = {
    calendarStartingSoon: 0,
    calendarEnded: 0,
    issueOverdue: 0,
    kanbanDueSoon: 0,
    kanbanStale: 0,
    whatsappUnanswered: 0,
  };
  if (active.length === 0) return result;

  const orgsFor = (ev: string) => [...new Set(active.filter((r) => r.event === ev).map((r) => r.orgId))];

  // 1. calendar.event_starting_soon
  const startingOrgs = orgsFor("calendar.event_starting_soon");
  if (startingOrgs.length > 0) {
    const horizon = new Date(nowMs + startingSoonMs);
    const events = await db
      .select({
        id: calendarEvents.id,
        orgId: calendarEvents.orgId,
        title: calendarEvents.title,
        startAt: calendarEvents.startAt,
        endAt: calendarEvents.endAt,
      })
      .from(calendarEvents)
      .where(
        and(
          inArray(calendarEvents.orgId, startingOrgs),
          isNull(calendarEvents.deletedAt),
          gte(calendarEvents.startAt, now),
          lte(calendarEvents.startAt, horizon),
        ),
      );
    for (const ev of events) {
      result.calendarStartingSoon += await fireRoutineEvent(
        deps,
        ev.orgId,
        "calendar.event_starting_soon",
        {
          summary: `Calendar event "${ev.title}" starts at ${ev.startAt.toISOString()} (event ${ev.id})`,
          eventId: ev.id,
          title: ev.title,
          startAt: ev.startAt.toISOString(),
          endAt: ev.endAt.toISOString(),
        },
        { dedupeKey: `calendar.event_starting_soon:${ev.id}:${ev.startAt.toISOString()}` },
      ).catch(() => 0);
    }
  }

  // 2. calendar.event_ended
  const endedOrgs = orgsFor("calendar.event_ended");
  if (endedOrgs.length > 0) {
    const floor = new Date(nowMs - endedLookbackMs);
    const events = await db
      .select({
        id: calendarEvents.id,
        orgId: calendarEvents.orgId,
        title: calendarEvents.title,
        startAt: calendarEvents.startAt,
        endAt: calendarEvents.endAt,
      })
      .from(calendarEvents)
      .where(
        and(
          inArray(calendarEvents.orgId, endedOrgs),
          isNull(calendarEvents.deletedAt),
          gte(calendarEvents.endAt, floor),
          lte(calendarEvents.endAt, now),
        ),
      );
    for (const ev of events) {
      result.calendarEnded += await fireRoutineEvent(
        deps,
        ev.orgId,
        "calendar.event_ended",
        {
          summary: `Calendar event "${ev.title}" ended at ${ev.endAt.toISOString()} (event ${ev.id})`,
          eventId: ev.id,
          title: ev.title,
          startAt: ev.startAt.toISOString(),
          endAt: ev.endAt.toISOString(),
        },
        { dedupeKey: `calendar.event_ended:${ev.id}:${ev.endAt.toISOString()}` },
      ).catch(() => 0);
    }
  }

  // 3. issue.overdue
  const overdueOrgs = orgsFor("issue.overdue");
  if (overdueOrgs.length > 0) {
    const todayUtc = now.toISOString().slice(0, 10);
    const rows = await db
      .select({
        id: issues.id,
        orgId: issues.orgId,
        number: issues.number,
        title: issues.title,
        status: issues.status,
        dueDate: issues.dueDate,
      })
      .from(issues)
      .where(
        and(
          inArray(issues.orgId, overdueOrgs),
          inArray(issues.status, ["todo", "in_progress", "in_review"]),
          isNotNull(issues.dueDate),
          sql`${issues.dueDate} < ${todayUtc}`,
        ),
      );
    for (const iss of rows) {
      if (!iss.dueDate) continue;
      const dueEnd = Date.parse(`${iss.dueDate}T23:59:59Z`);
      if (Number.isNaN(dueEnd) || dueEnd >= nowMs) continue;
      result.issueOverdue += await fireRoutineEvent(
        deps,
        iss.orgId,
        "issue.overdue",
        {
          summary: `Issue #${iss.number} "${iss.title}" is past its due date (${iss.dueDate}) (id ${iss.id})`,
          issueId: iss.id,
          number: iss.number,
          title: iss.title,
          status: iss.status,
          dueDate: iss.dueDate,
        },
        { dedupeKey: `issue.overdue:${iss.id}:${iss.dueDate}` },
      ).catch(() => 0);
    }
  }

  // 4. whatsapp.chat_unanswered
  const waOrgs = orgsFor("whatsapp.chat_unanswered");
  if (waOrgs.length > 0) {
    const thresholdDate = new Date(nowMs - whatsappUnansweredMs);
    const maxLookbackDate = new Date(nowMs - 7 * 86_400_000);
    const rows = await db
      .select({
        chatId: whatsappChats.id,
        orgId: whatsappChats.orgId,
        accountId: whatsappChats.accountId,
        name: whatsappChats.name,
        jid: whatsappChats.jid,
        lastAt: whatsappChats.lastAt,
        lastText: whatsappChats.lastText,
        accountLabel: whatsappAccounts.label,
        people: whatsappAccounts.people,
      })
      .from(whatsappChats)
      .innerJoin(whatsappAccounts, eq(whatsappAccounts.id, whatsappChats.accountId))
      .where(
        and(
          inArray(whatsappChats.orgId, waOrgs),
          eq(whatsappChats.lastFromMe, false),
          eq(whatsappChats.needsPerson, false),
          isNotNull(whatsappChats.lastAt),
          lte(whatsappChats.lastAt, thresholdDate),
          gte(whatsappChats.lastAt, maxLookbackDate),
        ),
      );
    for (const r of rows) {
      if (!r.lastAt) continue;
      const msgSec = Math.floor(r.lastAt.getTime() / 1000);
      const who = r.name || r.jid.replace(/@.*/, "");
      result.whatsappUnanswered += await fireRoutineEvent(
        deps,
        r.orgId,
        "whatsapp.chat_unanswered",
        {
          summary: `WhatsApp chat with "${who}" on "${r.accountLabel}" has been unanswered since ${r.lastAt.toISOString()} (chat ${r.chatId})`,
          chatId: r.chatId,
          accountId: r.accountId,
          accountLabel: r.accountLabel,
          contact: who,
          lastAt: r.lastAt.toISOString(),
        },
        {
          dedupeKey: `whatsapp.chat_unanswered:${r.chatId}:${msgSec}`,
          visibleTo: async (userId) => {
            if (r.people.includes(userId)) return true;
            const m = await getMembership(db, userId, r.orgId);
            return Boolean(m && can(m, "manage_connectors"));
          },
        },
      ).catch(() => 0);
    }
  }

  // 5 & 6. kanban.card_due_soon and kanban.card_stale
  const kb = await sweepKanbanRoutineEvents(deps, {
    now,
    defaultStaleHours: options.kanbanStaleHours ?? RONDA_KANBAN_STALE_HOURS,
  });
  result.kanbanDueSoon = kb.dueSoon;
  result.kanbanStale = kb.stale;

  return result;
}
