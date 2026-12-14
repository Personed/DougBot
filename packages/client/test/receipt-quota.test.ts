import { describe, expect, test } from "bun:test";
import { resources } from "@talos/i18n";
import i18next, { type TFunction } from "i18next";
import type { Message } from "../src/api/types";
import { applyReceiptEvent, quotaText, type ReceiptsState, receiptView, seedReceipt } from "../src/realtime/receipts";

const ids = { channelId: "c1", threadId: "m1", agentId: "doug", runId: "r1" };
const until = "2026-12-04T07:00:00.000Z";
const claimed = () =>
  applyReceiptEvent({}, { type: "message.claimed", channelId: "c1", messageId: "m1", agentId: "doug", runId: "r1" });
const parked = (state: ReceiptsState, quota?: { until?: string }) =>
  applyReceiptEvent(state, {
    type: "run.finished",
    ...ids,
    status: "waiting_input",
    outage: true,
    ...(quota ? { quota } : {}),
  });

describe("a run parked on a spent quota is not a provider that is down", () => {
  test("the event and the list say it, with the renewal", () => {
    expect(receiptView(parked(claimed(), { until }).m1).status).toEqual({
      kind: "outage",
      agents: ["doug"],
      quota: { until },
    });
    const message = {
      id: "m1",
      author: { type: "person", id: "u1" },
      mentionedAgentIds: [],
      receipts: {
        seenBy: [],
        pickedBy: ["doug"],
        handled: [{ agentId: "doug", runId: "r1", status: "waiting_input", outage: true, quota: {} }],
        blocked: [],
      },
    } as unknown as Message;
    expect(receiptView(seedReceipt({}, message).m1).status).toEqual({ kind: "outage", agents: ["doug"], quota: {} });
  });

  test("parked again on a provider that is down, the quota goes", () => {
    const status = receiptView(parked(parked(claimed(), { until })).m1).status;
    expect(status).toEqual({ kind: "outage", agents: ["doug"] });
  });

  test("the note the run posts while it waits never reads as its answer", () => {
    const state = applyReceiptEvent(claimed(), {
      type: "message.created",
      channelId: "c1",
      messageId: "note",
      message: {
        id: "note",
        threadId: "m1",
        agentRunId: "r1",
        author: { type: "agent", id: "doug" },
        meta: { bodyCode: "provider_wait_daily_quota", retrying: true },
      } as unknown as Message,
    });
    expect(receiptView(parked(state, { until }).m1).status?.kind).toBe("outage");
  });

  test("its words name the limit and when it is back, in every language", async () => {
    for (const [code, resource] of Object.entries(resources)) {
      const i18n = i18next.createInstance();
      await i18n.init({ lng: code, resources: { [code]: resource } });
      const t = i18n.t.bind(i18n) as TFunction;
      const now = Date.parse("2026-12-03T12:00:00.000Z");
      const line = quotaText(t, code, { until }, { count: 1, names: "Doug" }, now);
      const unknown = quotaText(t, code, {}, { count: 1, names: "Doug" }, now);
      for (const words of [line, unknown, quotaText(t, code, { until }, undefined, now), quotaText(t, code, {})]) {
        expect({ code, words }).not.toEqual({ code, words: expect.stringContaining("receipts.") });
        expect(words).not.toContain("{{");
      }
      expect(line).not.toBe(unknown);
    }
    const i18n = i18next.createInstance();
    await i18n.init({ lng: "pt-BR", resources: { "pt-BR": resources["pt-BR"] } });
    const t = i18n.t.bind(i18n) as TFunction;
    const names = { count: 1, names: "Doug" };
    expect(quotaText(t, "pt-BR", {}, names)).toBe("Doug: o limite de uso da IA acabou · tenta de novo sozinho");
    expect(quotaText(t, "pt-BR", { until }, names, Date.parse(until) - 60_000)).toContain("acabou · volta ");
  });
});
