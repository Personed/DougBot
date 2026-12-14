import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CalItem } from "@talos/client/lib/calendar";
import { addDays, startOfDay, toItems } from "@talos/client/lib/calendar";
import {
  AGENDA_DAYS,
  agendaDays,
  agendaFilterWords,
  agendaGroups,
  dayName,
  filterAgendaItems,
  routineMaker,
  todayGlance,
} from "../../src/features/calendar/agenda";
import { toolLiveLine } from "../../src/features/shell/tools";
import { translator } from "./fixtures";

const today = startOfDay(new Date(2026, 10, 21));
const at = (days: number, h: number, m = 0) => {
  const d = addDays(today, days);
  d.setHours(h, m, 0, 0);
  return d;
};
const event = (key: string, start: Date, minutes = 30, extra: Partial<CalItem> = {}): CalItem => ({
  key,
  kind: "event",
  source: "agent",
  title: key,
  start,
  end: new Date(start.getTime() + minutes * 60_000),
  allDay: false,
  recurring: false,
  people: [],
  ...extra,
});

describe("Agenda on the phone (the Ferramentas tile, its screen and the home's widget)", () => {
  test("it covers today and the next days, and only the days that hold something", () => {
    const days = agendaDays(today);
    expect(days).toHaveLength(AGENDA_DAYS);
    expect(days[0]?.getTime()).toBe(today.getTime());
    const items = [event("Aurora", at(0, 10)), event("Planejamento", at(1, 9, 30)), event("Revisão", at(3, 15))];
    expect(agendaGroups(items, days).map((g) => g.list.map((e) => e.item.title))).toEqual([
      ["Aurora"],
      ["Planejamento"],
      ["Revisão"],
    ]);
  });

  test("today at a glance: how many, and the next one still to come, else the day's first", () => {
    const items = [event("Aurora", at(0, 10)), event("Vento Sul", at(0, 15, 30)), event("Amanhã", at(1, 9))];
    expect(todayGlance(items, today, at(0, 9, 41))).toMatchObject({ count: 2, next: { item: { title: "Aurora" } } });
    expect(todayGlance(items, today, at(0, 12)).next?.item.title).toBe("Vento Sul");
    expect(todayGlance(items, today, at(0, 20)).next?.item.title).toBe("Aurora");
    expect(todayGlance([], today, at(0, 9))).toEqual({ count: 0, next: null });
  });

  test("days read Hoje and Amanhã, then their short date", () => {
    const words = { today: "Hoje", tomorrow: "Amanhã" };
    expect(dayName(today, today, words, "sáb, 21 nov")).toBe("Hoje");
    expect(dayName(addDays(today, 1), today, words, "dom, 22 nov")).toBe("Amanhã");
    expect(dayName(addDays(today, 2), today, words, "seg, 23 nov")).toBe("seg, 23 nov");
  });

  test('the tile says what today holds (the mock\'s "2 hoje"); nothing known or nothing today, its fixed line', async () => {
    const t = await translator("pt-BR");
    const facts = { doing: null, automatic: null, agents: null, people: null };
    expect(toolLiveLine(t, { key: "calendar" }, { ...facts, today: 2 })).toBe("2 hoje");
    expect(toolLiveLine(t, { key: "calendar" }, { ...facts, today: 0 })).toBeNull();
    expect(toolLiveLine(t, { key: "calendar" }, facts)).toBeNull();
  });
});

describe("two people's rondas in the Agenda", () => {
  test("a routine someone else set up says whose it is; one's own and events don't", () => {
    const [ronda] = toItems({
      events: [],
      routines: [
        {
          routineId: "r",
          name: "Ronda",
          agentId: "a",
          at: at(0, 9).toISOString(),
          target: { type: "conversation", channelId: "c" } as never,
          createdBy: "helena",
        },
      ],
      deadlines: [],
      proposals: [],
    });
    expect(routineMaker(ronda as CalItem, "marina")).toBe("helena");
    expect(routineMaker(ronda as CalItem, "helena")).toBeNull();
    expect(routineMaker(event("Aurora", at(0, 10), 30, { setBy: "helena" }), "marina")).toBeNull();
  });
});

