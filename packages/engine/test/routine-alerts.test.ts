import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import { drainOutbox, runRoutineNow } from "../src";
import { routineAlertsOf } from "../src/hand-off";
import { markNotificationDone } from "../src/notifications";
import { alertDueLater, alertDueSoon, pushWorthy } from "../src/push";
import { type Fixture, setup } from "./fixtures";
import { channelRoutine, messagesIn, routineDeps } from "./routine-fixtures";

/**
 * What a routine found that needs a person goes to Início as an alert, never into the chat
 * (docs/adr/doug-0165-routine-alerts.md).
 */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const isRoutine = (req: ModelRequest) => (req.tools ?? []).some((t) => t.name === "hand_off");
const seen = (req: ModelRequest) => JSON.stringify(req.messages);

const EMPTY_WEEK = { key: "empty-week", title: "A semana está sem posts", text: "6 prontos esperam aprovação." };
const TESTS = { key: "test-posts", title: "2 posts de teste em 31/12", text: "Iriam ao ar às 23h30." };

/** Each routine run hands off the next list of `runs`; the run after `hand_off` just finishes. */
async function withRuns(runs: unknown[][]) {
  let at = 0;
  const briefs: string[] = [];
  f = await setup({
    handOff: true,
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["A conversation run should not have run."] };
      if (seen(req).includes('"hand_off"') && seen(req).includes("Nothing was posted in the chat"))
        return { chunks: ["Conferi a fila."] };
      briefs.push(JSON.stringify(req));
      const alerts = runs[at++] ?? [];
      return { chunks: [], toolUses: [{ name: "hand_off", input: { alerts } }] };
    },
  });
  const routine = await channelRoutine(f, { name: "Conferência da fila", prompt: "Confira a fila de posts." });
  const run = async () => {
    await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, f.handlers);
  };
  const alerts = () =>
    f.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.orgId, f.org.id), eq(schema.notifications.kind, "routine_alert")));
  return { routine, run, alerts, briefs };
}

describe("a routine's alerts", () => {
  test("reach its creator on Início, waiting, and nothing is posted in the chat", async () => {
    const { routine, run, alerts } = await withRuns([[EMPTY_WEEK]]);
    await run();
    expect(await messagesIn(f, f.general.id)).toEqual([]);
    const [row] = await alerts();
    expect(row?.userId).toBe(f.owner.id);
    expect(row?.waiting).toBe(true);
    expect(row?.groupKey).toBe(`routine-alert:${routine.id}:empty-week`);
    expect(row?.latest).toEqual({ title: EMPTY_WEEK.title, text: EMPTY_WEEK.text });
    expect(row?.source).toMatchObject({ routineId: routine.id, label: "Conferência da fila" });
    const [ran] = await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routine.id));
    expect(ran?.status).toBe("reported");
    expect(ran?.messageId).toBeNull();
  });

  test("the next run reads what is open, keeps what it lists again and resolves what it left out", async () => {
    const { run, alerts, briefs } = await withRuns([[EMPTY_WEEK, TESTS], [EMPTY_WEEK], []]);
    await run();
    expect((await alerts()).filter((a) => !a.doneAt)).toHaveLength(2);
    await run();
    expect(briefs[1]).toContain("Open on Início now");
    expect(briefs[1]).toContain("test-posts");
    const second = await alerts();
    expect(second.find((a) => a.groupKey.endsWith("test-posts"))?.doneAt).not.toBeNull();
    // Found again with the same words: the same row, not read again or counted twice.
    const kept = second.find((a) => a.groupKey.endsWith("empty-week"));
    expect(kept?.doneAt).toBeNull();
    expect(kept?.count).toBe(1);
    await run();
    expect((await alerts()).every((a) => a.doneAt !== null)).toBe(true);
  });

  test("one a person resolved stays resolved while the routine says the same", async () => {
    const { run, alerts } = await withRuns([[EMPTY_WEEK], [], [EMPTY_WEEK]]);
    await run();
    const [row] = await alerts();
    await markNotificationDone({ db: f.db }, f.owner.id, f.org.id, row?.id ?? "", true);
    await run();
    await run();
    expect((await alerts()).filter((a) => !a.doneAt)).toEqual([]);
  });
});

describe("hand_off's alerts", () => {
  test("are cleaned: plain keys, each once, a day as noon UTC", () => {
    expect(routineAlertsOf(undefined)).toEqual({ alerts: undefined });
    expect(routineAlertsOf([])).toEqual({ alerts: [] });
    expect(routineAlertsOf([{ key: " Semana Vazia ", title: " Sem posts ", due_at: "2026-12-10" }])).toEqual({
      alerts: [{ key: "semana-vazia", title: "Sem posts", dueAt: "2026-12-10T12:00:00.000Z" }],
    });
    expect(
      "error" in
        routineAlertsOf([
          { key: "a", title: "x" },
          { key: "A", title: "y" },
        ]),
    ).toBe(true);
    expect("error" in routineAlertsOf([{ key: "a", title: "x", due_at: "amanhã" }])).toBe(true);
    expect("error" in routineAlertsOf([{ key: "a" }])).toBe(true);
  });
});

describe("an alert on the phone", () => {
  const now = new Date("2026-12-09T11:00:00Z");
  const row = (latest: Record<string, unknown>) => ({
    kind: "routine_alert",
    waiting: true,
    readAt: null,
    doneAt: null,
    snoozedUntil: null,
    latest,
  });

  test("rings as the desktop does, but for a deadline still far off (doug-0165, addendum 2026-12-11)", () => {
    expect(alertDueSoon({ dueAt: "2026-12-10T12:00:00Z" }, now)).toBe(true);
    expect(alertDueSoon({ dueAt: "2026-12-12T12:00:00Z" }, now)).toBe(false);
    expect(alertDueSoon({}, now)).toBe(false);
    expect(alertDueLater({ dueAt: "2026-12-12T12:00:00Z" }, now)).toBe(true);
    expect(alertDueLater({ dueAt: "2026-12-10T12:00:00Z" }, now)).toBe(false);
    expect(alertDueLater({}, now)).toBe(false);
    expect(alertDueLater({ dueAt: "amanhã" }, now)).toBe(false);
    // No deadline: what the routine was asked to tell rings the phone, as its banner rings the desktop.
    expect(pushWorthy(row({ title: "Sem posts" }), now)).toBe(true);
    expect(pushWorthy(row({ title: "Sem posts", dueAt: "2026-12-10T12:00:00Z" }), now)).toBe(true);
    expect(pushWorthy(row({ title: "Sem posts", dueAt: "2026-12-12T12:00:00Z" }), now)).toBe(false);
    // The person's choice still wins: "Esperando você" off, nothing rings.
    expect(pushWorthy(row({ title: "Sem posts" }), now, { waiting: false })).toBe(false);
  });
});
