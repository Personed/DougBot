import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Approval } from "@talos/client";
import { approvalDrafts } from "@talos/client/lib/approval-draft";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/** Posts and messages drafted on a social network, as the posts they will be (docs/adr/doug-0140-post-draft-cards.md). */

afterEach(() => {
  cleanup();
  approvalDrafts.clear();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

function draft(base: Approval, id: string, text: string, minutes: number, kind: "post" | "message" = "post"): Approval {
  return {
    ...base,
    id,
    tool: kind === "post" ? "x_create_post" : "x_send_direct_message",
    scope: kind === "post" ? "x:posts.write" : "x:dm.write",
    title: "Post on X",
    detail: `text=${text}`,
    connector: "x",
    connectorAccount: "@acme",
    params: kind === "post" ? { text } : { to: "ana", text },
    why: null,
    editableDraft: { subject: null, body: { value: text, maxLength: 280, required: true }, bcc: null, from: null },
    post: { network: "x", kind, account: "@acme", to: kind === "message" ? "@ana" : null, text, media: 0, link: null },
    createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
  };
}

function seeded(...drafts: [string, ("post" | "message")?][]) {
  const state = seedState();
  const [merge] = state.approvals;
  if (!merge) throw new Error("no approval");
  state.approvals.splice(
    0,
    1,
    ...drafts.map(([text, kind], i) => draft(merge, `ap-p${i + 1}`, text, drafts.length - i, kind)),
  );
  const card = state.messages.find((m) => m.id === "msg-card");
  if (card) card.meta = { ...card.meta, approvalId: "ap-p1" };
  for (const a of state.approvals) if (a.id.startsWith("ap-p")) a.messageId = "msg-card";
  return state;
}

const decided = (state: ReturnType<typeof seedState>) =>
  state.approvals.filter((a) => a.id.startsWith("ap-p")).map((a) => [a.id, a.status]);

describe("drafts on cards", () => {
  test("three drafts side by side, each with its account, words, Discard and Post; nothing goes before a press", async () => {
    const state = seeded(["Quality-of-life updates are live."], ["Calls are here."], ["Oi Ana!", "message"]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const cards = () => [...document.querySelectorAll(".pd-card")] as HTMLElement[];
    expect(cards().map((c) => c.querySelector(".pd-card__text")?.textContent)).toEqual([
      "Quality-of-life updates are live.",
      "Calls are here.",
      "Oi Ana!",
    ]);
    expect(document.querySelector(".pd-row.ac-carousel")).toBeTruthy();
    expect(document.body.textContent).toContain("Nada sai até você apertar o botão do cartão.");
    const [first, second, third] = cards();
    if (!first || !second || !third) throw new Error("no cards");
    expect(first.textContent).toContain("@acme");
    expect(third.textContent).toContain("Mensagem direta");
    expect(third.textContent).toContain("Para @ana");
    // A message is high risk: slid to send, in the card's own words, never "Deslize para aprovar".
    expect(third.querySelector(".ac-slide")?.textContent).toContain("Deslize para enviar");
    expect(decided(state).every(([, s]) => s === "pending")).toBe(true);

    await click(within(second).getByRole("button", { name: "Descartar" }));
    expect(decided(state)).toEqual([
      ["ap-p1", "pending"],
      ["ap-p2", "refused"],
      ["ap-p3", "pending"],
    ]);
    await click(within(cards()[0] as HTMLElement).getByRole("button", { name: /Postar/ }));
    expect(decided(state)[0]).toEqual(["ap-p1", "approved"]);
  });

  test("the agent's words stay over its drafts while any waits, after the card that carried them is decided", async () => {
    const state = seeded(["First."], ["Second."]);
    const first = state.approvals.find((a) => a.id === "ap-p1");
    if (first) first.why = "Aqui estão dois posts. Nada sai até você apertar Postar.";
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    expect(document.body.textContent).toContain("Aqui estão dois posts.");
    const [card] = [...document.querySelectorAll(".pd-card")] as HTMLElement[];
    if (!card) throw new Error("no card");
    await click(within(card).getByRole("button", { name: "Descartar" }));
    expect(decided(state)[0]).toEqual(["ap-p1", "refused"]);
    expect(document.body.textContent).toContain("Aqui estão dois posts.");
  });

  test("one draft alone is one card, full width", async () => {
    const state = seeded(["Just this one."]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    expect(document.querySelectorAll(".pd-card").length).toBe(1);
    expect(document.querySelector(".pd-row--one")).toBeTruthy();
  });
});
