import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type {
  ApiClient,
  BlockPipelineAgentOption,
  BlockPipelineExecuteInput,
  BlockPipelineLinkedCard,
  BlockPipelineListOption,
  BlockPipelinePlan,
} from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { configureMockPipeline, type MockPipelineSetup, resetMockPipeline } from "./fakes/artifacts";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  resetMockPipeline();
});

const ROSA: BlockPipelineAgentOption = {
  id: "agent-rosa",
  name: "Rosa",
  handle: "rosa",
  role: "Designer",
  line: "Faz as artes",
  houseTemplate: null,
  look: null,
};
const SONY: BlockPipelineAgentOption = { ...ROSA, id: "agent-sony", name: "Sony", handle: "sony", role: "Editor" };

const week = (id: string, name: string, current = false, cardCount = 2): BlockPipelineListOption => ({
  id,
  client: "cafe-aurora",
  name,
  label: name,
  week: null,
  cardCount,
  isCurrentWeek: current,
});

const GESTAO: Partial<MockPipelineSetup> = {
  portalEnabled: true,
  canAssignWork: true,
  agents: [ROSA, SONY],
  suggestedAgentId: ROSA.id,
  clients: [{ client: "cafe-aurora", name: "Café Aurora", handle: "@cafeaurora", color: null }],
  listsByClient: {
    "cafe-aurora": [week("l-08", "Semana 08 a 14 dez", true), week("l-15", "Semana 15 a 21 dez", false, 0)],
  },
};

const CAROUSEL = {
  parts: [
    {
      type: "slides",
      label: "Lâminas",
      account: "@cafeaurora",
      items: [
        { tag: "Capa", title: "Café gelado não é café velho com gelo", text: "Cold brew 16h.", art: "copo macro" },
        { tag: "Mito", title: "Gelo quente oxida", text: "Libera amargor.", art: "split" },
      ],
    },
    { type: "copy", label: "Legenda", text: "Extração lenta a frio, sem ácido e sem açúcar." },
    { type: "actions", buttons: [{ label: "Aprovar copy", say: "Copy aprovada, pode seguir.", primary: true }] },
  ],
};

/** What the block's server did before the conversation opened (the fake's own calls, outside the screen). */
type Before = (api: ApiClient, artifactId: string) => Promise<void>;

async function renderBlock(
  title: string,
  spec: Record<string, unknown>,
  { before, tweak }: { before?: Before; tweak?: (api: ApiClient) => void } = {},
) {
  const state = seedState();
  const api = createFakeApi(state);
  tweak?.(api);
  const replies: string[] = [];
  api.artifacts.reply = async (_orgId, _id, text) => {
    replies.push(text);
    return { id: `msg-${replies.length}` };
  };
  const created = await api.artifacts.create(ORG_ID, { title, channelId: ENG_ID, content: { kind: "block", spec } });
  state.messages.push({
    id: `m-${created.id}`,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: "Pronto:",
    mentionedAgentIds: [],
    agentRunId: `r-${created.id}`,
    meta: { artifacts: [{ id: created.id, version: 1 }] },
    createdAt: new Date().toISOString(),
  });
  await before?.(api, created.id);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  const block = document.querySelector<HTMLElement>(".live-block");
  if (!block) throw new Error("SpecBlock card did not render");
  const calls = (method: string) => state.calls.filter((c) => c.method === method).map((c) => c.args);
  const executed = () => calls("artifacts.blockPipelineExecute").map((a) => a[2] as BlockPipelineExecuteInput);
  return { block, replies, calls, executed };
}

/** Every plan the fake server answers suggests handing the post to Rosa with a card, even on a block already tied. */
function alwaysHandToRosa(api: ApiClient) {
  const hand = (plan: BlockPipelinePlan): BlockPipelinePlan => ({
    ...plan,
    recommendation: { ...plan.recommendation, action: "handoff_and_card", agentId: ROSA.id, agentName: ROSA.name },
  });
  const { blockPipelinePlan, blockPipelineApprove, blockPipelineExecute } = api.artifacts;
  api.artifacts.blockPipelinePlan = async (...args) => hand(await blockPipelinePlan(...args));
  api.artifacts.blockPipelineApprove = async (...args) => {
    const res = await blockPipelineApprove(...args);
    return { ...res, plan: hand(res.plan) };
  };
  api.artifacts.blockPipelineExecute = async (...args) => {
    const res = await blockPipelineExecute(...args);
    return { ...res, plan: hand(res.plan) };
  };
}