describe("Agenda filter, dense routine collapsing, and screen performance", () => {
  const routineRun = (routineId: string, name: string, start: Date): CalItem => ({
    key: `${routineId}@${start.toISOString()}`,
    kind: "routine",
    source: "routine",
    title: name,
    start,
    end: new Date(start.getTime() + 15 * 60_000),
    allDay: false,
    recurring: true,
    routineId,
    agentId: "doug",
    owner: { type: "agent", id: "doug" },
    people: [{ type: "agent", id: "doug" }],
  });

  test("filterAgendaItems separates commitments from routine runs", () => {
    const meeting = event("Alinhamento", at(0, 10));
    const reminder: CalItem = { ...event("Lembrar envio", at(0, 14)), kind: "reminder", source: "reminder" };
    const deadline: CalItem = {
      ...event("Entregar arte", at(1, 0)),
      kind: "deadline",
      source: "deadline",
      allDay: true,
    };
    const ronda = routineRun("r1", "Ronda horária", at(0, 8));
    const mixed = [meeting, reminder, deadline, ronda];

    expect(filterAgendaItems(mixed, "schedule").map((i) => i.key)).toEqual([meeting.key, reminder.key, deadline.key]);
    expect(filterAgendaItems(mixed, "routines").map((i) => i.key)).toEqual([ronda.key]);
    expect(filterAgendaItems(mixed, "all")).toHaveLength(4);
  });

  test("dense routines (24 runs/day over 14 days = 336 runs) collapse to 14 rows total and stay out of schedule tab", () => {
    const days = agendaDays(today);
    const runs: CalItem[] = [];
    for (let d = 0; d < AGENDA_DAYS; d++) {
      for (let h = 0; h < 24; h++) {
        runs.push(routineRun("hourly", "Monitorar caixa", at(d, h)));
      }
    }
    const items = [event("Call semanal", at(0, 11)), ...runs];

    const schedule = agendaGroups(items, days, "schedule");
    expect(schedule).toHaveLength(1);
    expect(schedule[0]?.list.map((e) => e.item.title)).toEqual(["Call semanal"]);

    const routines = agendaGroups(items, days, "routines");
    expect(routines).toHaveLength(AGENDA_DAYS);
    for (const dayGroup of routines) {
      expect(dayGroup.list).toHaveLength(1);
      expect(dayGroup.list[0]?.day?.count).toBe(24);
    }
  });

  test("agendaFilterWords returns clean pt and en strings without semicolons or em dashes", () => {
    for (const lang of ["pt-BR", "en"]) {
      const w = agendaFilterWords(lang);
      for (const value of Object.values(w)) {
        expect(value.length).toBeGreaterThan(0);
        expect(value).not.toContain(";");
        expect(value).not.toContain("—");
      }
    }
    expect(agendaFilterWords("pt-BR").schedule).toBe("Compromissos");
    expect(agendaFilterWords("pt-BR").routines).toBe("Rotinas");
    expect(agendaFilterWords("en").schedule).toBe("Schedule");
    expect(agendaFilterWords("en").routines).toBe("Routines");
  });

  test("CalendarScreen uses virtualized Animated.FlatList, Segmented default schedule tab, and respects Vidro rules", () => {
    const screen = readFileSync(join(import.meta.dir, "../../src/features/calendar/CalendarScreen.tsx"), "utf8");
    expect(screen).toContain("Animated.FlatList");
    expect(screen).toContain("<Segmented");
    expect(screen).toContain('useState<AgendaTab>("schedule")');
    expect(screen).not.toContain("BlurView");
    expect(screen).not.toContain("boxShadow");
    expect(screen).not.toContain("allowFontScaling={false}");
  });
});
