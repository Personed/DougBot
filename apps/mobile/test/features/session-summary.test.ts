import { describe, expect, test } from "bun:test";
import { keys, type SessionSummary, sessionKeys } from "@talos/client";
import { QueryClient } from "@tanstack/react-query";
import { onSessionEvent, openItemsOf, startedByOf, summaryLine } from "@/features/sessions/session-summary";

/** The phone's side of a closed session's summary and of a channel-wide "Nova sessão" (doug-0056 addendum). */

const done = (text: string, openItems: string[] = []): SessionSummary => ({
  status: "done",
  title: "Fornecedor",
  text,
  decisions: [],
  openItems,
  files: [],
});

describe("a closed session's summary on the phone", () => {
  test("one short line once written; nothing while pending, empty or failed", () => {
    expect(summaryLine(done("Ana  registrou\no fornecedor."))).toBe("Ana registrou o fornecedor.");
    expect(summaryLine(done("x".repeat(300)), 20)).toHaveLength(20);
    for (const status of ["pending", "empty", "failed"] as const)
      expect(summaryLine({ ...done("texto"), status })).toBeNull();
    expect(summaryLine(null)).toBeNull();
    expect(openItemsOf(done("t", ["Confirmar o frete"]))).toEqual(["Confirmar o frete"]);
    expect(openItemsOf({ ...done("t", ["x"]), status: "pending" })).toEqual([]);
  });

  test("who started it: me, someone named, or nobody", () => {
    expect(startedByOf({ startedBy: { id: "u1", name: "Ana" } }, "u1")).toEqual({ you: true, name: "Ana" });
    expect(startedByOf({ startedBy: { id: "u2", name: "Bia" } }, "u1")).toEqual({ you: false, name: "Bia" });
    expect(startedByOf({ startedBy: null }, "u1")).toBeNull();
  });

  test("the realtime event reads the sessions again, and the messages when one started", async () => {
    const qc = new QueryClient();
    const stale = (key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated === true;
    const seeded = [sessionKeys.list("o", "c"), ["vidro", "sessions", "o", "c"], keys.messages("o", "c")];
    for (const key of seeded) qc.setQueryData(key, []);
    onSessionEvent(qc, "o", { channelId: "c", change: "summarized" });
    expect(seeded.map(stale)).toEqual([true, true, false]);
    onSessionEvent(qc, "o", { channelId: "c", change: "started" });
    expect(stale(keys.messages("o", "c"))).toBe(true);
  });
});
