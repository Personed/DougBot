import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Approval } from "@talos/client";
import { approvalDrafts } from "@talos/client/lib/approval-draft";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { fakeSockets } from "./fake-socket";
import { renderApp, settle } from "./render";

/** Editing an outbound message on its approval card (docs/adr/doug-0131-editable-approval-drafts.md). */

afterEach(() => {
  cleanup();
  approvalDrafts.clear();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const type = async (el: Element, value: string) => {
  await act(async () => fireEvent.change(el, { target: { value } }));
  await settle(2);
};

/** The seed's first request as a Slack post whose text may be edited. */
function post(base: Approval, id: string, text: string, minutes: number): Approval {
  return {
    ...base,
    id,
    tool: "slack_chat_post_message",
    scope: "",
    title: "Slack: Post message",
    detail: `chat_post_message · text=${text}`,
    connector: "slack",
    params: { channel: "#sales", text },
    editableDraft: { subject: null, body: { value: text, maxLength: 4000, required: true }, bcc: null, from: null },
    createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
  };
}

function seeded(...texts: string[]) {
  const state = seedState();
  const [merge] = state.approvals;
  if (!merge) throw new Error("no approval");
  state.approvals.splice(0, 1, ...texts.map((text, i) => post(merge, `ap-x${i + 1}`, text, texts.length - i)));
  const card = state.messages.find((m) => m.id === "msg-card");
  if (card) card.meta = { ...card.meta, approvalId: "ap-x1" };
  for (const a of state.approvals) if (a.id.startsWith("ap-x")) a.messageId = "msg-card";
  return state;
}

const review = () => document.querySelector(".ap-review") as HTMLElement;
const edits = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "approvals.edits").map((c) => c.args);

describe("an outbound message, edited before approving", () => {
  test("Edit opens its text; a change is sent with the approval, and Cancel drops it", async () => {
    const state = seeded("We ship on Friday.");
    await renderApp(`/org/${ORG_ID}/approvals`, { api: createFakeApi(state) });
    await settle(4);
    await click(document.querySelector('.ap-li[data-id="ap-x1"]') as HTMLElement);
    await click(within(review()).getByRole("button", { name: "Editar" }));
    const field = () => within(review()).getByRole("textbox", { name: "Mensagem" }) as HTMLTextAreaElement;
    expect(field().value).toBe("We ship on Friday.");
    await type(field(), "Something else");
    await click(within(review()).getByRole("button", { name: "Cancelar edição" }));
    expect(within(review()).queryByRole("textbox", { name: "Mensagem" })).toBeNull();

    await click(within(review()).getByRole("button", { name: "Editar" }));
    expect(field().value).toBe("We ship on Friday.");
    // Emptied, it can't go.
    await type(field(), "  ");
    const yes = () => review().querySelector('[data-approve="ap-x1"]') as HTMLButtonElement;
    expect(yes().disabled).toBe(true);
    expect(review().textContent).toContain("Escreva a mensagem.");
    await type(field(), "We ship on Monday.");
    expect(yes().disabled).toBe(false);
    expect(yes().textContent).toContain("Aprovar e enviar");
    await click(yes());
    expect(edits(state)).toEqual([["ap-x1", { body: "We ship on Monday." }]]);
  });

  test("Save closes the fields, shows the edited message, and its yes sends it", async () => {
    const state = seeded("We ship on Friday.");
    await renderApp(`/org/${ORG_ID}/approvals`, { api: createFakeApi(state) });
    await settle(4);
    await click(document.querySelector('.ap-li[data-id="ap-x1"]') as HTMLElement);
    await click(within(review()).getByRole("button", { name: "Editar" }));
    const field = () => within(review()).getByRole("textbox", { name: "Mensagem" }) as HTMLTextAreaElement;
    // Saved untouched, nothing is kept.
    await click(within(review()).getByRole("button", { name: "Salvar" }));
    expect(within(review()).queryByRole("textbox", { name: "Mensagem" })).toBeNull();
    expect(review().textContent).not.toContain("Editado por você");

    await click(within(review()).getByRole("button", { name: "Editar" }));
    await type(field(), "  ");
    expect((within(review()).getByRole("button", { name: "Salvar" }) as HTMLButtonElement).disabled).toBe(true);
    await type(field(), "We ship on Monday.");
    await click(within(review()).getByRole("button", { name: "Salvar" }));
    expect(within(review()).queryByRole("textbox", { name: "Mensagem" })).toBeNull();
    expect(review().textContent).toContain("Editado por você, ainda não aprovado");
    expect(review().textContent).toContain("We ship on Monday.");
    // Editing again opens what was saved.
    await click(within(review()).getByRole("button", { name: "Editar" }));
    expect(field().value).toBe("We ship on Monday.");
    await click(within(review()).getByRole("button", { name: "Salvar" }));
    const yes = review().querySelector('[data-approve="ap-x1"]') as HTMLButtonElement;
    expect(yes.textContent).toContain("Aprovar e enviar");
    await click(yes);
    expect(edits(state)).toEqual([["ap-x1", { body: "We ship on Monday." }]]);
  });

  test("a saved edit is dropped by Cancel editing", async () => {
    const state = seeded("We ship on Friday.");
    await renderApp(`/org/${ORG_ID}/approvals`, { api: createFakeApi(state) });
    await settle(4);
    await click(document.querySelector('.ap-li[data-id="ap-x1"]') as HTMLElement);
    await click(within(review()).getByRole("button", { name: "Editar" }));
    await type(within(review()).getByRole("textbox", { name: "Mensagem" }), "Changed");
    await click(within(review()).getByRole("button", { name: "Salvar" }));
    await click(within(review()).getByRole("button", { name: "Cancelar edição" }));
    expect(review().textContent).not.toContain("Editado por você");
    await click(review().querySelector('[data-approve="ap-x1"]') as HTMLElement);
    expect(edits(state)).toEqual([]);
  });

  test("several on one card are stepped through one by one, and Approve all keeps what was edited", async () => {
    const state = seeded("First message", "Second message", "Third message");
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const card = () => document.querySelector(".rq__steps")?.closest(".rq") as HTMLElement;
    expect(card()).toBeTruthy();
    const at = () => card().querySelector(".rq__steps-at")?.textContent;
    const shown = () => [...card().querySelectorAll(".rq__steps-one .rq-mail__body")].map((p) => p.textContent);
    expect(at()).toBe("1 de 3");
    expect(shown()).toEqual(["First message"]);
    await click(within(card()).getByRole("button", { name: "Próximo" }));
    expect(at()).toBe("2 de 3");
    expect(shown()).toEqual(["Second message"]);
    await click(within(card()).getByRole("button", { name: "Editar" }));
    await type(within(card()).getByRole("textbox", { name: "Mensagem" }), "Second, reworded");
    // Stepping away keeps what was typed.
    await click(within(card()).getByRole("button", { name: "Anterior" }));
    await click(within(card()).getByRole("button", { name: "Próximo" }));
    expect((within(card()).getByRole("textbox", { name: "Mensagem" }) as HTMLTextAreaElement).value).toBe(
      "Second, reworded",
    );
    const foot = card().querySelector(".rq__foot") as HTMLElement;
    await click(within(foot).getAllByRole("button")[0] as HTMLElement);
    expect(edits(state)).toEqual([["ap-x2", { body: "Second, reworded" }]]);
    expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args.slice(0, 3)).toEqual([
      ORG_ID,
      ["ap-x1", "ap-x3"],
      "approve",
    ]);
  });

  test("one request: edited inline on its card, said on its card, and its yes there sends the edit", async () => {
    const state = seeded("We ship on Friday.");
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const card = () => document.querySelector('.rq[data-ask-id="ap-x1"]') as HTMLElement;
    // Where it goes stays on the card that offers to edit it: its words alone don't say.
    expect(card().querySelector(".rq__where")?.textContent).toContain("#sales");
    await click(within(card()).getByRole("button", { name: "Editar" }));
    await type(within(card()).getByRole("textbox", { name: "Mensagem" }), "We ship on Monday.");
    expect(card().querySelector(".rq__where")?.textContent).toContain("#sales");
    expect(card().querySelector('[data-approve="ap-x1"]')?.textContent).toContain("Aprovar e enviar");
    await click(card().querySelector('[data-approve="ap-x1"]') as HTMLElement);
    expect(edits(state)).toEqual([["ap-x1", { body: "We ship on Monday." }]]);
  });

  test("stepped messages keep where each goes, and a WhatsApp file is said", async () => {
    const state = seeded("First message", "Second message");
    const second = state.approvals.find((a) => a.id === "ap-x2") as Approval;
    Object.assign(second, {
      tool: "whatsapp_send",
      connector: null,
      title: "Send a file on WhatsApp",
      detail: "File 0192f0c4-0000-7000-8000-000000000001\nSecond message",
      params: {
        conversation: "0192f0c4-0000-7000-8000-000000000002",
        file: "0192f0c4-0000-7000-8000-000000000001",
        text: "Second message",
      },
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const shown = () => document.querySelector(".rq__steps-one") as HTMLElement;
    expect(shown().textContent).toContain("#sales");
    expect(shown().textContent).not.toContain("arquivo anexado");
    await click(within(document.querySelector(".rq__steps") as HTMLElement).getByRole("button", { name: "Próximo" }));
    expect(shown().textContent).toContain("Com um arquivo anexado");
  });

  test("news of the request arriving mid-edit leaves what is typed and the way to edit", async () => {
    const state = seeded("We ship on Friday.");
    const realtime = fakeSockets();
    await renderApp(`/org/${ORG_ID}/approvals`, { api: createFakeApi(state), createSocket: realtime.factory });
    await settle(4);
    await act(async () => realtime.last().open());
    await click(document.querySelector('.ap-li[data-id="ap-x1"]') as HTMLElement);
    await click(within(review()).getByRole("button", { name: "Editar" }));
    const field = () => within(review()).getByRole("textbox", { name: "Mensagem" }) as HTMLTextAreaElement;
    await type(field(), "Half a sentence");
    const heard = state.approvals.find((a) => a.id === "ap-x1") as Approval;
    // A channel's news says nothing of what this reader may edit.
    await act(async () =>
      realtime.last().push({
        type: "event",
        channelId: heard.channelId,
        event: {
          type: "approval.created",
          channelId: heard.channelId,
          approval: { ...heard, canDecide: false, editableDraft: null },
        },
      }),
    );
    await settle(4);
    expect(field().value).toBe("Half a sentence");
    await click(within(review()).getByRole("button", { name: "Cancelar edição" }));
    expect(within(review()).getByRole("button", { name: "Editar" })).toBeTruthy();
  });

  test('"Approve always" waits while a message it would approve too can\'t be sent', async () => {
    const state = seeded("First message", "Second message");
    for (const a of state.approvals) {
      if (a.id.startsWith("ap-x")) a.approveAlways = { tool: a.tool, actions: [] };
    }
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const steps = () => document.querySelector(".rq__steps") as HTMLElement;
    // A card that is one run keeps it in the footer.
    const foot = () => steps().closest(".rq")?.querySelector(".rq__foot") as HTMLElement;
    const always = () => within(foot()).getByRole("button", { name: /sempre/i }) as HTMLButtonElement;
    expect(always().disabled).toBe(false);
    await click(within(steps()).getByRole("button", { name: "Próximo" }));
    await click(within(steps()).getByRole("button", { name: "Editar" }));
    await type(within(steps()).getByRole("textbox", { name: "Mensagem" }), " ");
    await click(within(steps()).getByRole("button", { name: "Anterior" }));
    expect(always().disabled).toBe(true);
  });

  test("a high-risk send keeps its slide guard, in the edited message's words, and sends the edit", async () => {
    const state = seeded("We ship on Friday.");
    const send = state.approvals.find((a) => a.id === "ap-x1") as Approval;
    Object.assign(send, { tool: "slack_send_message" });
    await renderApp(`/org/${ORG_ID}/approvals`, { api: createFakeApi(state) });
    await settle(4);
    await click(document.querySelector('.ap-li[data-id="ap-x1"]') as HTMLElement);
    await click(within(review()).getByRole("button", { name: "Editar" }));
    const field = within(review()).getByRole("textbox", { name: "Mensagem" });
    await type(field, "We ship on Monday.");
    const yes = () => review().querySelector('[data-approve="ap-x1"]') as HTMLElement;
    expect(yes().getAttribute("role")).toBe("slider");
    expect(yes().textContent).toContain("Deslize para enviar");
    // A plain click is no yes.
    await click(yes());
    expect(edits(state)).toEqual([]);
    await act(async () => fireEvent.keyDown(yes(), { key: " " }));
    await settle(4);
    expect(edits(state)).toEqual([["ap-x1", { body: "We ship on Monday." }]]);
  });
});
