import { useCalendar } from "@talos/client";
import { collapseRoutines, startOfDay, toItems } from "@talos/client/lib/calendar";
import { useMemo } from "react";
import { useOrgId } from "../shared/hooks";
import { AGENDA_DAYS, agendaDays, filterAgendaItems } from "./agenda";

/**
 * The workspace's calendar from today's midnight for `AGENDA_DAYS` days, as the web's items (`toItems`) with dense
 * routines collapsed once per range. Every reader asks the same range, so the tile, the widget and the screen share
 * one request (the cache is keyed by its start).
 */
export function useAgenda() {
  const orgId = useOrgId();
  const today = startOfDay(new Date());
  const day = today.getTime();
  const range = useMemo(() => {
    const from = new Date(day);
    const days = agendaDays(from);
    const end = new Date(day);
    end.setDate(end.getDate() + AGENDA_DAYS);
    return { from, days, fromIso: from.toISOString(), toIso: end.toISOString() };
  }, [day]);
  const query = useCalendar(orgId, range.fromIso, range.toIso);
  const items = useMemo(() => collapseRoutines(toItems(query.data), range.days), [query.data, range.days]);
  const scheduleItems = useMemo(() => filterAgendaItems(items, "schedule"), [items]);
  return { query, items, scheduleItems, today: range.from, days: range.days };
}