/** Another post's card, which the server only guesses is this block's (by its title). */
const GUESSED_CARD: BlockPipelineLinkedCard = {
  id: "card-guess",
  client: "cafe-aurora",
  title: "Carrossel Cold Brew",
  type: "carousel",
  state: "todo",
  listId: "l-08",
  listName: "Semana 08 a 14 dez",
  produceOn: null,
  date: null,
  taskId: null,
  taskNumber: null,
  memberIds: [],
  filesCount: 0,
  itemId: null,
};

const panelOf = (block: HTMLElement) => {
  const panel = block.querySelector<HTMLElement>(".sb-pipe__panel");
  if (!panel) throw new Error("the next step did not open");
  return panel;
};

/** A Select (Radix): open it with the keyboard, pick the option. */
async function pick(combobox: HTMLElement, option: RegExp | string) {
  combobox.focus();
  await act(async () => fireEvent.keyDown(combobox, { key: "Enter" }));
  await act(async () => fireEvent.click(screen().getByRole("option", { name: option })));
  await settle(4);
}

describe("a content block's next step (Jev pipeline)", () => {
  test("approving the copy asks Jev, picks Rosa and this week, follows the chosen week, then ties the card", async () => {
    configureMockPipeline(GESTAO);
    const { block, replies, calls, executed } = await renderBlock("Carrossel Cold Brew", CAROUSEL);
    const scope = within(block);

    const stepper = block.querySelector<HTMLElement>(".sb-pipe__stepper");
    expect(stepper?.textContent).toContain("Copy");
    expect(stepper?.querySelector('[aria-current="step"]')?.textContent).toContain("Copy");

    fireEvent.click(scope.getByRole("button", { name: "Aprovar copy" }));
    await settle(10);
    // The agent still hears the approval, and the next step opens beside it.
    expect(replies).toEqual(["Copy aprovada, pode seguir."]);
    expect(calls("artifacts.blockPipelineApprove")).toHaveLength(1);
    const approval = calls("artifacts.blockPipelineApprove")[0]?.[2] as { label: string; say: string };
    expect(approval.label).toBe("Aprovar copy");
    expect(approval.say).toBe("Copy aprovada, pode seguir.");

    const panel = panelOf(block);
    const inPanel = within(panel);
    expect(inPanel.getByText("Sugerido pelo Jev")).toBeTruthy();
    expect(inPanel.getByRole("combobox", { name: "Quem produz" }).textContent).toContain("Rosa · Designer");
    expect(inPanel.getByRole("combobox", { name: "Semana" }).textContent).toContain("Semana 08 a 14 dez");
    const preview = panel.querySelector<HTMLElement>(".sb-pipe__preview");
    expect(preview?.textContent).toContain("Carrossel");
    expect(preview?.textContent).toContain("Café Aurora");
    expect(preview?.textContent).toContain("Semana 08 a 14 dez");
    expect(preview?.textContent).toContain("2 lâminas");
    expect(preview?.textContent).toContain("A entrega final sobe direto neste card na Gestão.");

    await pick(inPanel.getByRole("combobox", { name: "Semana" }), /Semana 15 a 21 dez/);
    expect(panel.querySelector(".sb-pipe__preview")?.textContent).toContain("Semana 15 a 21 dez");
    expect(panel.querySelector(".sb-pipe__preview")?.textContent).not.toContain("Semana 08 a 14 dez");

    fireEvent.click(inPanel.getByRole("button", { name: "Encaminhar para Rosa e criar card" }));
    await settle(10);
    expect(executed()).toHaveLength(1);
    expect(executed()[0]).toMatchObject({
      action: "handoff_and_card",
      client: "cafe-aurora",
      listId: "l-15",
      agentId: ROSA.id,
      title: "Carrossel Cold Brew",
    });

    expect(block.querySelector(".sb-pipe__panel")).toBeNull();
    const linked = block.querySelector<HTMLElement>(".sb-pipe__linked");
    expect(linked?.textContent).toContain("Card na Gestão");
    expect(linked?.textContent).toContain("Semana 15 a 21 dez");
    expect(linked?.textContent).toContain("Com Rosa");
    expect(within(linked as HTMLElement).getByRole("button", { name: "Abrir card na Gestão" })).toBeTruthy();
    expect(within(linked as HTMLElement).getByRole("button", { name: "Tarefa #42" })).toBeTruthy();
    // Production is the step now, and Rosa's.
    expect(block.querySelector('.sb-pipe__stepper [aria-current="step"]')?.textContent).toContain("Rosa");
  });

  test("approving the finished art uploads the chosen files to the card already in Gestão", async () => {
    configureMockPipeline({
      ...GESTAO,
      linkedCard: {
        id: "card-1",
        client: "cafe-aurora",
        title: "Carrossel Cold Brew",
        type: "carousel",
        state: "doing",
        listId: "l-08",
        listName: "Semana 08 a 14 dez",
        produceOn: null,
        date: null,
        taskId: "task-1",
        taskNumber: 7,
        memberIds: [],
        filesCount: 0,
        itemId: null,
      },
      attachableFiles: [
        { id: "f-capa", title: "capa.png", contentType: "image/png", kind: "file", preselected: true },
        { id: "f-mito", title: "lamina-2.png", contentType: "image/png", kind: "file", preselected: true },
        { id: "f-old", title: "rascunho.mp4", contentType: "video/mp4", kind: "file", preselected: false },
      ],
    });
    const { block, replies, executed } = await renderBlock("Carrossel Cold Brew", {
      parts: [
        { type: "tags", items: ["Carrossel"] },
        {
          type: "art_review",
          name: "arte",
          label: "Prancheta Rosa",
          variants: [{ id: "v1", label: "Editorial", title: "Cold Brew" }],
          approveSay: "Arte aprovada.",
        },
      ],
    });

    fireEvent.click(within(block).getByRole("button", { name: "Aprovar arte" }));
    await settle(10);
    expect(replies).toEqual(["Arte aprovada."]);
    const panel = panelOf(block);
    const inPanel = within(panel);
    expect(inPanel.getByRole("combobox", { name: "Card" }).textContent).toContain("Carrossel Cold Brew");
    expect(inPanel.getByRole("checkbox", { name: "capa.png" }).getAttribute("aria-checked")).toBe("true");
    expect(inPanel.getByRole("checkbox", { name: "lamina-2.png" }).getAttribute("aria-checked")).toBe("true");
    expect(inPanel.getByRole("checkbox", { name: "rascunho.mp4" }).getAttribute("aria-checked")).toBe("false");

    fireEvent.click(inPanel.getByRole("checkbox", { name: "Enviar para o cliente aprovar" }));
    await settle(4);
    fireEvent.click(inPanel.getByRole("button", { name: "Subir no card da Gestão" }));
    await settle(10);
    expect(executed()[0]).toMatchObject({
      action: "attach_to_card",
      cardId: "card-1",
      artifactIds: ["f-capa", "f-mito"],
      sendToClient: true,
    });
    const linked = block.querySelector<HTMLElement>(".sb-pipe__linked");
    expect(linked?.textContent).toContain("Enviado ao cliente");
    expect(within(linked as HTMLElement).getByRole("button", { name: "Tarefa #7" })).toBeTruthy();
  });

  test("a new week is made inline and goes with the card", async () => {
    configureMockPipeline(GESTAO);
    const { block, executed } = await renderBlock("Carrossel Cold Brew", CAROUSEL);
    fireEvent.click(within(block).getByRole("button", { name: "Aprovar copy" }));
    await settle(10);
    const inPanel = within(panelOf(block));

    fireEvent.click(inPanel.getByRole("button", { name: "Nova semana" }));
    await settle(4);
    const name = inPanel.getByRole("textbox", { name: "Nome da semana" });
    // An empty name can't go.
    expect(
      (inPanel.getByRole("button", { name: "Encaminhar para Rosa e criar card" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.change(name, { target: { value: "Semana 22 a 28 dez" } });
    await settle(4);
    expect(panelOf(block).querySelector(".sb-pipe__preview")?.textContent).toContain("Semana 22 a 28 dez");

    fireEvent.click(inPanel.getByRole("button", { name: "Encaminhar para Rosa e criar card" }));
    await settle(10);
    expect(executed()[0]).toMatchObject({
      action: "handoff_and_card",
      client: "cafe-aurora",
      listId: null,
      newListName: "Semana 22 a 28 dez",
    });
    expect(block.querySelector(".sb-pipe__linked")?.textContent).toContain("Semana 22 a 28 dez");
  });

  test("only a card, the date and the note: no producer, and the note behind its toggle", async () => {
    configureMockPipeline(GESTAO);
    const { block, executed } = await renderBlock("Carrossel Cold Brew", CAROUSEL);
    fireEvent.click(within(block).getByRole("button", { name: "Aprovar copy" }));
    await settle(10);
    const inPanel = within(panelOf(block));
    expect(inPanel.queryByRole("textbox", { name: "Recado para quem produz" })).toBeNull();

    fireEvent.click(inPanel.getByRole("button", { name: "Só criar card" }));
    await settle(4);
    expect(inPanel.getByRole("combobox", { name: "Quem produz" }).textContent).toContain(
      "Sem agente (só card na Gestão)",
    );
    fireEvent.click(inPanel.getByRole("button", { name: "Data e nota" }));
    await settle(4);
    fireEvent.change(inPanel.getByRole("textbox", { name: "Recado para quem produz" }), {
      target: { value: "Usar a paleta creme" },
    });
    await settle(4);
    fireEvent.click(inPanel.getByRole("button", { name: "Criar card na Gestão" }));
    await settle(10);
    expect(executed()[0]).toMatchObject({ action: "create_card_only", note: "Usar a paleta creme" });
    expect(executed()[0]?.agentId).toBeUndefined();
    expect(within(block).queryByRole("button", { name: /^Tarefa #/ })).toBeNull();
  });

  test("a block with no content to produce (a calculator) shows no steps and no next step", async () => {
    configureMockPipeline(GESTAO);
    const { block, calls } = await renderBlock("Simulador de desconto", {
      parts: [
        { type: "slider", name: "desc", label: "Desconto", min: 0, max: 20, value: 5, format: "pct" },
        { type: "stat", label: "Final", value: "100 - desc", format: "brl" },
        { type: "actions", buttons: [{ label: "Aprovar desconto", say: "Pode aprovar o desconto." }] },
      ],
    });
    expect(block.querySelector(".sb-pipe")).toBeNull();
    fireEvent.click(within(block).getByRole("button", { name: "Aprovar desconto" }));
    await settle(10);
    expect(block.querySelector(".sb-pipe")).toBeNull();
    expect(calls("artifacts.blockPipelineApprove")).toHaveLength(0);
    expect(calls("artifacts.blockPipelinePlan")).toHaveLength(0);
  });

  test("a block whose agent forgot an approval button still has the step's own approval", async () => {
    configureMockPipeline(GESTAO);
    const { block, replies, calls } = await renderBlock("Carrossel Cold Brew", {
      parts: CAROUSEL.parts.slice(0, 2),
    });
    fireEvent.click(within(block).getByRole("button", { name: "Aprovar etapa" }));
    await settle(10);
    expect(replies).toEqual([]);
    expect(calls("artifacts.blockPipelineApprove")).toHaveLength(1);
    expect(within(panelOf(block)).getByRole("button", { name: "Encaminhar para Rosa e criar card" })).toBeTruthy();
    // Closed, it stays one press away.
    fireEvent.click(within(panelOf(block)).getByRole("button", { name: "Fechar" }));
    await settle(4);
    expect(block.querySelector(".sb-pipe__panel")).toBeNull();
    fireEvent.click(within(block).getByRole("button", { name: "Próximo passo" }));
    await settle(10);
    expect(within(panelOf(block)).getByRole("button", { name: "Encaminhar para Rosa e criar card" })).toBeTruthy();
    expect(calls("artifacts.blockPipelineApprove")).toHaveLength(1);
  });

  test("approving again a block already tied to a card goes on that card, never a second one", async () => {
    configureMockPipeline(GESTAO);
    const { block, executed } = await renderBlock("Carrossel Cold Brew", CAROUSEL, { tweak: alwaysHandToRosa });
    fireEvent.click(within(block).getByRole("button", { name: "Aprovar copy" }));
    await settle(10);
    fireEvent.click(within(panelOf(block)).getByRole("button", { name: "Encaminhar para Rosa e criar card" }));
    await settle(10);
    expect(executed()).toHaveLength(1);
    expect(executed()[0]?.cardId).toBeUndefined();
    expect(block.querySelector(".sb-pipe__linked")?.textContent).toContain("Card na Gestão");

    // Its button already said, the step's own way back in.
    fireEvent.click(within(block).getByRole("button", { name: "Próximo passo" }));
    await settle(10);
    fireEvent.click(within(panelOf(block)).getByRole("button", { name: "Encaminhar para Rosa e criar card" }));
    await settle(10);
    expect(executed()).toHaveLength(2);
    expect(executed()[1]).toMatchObject({ action: "handoff_and_card", agentId: ROSA.id });
    expect(executed()[1]?.cardId).toMatch(/card/);
    // A new request, not the first one again.
    expect(executed()[1]?.clientRequestId).not.toBe(executed()[0]?.clientRequestId);
  });

  test("a card the server only guesses is offered in the next step, never shown as already tied", async () => {
    configureMockPipeline({ ...GESTAO, linkedCard: GUESSED_CARD });
    const { block, executed } = await renderBlock("Carrossel Cold Brew", CAROUSEL);
    expect(block.querySelector(".sb-pipe__linked")).toBeNull();
    fireEvent.click(within(block).getByRole("button", { name: "Aprovar copy" }));
    await settle(10);
    // Open, the guess is still no card of this block's.
    expect(block.querySelector(".sb-pipe__linked")).toBeNull();
    fireEvent.click(within(panelOf(block)).getByRole("button", { name: "Encaminhar para Rosa e criar card" }));
    await settle(10);
    expect(executed()[0]).toMatchObject({ action: "handoff_and_card", cardId: GUESSED_CARD.id });
  });

  test("the client's approval is never ticked for the person on an art review", async () => {
    configureMockPipeline({
      ...GESTAO,
      linkedCard: { ...GUESSED_CARD, id: "card-1" },
      attachableFiles: [{ id: "f-capa", title: "capa.png", contentType: "image/png", kind: "file", preselected: true }],
    });
    const { block, executed } = await renderBlock("Carrossel Cold Brew", {
      parts: [
        { type: "tags", items: ["Carrossel"] },
        {
          type: "art_review",
          name: "arte",
          label: "Prancheta Rosa",
          variants: [{ id: "v1", label: "Editorial", title: "Cold Brew" }],
          approveSay: "Arte aprovada.",
        },
      ],
    });
    fireEvent.click(within(block).getByRole("button", { name: "Aprovar arte" }));
    await settle(10);
    const inPanel = within(panelOf(block));
    expect(inPanel.getByRole("checkbox", { name: "Enviar para o cliente aprovar" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(inPanel.getByRole("button", { name: "Subir no card da Gestão" }));
    await settle(10);
    expect(executed()[0]).toMatchObject({ action: "attach_to_card", cardId: "card-1", sendToClient: false });
    expect(block.querySelector(".sb-pipe__linked")?.textContent).not.toContain("Enviado ao cliente");
  });

  test("a block already tied to a card draws it from the shared state and reads no plan until opened", async () => {
    configureMockPipeline(GESTAO);
    const before: Before = async (api, artifactId) => {
      await api.artifacts.blockPipelineApprove(ORG_ID, artifactId, {
        version: 1,
        clientRequestId: "approve-1",
        label: "Aprovar copy",
      });
      await api.artifacts.blockPipelineExecute(ORG_ID, artifactId, {
        version: 1,
        clientRequestId: "exec-1",
        action: "handoff_and_card",
        agentId: ROSA.id,
        client: "cafe-aurora",
        listId: "l-08",
        title: "Carrossel Cold Brew",
      });
    };
    const { block, calls } = await renderBlock("Carrossel Cold Brew", CAROUSEL, { before });
    const linked = block.querySelector<HTMLElement>(".sb-pipe__linked");
    expect(linked?.textContent).toContain("Card na Gestão");
    expect(linked?.textContent).toContain("Semana 08 a 14 dez");
    expect(linked?.textContent).toContain("Com Rosa");
    expect(calls("artifacts.blockPipelinePlan")).toHaveLength(0);

    fireEvent.click(within(block).getByRole("button", { name: "Próximo passo" }));
    await settle(10);
    expect(calls("artifacts.blockPipelinePlan")).toHaveLength(1);
  });

  describe("worst cases", () => {
    test("a 200-character title and 30 weeks: the title is cut to the card's 120, every week is offered", async () => {
      const lists = Array.from({ length: 30 }, (_, i) =>
        week(`w-${i}`, `Semana ${String(i + 1).padStart(2, "0")} de um ano muito longo`, i === 3, i),
      );
      configureMockPipeline({ ...GESTAO, listsByClient: { "cafe-aurora": lists } });
      const longTitle = `Carrossel ${"sobre cold brew e extração lenta a frio ".repeat(6)}`.slice(0, 200);
      const { block } = await renderBlock(longTitle, CAROUSEL);
      fireEvent.click(within(block).getByRole("button", { name: "Aprovar copy" }));
      await settle(10);
      const inPanel = within(panelOf(block));
      const title = inPanel.getByRole("textbox", { name: "Título" }) as HTMLInputElement;
      expect(title.value.length).toBeLessThanOrEqual(120);
      expect(title.value.startsWith("Carrossel sobre cold brew")).toBe(true);
      expect(inPanel.getByRole("combobox", { name: "Semana" }).textContent).toContain("Semana 04");

      const weeks = inPanel.getByRole("combobox", { name: "Semana" });
      weeks.focus();
      await act(async () => fireEvent.keyDown(weeks, { key: "Enter" }));
      // Every week, plus "Sem lista".
      expect(screen().getAllByRole("option")).toHaveLength(31);
      await act(async () => fireEvent.click(screen().getByRole("option", { name: /Semana 30/ })));
      await settle(4);
      expect(panelOf(block).querySelector(".sb-pipe__preview")?.textContent).toContain("Semana 30");
    });

    test("no clients in Gestão: says so, opens Gestão, and still hands the work to Rosa", async () => {
      configureMockPipeline({ ...GESTAO, clients: [], listsByClient: {} });
      const { block, executed } = await renderBlock("Carrossel Cold Brew", CAROUSEL);
      fireEvent.click(within(block).getByRole("button", { name: "Aprovar copy" }));
      await settle(10);
      const inPanel = within(panelOf(block));
      expect(inPanel.getByText("Nenhum cliente na Gestão ainda.")).toBeTruthy();
      expect(inPanel.getByRole("button", { name: "Abrir Gestão" })).toBeTruthy();
      expect(inPanel.queryByRole("combobox", { name: "Cliente" })).toBeNull();
      expect(panelOf(block).querySelector(".sb-pipe__preview")).toBeNull();
      fireEvent.click(inPanel.getByRole("button", { name: "Encaminhar para Rosa" }));
      await settle(10);
      expect(executed()[0]).toMatchObject({ action: "handoff_agent_only", agentId: ROSA.id });
    });

    test("without the right to assign work: a quiet line, no board, the hand-off still there", async () => {
      configureMockPipeline({ ...GESTAO, canAssignWork: false });
      const { block } = await renderBlock("Carrossel Cold Brew", CAROUSEL);
      fireEvent.click(within(block).getByRole("button", { name: "Aprovar copy" }));
      await settle(10);
      const inPanel = within(panelOf(block));
      expect(inPanel.getByText("Você não pode passar trabalho para agentes aqui.")).toBeTruthy();
      expect(inPanel.queryByRole("combobox", { name: "Semana" })).toBeNull();
      expect(inPanel.queryByRole("button", { name: "Abrir Gestão" })).toBeNull();
      expect(inPanel.getByRole("button", { name: "Encaminhar para Rosa" })).toBeTruthy();
    });

    test("Gestão off in the workspace: says so and offers the hand-off", async () => {
      configureMockPipeline({ ...GESTAO, portalEnabled: false });
      const { block } = await renderBlock("Carrossel Cold Brew", CAROUSEL);
      fireEvent.click(within(block).getByRole("button", { name: "Aprovar copy" }));
      await settle(10);
      const inPanel = within(panelOf(block));
      expect(inPanel.getByText("A Gestão não está ligada neste workspace.")).toBeTruthy();
      expect(inPanel.getByRole("button", { name: "Encaminhar para Rosa" })).toBeTruthy();
    });

    test("the server fails: the panel says what happened and Tentar de novo brings the step", async () => {
      configureMockPipeline({ ...GESTAO, failures: 1 });
      const { block, calls } = await renderBlock("Carrossel Cold Brew", CAROUSEL);
      fireEvent.click(within(block).getByRole("button", { name: "Aprovar copy" }));
      await settle(10);
      const panel = panelOf(block);
      expect(within(panel).getByText("Não deu para ler o próximo passo. Tente de novo.")).toBeTruthy();
      fireEvent.click(within(panel).getByRole("button", { name: "Tentar de novo" }));
      await settle(10);
      expect(calls("artifacts.blockPipelineApprove")).toHaveLength(2);
      expect(within(panelOf(block)).getByRole("button", { name: "Encaminhar para Rosa e criar card" })).toBeTruthy();
    });
  });

  test("no semicolons or em dashes in anything the pipeline says", async () => {
    configureMockPipeline(GESTAO);
    const { block } = await renderBlock("Carrossel Cold Brew", CAROUSEL);
    fireEvent.click(within(block).getByRole("button", { name: "Aprovar copy" }));
    await settle(10);
    const pipe = block.querySelector<HTMLElement>(".sb-pipe");
    const words = (pipe?.textContent ?? "").replace(/Cold brew 16h\.|Libera amargor\./g, "");
    expect(words).not.toMatch(/[;—]/);
  });
});
