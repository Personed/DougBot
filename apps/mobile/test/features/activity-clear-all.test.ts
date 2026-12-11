import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { canClearAll, canReadAll } from "@talos/client/lib/notifications";
import { soundForEvent } from "@talos/client/lib/sounds";
import type { ActivityFilter } from "../../src/features/activity/logic";
import { countsDropped, matchingPresentedIds, stalePushBatches } from "../../src/features/push/stale-logic";

const src = (f: string) => readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8");

test("what the person brings back (the undo of Clear all) rings nothing on the phone; news does", () => {
  const events = src("features/shared/userEvents.ts");
  expect(events).toContain("soundForEvent(event, ");
  expect(events).not.toContain("soundForNotification(");
  const notification = {
    id: "n1",
    kind: "mention",
    waiting: false,
    readAt: null,
    doneAt: null,
    snoozedUntil: null,
  } as Parameters<typeof soundForEvent>[0]["notification"];
  expect(soundForEvent({ type: "notification.upserted", notification, alert: false }, false)).toBeNull();
  expect(soundForEvent({ type: "notification.upserted", notification }, false)).toBe("mention");
});

test("Clear all shows in Tudo only, and only with something beyond what waits on the person", () => {
  expect(src("features/activity/ActivityScreen.tsx")).toContain(
    "if (!canClearAll(filter, counts, items)) return null;",
  );
  const counts = { all: 5, mentions: 3, unread: 4, reactions: 1, waiting: 2 };
  const at = (filter: ActivityFilter) => canClearAll(filter, counts, []);
  expect(at("all")).toBe(true);
  expect(at("waiting")).toBe(false);
  expect(at("done")).toBe(false);
  expect(canClearAll("all", { ...counts, all: 2 }, [])).toBe(false);
});

test("Marcar tudo como lido shows only when something is unread, outside Feitas, and clears stale pushes", () => {
  const screen = src("features/activity/ActivityScreen.tsx");
  expect(screen).toContain("if (!canReadAll(filter, counts, unreadCount)) return null;");
  expect(screen).toContain('{ type: "readAll", filter: "all" }');
  expect(screen).toContain("void clearPresentedPushes(res.ids)");
  expect(canReadAll("waiting", { unread: 2 })).toBe(true);
  expect(canReadAll("all", { unread: 1 })).toBe(true);
  expect(canReadAll("waiting", { unread: 0 })).toBe(false);
  expect(canReadAll("done", { unread: 3 })).toBe(false);
  expect(canReadAll("waiting", undefined, 1)).toBe(true);
});

test("stale push clearing batches unique ids, detects count drops, and matches presented notifications", () => {
  expect(stalePushBatches(["a", "b", "a", "", "c"], 2)).toEqual([["a", "b"], ["c"]]);
  expect(countsDropped({ unread: 3, waiting: 1 }, { unread: 0, waiting: 1 })).toBe(true);
  expect(countsDropped({ unread: 0, waiting: 2 }, { unread: 0, waiting: 1 })).toBe(true);
  expect(countsDropped({ unread: 1, waiting: 1 }, { unread: 2, waiting: 1 })).toBe(false);
  expect(countsDropped(undefined, { unread: 0, waiting: 0 })).toBe(false);
  expect(
    matchingPresentedIds(
      [
        { identifier: "os-1", notificationId: "n1" },
        { identifier: "os-2", notificationId: "n2" },
        { identifier: "os-3" },
      ],
      new Set(["n2"]),
    ),
  ).toEqual(["os-2"]);
});
