import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Message } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const rowOf = (id: string) => document.querySelector(`article[data-message-id="${id}"]`) as HTMLElement;

/** The message's own menu (its right click). */
async function menuOf(id: string) {
  await act(async () => fireEvent.contextMenu(rowOf(id), { clientX: 40, clientY: 60 }));
  await settle(2);
  return screen().getByRole("menu", { name: "Ações" });
}

async function closeMenu() {
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  await settle(2);
}

const agMsg = (id: string, over: Partial<Message>): Message =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Tudo pronto.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: NOW.toISOString(),
    ...over,
  }) as Message;

/** `showActivity` off is calm chat, everyone's default; on, the steps show under each reply. */
function channelState(showActivity = true) {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org) org.showActivity = showActivity;
  state.messages = [
    {
      id: "m-human",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: "u-joao" },
      body: "Sincroniza o resumo semanal.",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: NOW.toISOString(),
    } as Message,
    agMsg("m-trivial", {
      body: "Combinado!",
      agentRunId: "r-trivial",
      meta: { work: { steps: 0, calls: [], durationMs: 500 } },
    }),
    agMsg("m-line", {
      body: "Resumo enviado no canal.",
      agentRunId: "r-line",
      meta: {
        work: { steps: 2, calls: [{ name: "LINEAR_LIST_ISSUES" }, { name: "SLACK_SEND_MESSAGE" }], durationMs: 4000 },
      },
    }),
    agMsg("m-card", {
      body: "Relatório gerado e entregue.",
      agentRunId: "r-card",
      meta: {
        work: { steps: 3, calls: [{ name: "run_code", n: 2 }, { name: "create_artifact" }], durationMs: 120_000 },
        proof: [{ kind: "file", label: "resumo.pdf", ref: "art-1" }],
      },
    }),
  ];
  return state;
}

