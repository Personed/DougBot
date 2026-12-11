import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AppNotification } from "@talos/client";
import { changesOf, decisionCount, decisionsOf, readState } from "../../src/features/activity/decisions";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");
const NOW = new Date("2026-11-21T09:00:00.000Z");

function notice(over: Partial<AppNotification> & { id: string; kind: string }): AppNotification {
  return {
    waiting: true,
    groupKey: over.id,
    actors: [],
    count: 1,
    source: {},
    latest: {},
    readAt: null,
    doneAt: null,
    snoozedUntil: null,
    createdAt: "2026-11-21T08:00:00.000Z",
    updatedAt: "2026-11-21T08:00:00.000Z",
    ...over,
  } as AppNotification;
}

describe("Decisões: one source for the tab and the home's widget", () => {
  test("every kind that waits on this person counts, not only approvals (the owner's 0 on build 39)", () => {
    const inbox = [
      notice({ id: "1", kind: "approval" }),
      // A connection request to who may connect (doug-0039: `admin_ask`, reason `connector`).
      notice({ id: "2", kind: "admin_ask", latest: { reason: "connector" } }),
      notice({ id: "3", kind: "approval_cover" }),
      // The Zim's two waiting items on production were these: the old widget counted neither.
      notice({ id: "4", kind: "proposal_waiting" }),
      notice({ id: "5", kind: "team_watch" }),
      notice({ id: "6", kind: "usage_limit" }),
      notice({ id: "7", kind: "join_request" }),
    ];
    const d = decisionsOf(inbox, { waiting: 7 }, NOW);
    expect(d.count).toBe(7);
    expect(d.waiting.map((n) => n.id).sort()).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  });

  test("what doesn't wait, what is done and what is snoozed stay out", () => {
    const inbox = [
      notice({ id: "w", kind: "proposal_waiting" }),
      notice({ id: "info", kind: "mention", waiting: false }),
      notice({ id: "done", kind: "approval", doneAt: "2026-11-21T08:30:00.000Z" }),
      notice({ id: "later", kind: "approval", snoozedUntil: "2026-11-22T08:00:00.000Z" }),
    ];
    expect(decisionsOf(inbox, null, NOW).waiting.map((n) => n.id)).toEqual(["w"]);
  });

  test("the server's count wins when it knows more than the page loaded; never less than what shows", () => {
    expect(decisionCount([1, 2], { waiting: 9 })).toBe(9);
    expect(decisionCount([1, 2, 3], { waiting: 1 })).toBe(3);
    expect(decisionCount([], undefined)).toBe(0);
  });

  test("the tab and the widget read it the same way", () => {
    expect(src("features/activity/ActivityScreen.tsx")).toContain(
      "const waitingCount = decisionCount(waiting, counts);",
    );
    const widgets = src("features/home/WidgetBodies.tsx");
    expect(widgets).toContain("useDecisions()");
    expect(widgets).not.toContain("useWaitingItems");
    expect(src("features/activity/useDecisions.ts")).toContain('useNotifications(orgId, "waiting")');
  });
});

describe("a widget never says 0 while it loads or after a failed read", () => {
  test("loading, failed with nothing kept, ready (data kept through a failed refresh)", () => {
    expect(readState({ isError: false })).toBe("loading");
    expect(readState({ isError: true })).toBe("error");
    expect(readState({ data: { pages: [] }, isError: false })).toBe("ready");
    expect(readState({ data: { clients: [] }, isError: true })).toBe("ready");
  });

  test("the widgets show a quiet dash until they know", () => {
    const widgets = src("features/home/WidgetBodies.tsx");
    expect(widgets.match(/big=\{state === "ready" \? String\((count|total)\) : "—"\}/g)?.length).toBe(2);
    expect(widgets.match(/mobile\.vidro\.home\.readFailed/g)?.length).toBe(2);
  });
});

describe("Alterações: the clients' change requests from the portal's overview", () => {
  test("the bridge's and the embedded portal's overview alike: the adjusting column, most asking first", () => {
    const counts = (adjusting: number, approval = 0) => ({
      todo: 0,
      doing: 0,
      approval,
      adjusting,
      approved: 0,
      scheduled: 0,
      posted: 0,
    });
    const overview = [
      { client: "ipe", counts: counts(0, 3) },
      { client: "ventosul", counts: counts(1) },
      { client: "aurora", counts: counts(2, 1) },
    ];
    expect(changesOf(overview)).toEqual({
      total: 3,
      clients: [
        { client: "aurora", count: 2 },
        { client: "ventosul", count: 1 },
      ],
    });
  });

  test("posts sent back after a fix (waiting on the client) are not change requests: none asking is 0, truly", () => {
    expect(
      changesOf([
        {
          client: "aurora",
          counts: { todo: 0, doing: 0, approval: 5, adjusting: 0, approved: 6, scheduled: 1, posted: 196 },
        },
      ]),
    ).toEqual({
      total: 0,
      clients: [],
    });
  });
});

describe("decision rows show the thing's own picture", () => {
  test("a portal post's small copy, named by its version; a file's thumbnail; none without a file", async () => {
    const { noticeThumbPath, portalThumbPath } = await import("../../src/features/activity/decisions");
    expect(portalThumbPath("o 1", { client: "aurora", id: "ab/c", version: 3 })).toBe(
      "/api/app/organizations/o%201/portal/clients/aurora/items/ab%2Fc/thumbnail?v=3",
    );
    expect(portalThumbPath("o", { client: "c", id: "i" })).toBe(
      "/api/app/organizations/o/portal/clients/c/items/i/thumbnail",
    );
    expect(noticeThumbPath("o", { source: { artifactId: "f1" } })).toBe(
      "/api/app/organizations/o/artifacts/f1/picture?size=thumb",
    );
    expect(noticeThumbPath("o", { source: {} })).toBeNull();
  });

  test("the row loads the small copy lazily and cached, the icon until then and without one; two lines under at most", () => {
    const row = src("features/activity/DecisionRow.tsx");
    expect(row).toContain('cachePolicy="memory-disk"');
    expect(row).toContain("onError={() => setFailed(true)}");
    expect(row).toContain("<RNText numberOfLines={2} style={[styles.sub");
    expect(row).toContain("<RNText numberOfLines={2} style={[styles.title");
    const screen = src("features/activity/ActivityScreen.tsx");
    expect(screen).toContain("thumb={portalThumbPath(orgId, item)}");
    expect(screen).toContain('t("mobile.vidro.places.approvedShort")');
    expect(screen).toContain("thumb={leading ? null : noticeThumbPath(orgId, n)}");
  });
});
