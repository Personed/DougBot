import { afterEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { DM_SIDE_WIDE_QUERY } from "@/hooks/useMembersColumn";
import { ADA_ID, createFakeApi, fakeMailOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

let media: { mockRestore: () => void } | null = null;
afterEach(() => {
  cleanup();
  media?.mockRestore();
  media = null;
});

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

function inboxApi(domain: string | null) {
  const state = seedState({ connections: [] });
  const api = createFakeApi(state);
  const mail = fakeMailOf.get(api);
  if (!mail) throw new Error("no mail fake");
  mail.inboxDomain = domain;
  return { state, api, mail };
}

const PAGE = `/org/${ORG_ID}/agents/${ADA_ID}?tab=overview`;
/** The fact sheet's "E-mail" row, under the computer's. */
const row = () => screen().queryByRole("button", { name: "Caixa de email" });
/** The mailbox's dialog, opened from that row. */
const card = () =>
  screen()
    .getAllByRole("dialog")
    .find((d) => d.textContent?.includes("Um endereço só do agente")) as HTMLElement;
async function openBox() {
  const r = row();
  if (!r) throw new Error("no E-mail row");
  await click(r);
  await settle(4);
}

test("a server without agent mailboxes shows no E-mail row", async () => {
  const { api } = inboxApi(null);
  await renderApp(PAGE, { api });
  await settle(10);
  expect(row()).toBeNull();
});

test("the agent gets its address, with the routine in the person's words; a taken one says so", async () => {
  const { api, state, mail } = inboxApi("agents.example.com");
  mail.inboxes.set("someone-else", {
    available: true,
    domain: "agents.example.com",
    sends: true,
    suggested: null,
    workspacePart: null,
    mailbox: { accountId: "m0", address: "vendas.acme@agents.example.com", unread: 0, routine: null },
  });
  await renderApp(PAGE, { api });
  await settle(10);
  // With no address yet, the row says so under the computer's.
  expect(row()?.textContent).toContain("Sem endereço ainda");
  await openBox();
  const field = within(card()).getByLabelText("Endereço");
  // The field holds the agent's part, the agent's handle to start; the workspace's part follows it, fixed: many
  // workspaces have a Vendas, and none takes another's.
  expect((field as HTMLInputElement).value).toBe("agent");
  await type(field, "vendas");
  expect(card().textContent).toContain("vendas.acme@agents.example.com");
  await click(within(card()).getByRole("button", { name: "Criar endereço" }));
  await settle(4);
  expect(card().textContent).toContain("Esse endereço já é de outro agente.");

  await type(within(card()).getByLabelText("Endereço"), "ada");
  await click(within(card()).getByRole("button", { name: "Criar endereço" }));
  await settle(6);
  const call = state.calls.filter((c) => c.method === "mail.createInbox").at(-1);
  expect(call?.args[2]).toMatchObject({ local: "ada", routine: { name: "Novo email" } });
  expect(card().textContent).toContain("ada.acme@agents.example.com");
  expect(card().textContent).toContain("Avisa o agente a cada email");
  expect(card().textContent).toContain("Nenhum email ainda.");
});

test("what arrived lists newest first and opens in a dialog; removing asks first", async () => {
  const { api, state, mail } = inboxApi("agents.example.com");
  mail.inboxes.set(ADA_ID, {
    available: true,
    domain: "agents.example.com",
    sends: false,
    suggested: null,
    workspacePart: null,
    mailbox: { accountId: "m1", address: "ada@agents.example.com", unread: 1, routine: null },
  });
  mail.inboxMessages.set(ADA_ID, [
    {
      id: "e1",
      folder: "inbox",
      from: { name: "Ana", address: "ana@acme.com" },
      to: [{ address: "ada@agents.example.com" }],
      subject: "Orçamento",
      date: new Date().toISOString(),
      snippet: "Pode mandar?",
      unread: true,
      attachments: [{ index: 0, filename: "pedido.pdf", contentType: "application/pdf", size: 10 }],
      text: "Pode mandar o orçamento?",
      cc: [],
      replyTo: [],
    },
  ]);
  await renderApp(PAGE, { api });
  await settle(10);
  expect(row()?.textContent).toContain("ada@agents.example.com");
  expect(row()?.textContent).toContain("1 não lido");
  await openBox();
  expect(card().textContent).toContain("Os emails ainda não saem daqui");
  expect(card().textContent).toContain("Sem rotina: o agente não é avisado");
  await click(within(card()).getByRole("button", { name: /Orçamento/ }));
  await settle(4);
  const dialog = screen().getAllByRole("dialog").at(-1) as HTMLElement;
  expect(dialog.textContent).toContain("Pode mandar o orçamento?");
  expect(
    within(dialog)
      .getByRole("link", { name: /pedido\.pdf/ })
      .getAttribute("href"),
  ).toContain("/mailbox/messages/e1/attachments/0");
  await click(within(dialog).getByRole("button", { name: "Fechar" }));
  await settle(2);

  await click(within(card()).getByRole("button", { name: "Avisar a cada email" }));
  await settle(4);
  expect(state.calls.some((c) => c.method === "mail.restoreInboxRoutine")).toBe(true);
  expect(card().textContent).toContain("Avisa o agente a cada email");

  await click(within(card()).getByRole("button", { name: "Remover endereço" }));
  await settle(2);
  const confirm = screen().getAllByRole("dialog").at(-1) as HTMLElement;
  // The question, then the address under it, whole (in the title it broke mid-word at a phone's width).
  expect(confirm.textContent).toContain("Remover este endereço?");
  expect(confirm.querySelector(".agent-inbox__addr")?.textContent).toBe("ada@agents.example.com");
  await click(within(confirm).getByRole("button", { name: "Remover endereço" }));
  await settle(6);
  expect(state.calls.some((c) => c.method === "mail.removeInbox")).toBe(true);
  expect(within(card()).getByRole("button", { name: "Criar endereço" })).toBeTruthy();
});

/** The conversation's right pane, wide enough to stand beside the chat. */
async function openDmPane(domain: string | null) {
  media = spyOn(window, "matchMedia").mockImplementation(
    (q: string) =>
      ({
        matches: q === DM_SIDE_WIDE_QUERY,
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  const { api, mail } = inboxApi(domain);
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(12);
  const pane = screen().queryByRole("complementary", { name: "Detalhes" }) as HTMLElement;
  return { pane, mail };
}

test("the conversation's pane has an E-mail tab beside Agora, Tela and Arquivos, with the mailbox inline", async () => {
  const { pane } = await openDmPane("agents.example.com");
  const tab = within(pane).getByRole("radio", { name: /E-mail/ });
  await click(tab);
  await settle(6);
  // With no address yet, the tab is where it is made, no dialog in between.
  expect(pane.textContent).toContain("Um endereço só do agente");
  const field = within(pane).getByLabelText("Endereço");
  await type(field, "ada");
  await click(within(pane).getByRole("button", { name: "Criar endereço" }));
  await settle(8);
  expect(pane.textContent).toContain("ada.acme@agents.example.com");
});

test("a server without agent mailboxes has no E-mail tab in the pane", async () => {
  const { pane } = await openDmPane(null);
  expect(
    within(pane)
      .getAllByRole("radio")
      .map((r) => r.textContent),
  ).toEqual(["Agora", "Tela", "Arquivos", "Ajustes"]);
});