describe("Save as Skill from a finished agent run", () => {
  test("with the steps shown: Salvar como Skill under multi-step replies, never on human or 0-step replies", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(channelState()) });
    await settle(8);

    expect(within(rowOf("m-human")).queryByRole("button", { name: "Salvar como Skill" })).toBeNull();
    expect(within(rowOf("m-trivial")).queryByRole("button", { name: "Salvar como Skill" })).toBeNull();
    expect(within(rowOf("m-line")).getByRole("button", { name: "Salvar como Skill" })).toBeTruthy();
    expect(within(rowOf("m-card")).getByRole("button", { name: "Salvar como Skill" })).toBeTruthy();
  });

  test("calm chat: nothing under the reply, Salvar como Skill in the message's menu of replies with real work", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(channelState(false)) });
    await settle(8);

    expect(screen().queryByRole("button", { name: "Salvar como Skill" })).toBeNull();
    for (const [id, offered] of [
      ["m-human", false],
      ["m-trivial", false],
      ["m-line", true],
      ["m-card", true],
    ] as const) {
      const menu = await menuOf(id);
      expect([id, within(menu).queryByRole("menuitem", { name: "Salvar como Skill" }) !== null]).toEqual([id, offered]);
      await closeMenu();
    }

    const menu = await menuOf("m-card");
    await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: "Salvar como Skill" })));
    await settle(8);
    expect(screen().getByRole("dialog", { name: "Salvar como Skill" })).toBeTruthy();
  });

  test("opens compact preview, saves with custom name/variable/step toggle, shows Open & Undo toast", async () => {
    const state = channelState();
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);

    const cardRow = document.querySelector('article[data-message-id="m-card"]') as HTMLElement;
    await act(async () => fireEvent.click(within(cardRow).getByRole("button", { name: "Salvar como Skill" })));
    await settle(8);

    const dialog = screen().getByRole("dialog", { name: "Salvar como Skill" });
    expect(dialog.textContent).toContain("Linear: list issues");
    expect(dialog.textContent).toContain("Slack: send channel message");

    const nameInput = within(dialog).getByLabelText("Nome da skill") as HTMLInputElement;
    expect(nameInput.value).toBe("sync-weekly-report");
    await act(async () => fireEvent.change(nameInput, { target: { value: "relatorio-q4" } }));

    // Add an optional custom variable in 1 click
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Adicionar variável" })));
    const nameFields = within(dialog).getAllByLabelText("Nome (ex.: cliente)");
    const extraName = nameFields[nameFields.length - 1] as HTMLInputElement;
    await act(async () => fireEvent.change(extraName, { target: { value: "squad" } }));

    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Salvar Skill" })));
    await settle(8);

    const savedCall = state.calls.find((c) => c.method === "skills.saveFromRun");
    expect(savedCall?.args.slice(1)).toMatchObject([
      "r-card",
      {
        name: "relatorio-q4",
        extraInputs: [{ name: "squad" }],
      },
    ]);
    expect(screen().queryByRole("dialog", { name: "Salvar como Skill" })).toBeNull();
    expect(document.body.textContent).toContain("Skill relatorio-q4 salva.");

    // Toast "Desfazer" removes the newly created skill; check "Abrir" first or "Desfazer"
    const undoBtn = screen().getByRole("button", { name: "Desfazer" });
    expect(screen().getByRole("button", { name: "Abrir" })).toBeTruthy();
    await act(async () => fireEvent.click(undoBtn));
    await settle(6);
    expect(state.calls.some((c) => c.method === "skills.remove")).toBe(true);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
  });

  test("toast Abrir navigates to Configurações → Skills with the saved skill", async () => {
    const state = channelState();
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);

    const lineRow = document.querySelector('article[data-message-id="m-line"]') as HTMLElement;
    await act(async () => fireEvent.click(within(lineRow).getByRole("button", { name: "Salvar como Skill" })));
    await settle(8);

    const dialog = screen().getByRole("dialog", { name: "Salvar como Skill" });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Salvar Skill" })));
    await settle(8);

    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Abrir" })));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/skills`);
  });

  test("shows empty state when a run has no reusable steps and inline alert on name collision", async () => {
    const state = channelState();
    state.runSkillDrafts = {
      "r-line": {
        error: { status: 400, code: "skill.run_no_steps", message: "No reusable steps" },
      },
      "r-card": {
        runId: "r-card",
        agentId: ADA_ID,
        suggestedName: "atendimento",
        suggestedDescription: "Conflito com skill existente.",
        worthy: true,
        steps: [
          { id: "s1", kind: "app", summary: "Linear: list issues", read: true, deterministic: true, dependsOn: [] },
          { id: "s2", kind: "app", summary: "Slack: send message", read: false, deterministic: true, dependsOn: [] },
        ],
        inputs: [],
        existingSkill: null,
      },
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);

    const lineRow = document.querySelector('article[data-message-id="m-line"]') as HTMLElement;
    await act(async () => fireEvent.click(within(lineRow).getByRole("button", { name: "Salvar como Skill" })));
    await settle(8);

    const dialogEmpty = screen().getByRole("dialog", { name: "Salvar como Skill" });
    expect(dialogEmpty.textContent).toContain("Esta resposta não tem passos reutilizáveis para salvar.");
    await act(async () => fireEvent.click(within(dialogEmpty).getByRole("button", { name: "Cancelar" })));
    await settle(4);

    // Clicking Salvar como Skill on m-card opens with "atendimento" which collides with seeded "Atendimento".
    const cardRow = document.querySelector('article[data-message-id="m-card"]') as HTMLElement;
    await act(async () => fireEvent.click(within(cardRow).getByRole("button", { name: "Salvar como Skill" })));
    await settle(8);

    const dialog = screen().getByRole("dialog", { name: "Salvar como Skill" });
    // Toggle off first independent step (s1) before submitting to verify `skip` is sent too.
    const stepCheckbox = within(dialog).getAllByRole("checkbox")[0] as HTMLElement;
    await act(async () => fireEvent.click(stepCheckbox));

    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Salvar Skill" })));
    await settle(8);
    expect(dialog.textContent).toContain("Já existe uma skill chamada atendimento.");
    const call = state.calls.find((c) => c.method === "skills.saveFromRun");
    expect(call?.args.slice(1)).toMatchObject(["r-card", { name: "atendimento", skip: ["s1"] }]);
  });
});
