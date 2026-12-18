import { afterEach, describe, expect, test } from "bun:test";
import { ApiError, keys, type StoryboardApi } from "@talos/client";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => {
  cleanup();
});

async function renderSpecBlock(
  title: string,
  spec: Record<string, unknown>,
  storyboard?: StoryboardApi,
  currentVersion = 1,
) {
  const state = seedState();
  const api = createFakeApi(state);
  if (storyboard) api.storyboard = storyboard;
  const blockStates = new Map<string, { state: Record<string, unknown>; rev: number }>();
  const replies: string[] = [];

  api.artifacts.blockState = async (_orgId, id, version) => {
    const entry = blockStates.get(`${id}@${version}`) ?? { state: {}, rev: 0 };
    return { id, version, state: { ...entry.state }, changes: {}, rev: entry.rev };
  };
  api.artifacts.setBlockState = async (_orgId, id, version, values) => {
    const key = `${id}@${version}`;
    const prev = blockStates.get(key) ?? { state: {}, rev: 0 };
    const next = { state: { ...prev.state, ...values }, rev: prev.rev + 1 };
    blockStates.set(key, next);
    return { id, version, state: { ...next.state }, changes: {}, rev: next.rev };
  };
  api.artifacts.reply = async (_orgId, _id, text) => {
    replies.push(text);
    return { id: `msg-${replies.length}` };
  };

  const created = await api.artifacts.create(ORG_ID, {
    title,
    channelId: ENG_ID,
    content: { kind: "block", spec },
  });
  const getArtifact = api.artifacts.get;
  api.artifacts.get = async (orgId, id, version) => {
    const artifact = await getArtifact(orgId, id, version);
    return id === created.id
      ? { ...artifact, version: currentVersion, createdBy: { ...artifact.createdBy, type: "agent", id: ATLAS_ID } }
      : artifact;
  };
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

  const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  const block = document.querySelector<HTMLElement>(".live-block");
  if (!block) throw new Error("SpecBlock card did not render");
  return { block, replies, api, created, artifactId: created.id, ...app, client: app.services.queryClient };
}

test("scientific table and plot react locally and expose manual steps in reduced motion", async () => {
  const { block, replies } = await renderSpecBlock("Uma reta", {
    parts: [
      {
        type: "note",
        science: {
          summary: "A reta tem inclinação e intercepto.",
          formula: "a*x+1",
          domain: { label: "x", unit: "1", min: -1, max: 1, step: 1 },
          output: { label: "y", unit: "1", precision: 1 },
          parameters: [{ name: "a", label: "Inclinação", unit: "1", min: 1, max: 4, step: 1, value: 2 }],
          steps: ["Multiplique pela inclinação.", "Some o intercepto."],
        },
      },
    ],
  });
  const scope = within(block);
  const table = scope.getByRole("table", { name: "x → y" });
  const outputs = () => [...table.querySelectorAll("tbody td:nth-child(2)")].map((cell) => cell.textContent);
  expect(outputs()).toEqual(["-1", "1", "3"]);
  expect(block.querySelectorAll(".spec-science__plot circle")).toHaveLength(3);
  expect(scope.getByText("Escala de y: -1 a 3")).toBeTruthy();
  fireEvent.change(scope.getByRole("slider", { name: /Inclinação/ }), { target: { value: "3" } });
  expect(outputs()).toEqual(["-2", "1", "4"]);
  expect(scope.getByText("Escala de y: -2 a 4")).toBeTruthy();
  fireEvent.click(scope.getByRole("button", { name: "Avançar" }));
  expect(scope.getByText(/Some o intercepto/)).toBeTruthy();
  expect(scope.queryByRole("button", { name: "Reproduzir" })).toBeNull();
  expect(replies).toEqual([]);
});

test("a science note queues its conceptual preview only after confirmation", async () => {
  const requests: Parameters<StoryboardApi["request"]>[2][] = [];
  const queued = { id: "science-preview", status: "queued", format: "mp4", artifactId: null, error: null } as const;
  await renderSpecBlock(
    "Uma reta",
    {
      parts: [
        {
          type: "note",
          science: {
            summary: "A reta tem inclinação e intercepto.",
            formula: "a*x+1",
            domain: { label: "x", unit: "1", min: -1, max: 1, step: 1 },
            output: { label: "y", unit: "1", precision: 1 },
            parameters: [{ name: "a", label: "Inclinação", unit: "1", min: 1, max: 4, step: 1, value: 2 }],
            steps: ["Multiplique pela inclinação.", "Some o intercepto."],
          },
        },
      ],
    },
    {
      get: async () => ({ available: true, stale: false, blocked: false, job: requests.length ? queued : null }),
      review: async () => ({
        rev: 0,
        digest: "science-review",
        composition: {
          template: { id: "portrait-captions", version: 1 },
          seconds: 12,
          scenes: [
            {
              position: 0,
              seconds: 4,
              title: "y",
              caption: "A reta tem inclinação e intercepto.",
              transition: "cut",
              asset: null,
            },
            {
              position: 1,
              seconds: 4,
              title: "1/2",
              caption: "Multiplique pela inclinação.",
              transition: "cut",
              asset: null,
            },
            {
              position: 2,
              seconds: 4,
              title: "y",
              caption: "y = a*x+1\nx: -1–1",
              transition: "cut",
              asset: null,
            },
          ],
        },
      }),
      request: async (_org, _id, input) => {
        requests.push(input);
        return queued;
      },
      change: async () => ({ ...queued, status: "canceled" }),
    },
  );
  fireEvent.click(await screen().findByRole("button", { name: "Revisar prévia" }));
  expect(await screen().findByText("Prévia da explicação")).toBeTruthy();
  fireEvent.click(await screen().findByRole("button", { name: "Gerar prévia" }));
  expect(await screen().findByText("Na fila para gerar")).toBeTruthy();
  expect(requests).toEqual([
    expect.objectContaining({ part: "parts.0", version: 1, rev: 0, digest: "science-review", format: "mp4" }),
  ]);
});

test("a finished preview is a lone attachment, so a portrait GIF is not cropped", async () => {
  const job = { id: "preview", status: "succeeded", format: "gif", artifactId: "preview-file", error: null } as const;
  const unexpected = async () => {
    throw new Error("a finished preview must not request another render");
  };
  await renderSpecBlock(
    "Café Aurora",
    { parts: [{ type: "timeline", items: [{ time: "0–3", text: "Roteiro original" }] }] },
    {
      get: async () => ({ available: true, stale: false, blocked: false, job }),
      review: unexpected,
      request: unexpected,
      change: unexpected,
    },
  );
  await waitFor(() => {
    const cards = document.querySelector(".sb-preview > .artifact-cards");
    expect(cards?.childElementCount).toBe(1);
  });
});

test("solid keeps dimensions when the lazily loaded projection closes and opens", async () => {
  const { block, replies } = await renderSpecBlock("Um sólido", {
    parts: [
      {
        type: "note",
        solid: {
          shape: "cuboid",
          description: "Sólido com seis faces retangulares.",
          dimensions: ["width", "height", "depth"].map((name, i) => ({
            name,
            label: name,
            unit: "cm",
            min: 1,
            max: 8,
            step: 1,
            value: i + 2,
          })),
          camera: { yaw: 30, pitch: 20 },
          points: [{ face: "top", label: "Face superior" }],
        },
      },
    ],
  });
  const scope = within(block);
  expect(scope.getByText(/Volume: 24 cm³/)).toBeTruthy();
  expect(block.querySelectorAll("svg polygon")).toHaveLength(0);
  fireEvent.click(scope.getByRole("button", { name: "Abrir em 3D" }));
  await settle(10);
  expect(block.querySelectorAll("svg polygon")).toHaveLength(6);
  const viewState = scope.getByText(/Giro: 30°/);
  expect(scope.getAllByRole("status")).toContain(viewState);
  expect(viewState.textContent).toContain("Inclinação: 20°");
  expect(viewState.textContent).toContain("Zoom: 100%");
  fireEvent.click(scope.getByRole("button", { name: "Girar à direita" }));
  fireEvent.click(scope.getByRole("button", { name: "Inclinar para cima" }));
  fireEvent.click(scope.getByRole("button", { name: "Aproximar" }));
  expect(viewState.textContent).toContain("Giro: 45°");
  expect(viewState.textContent).toContain("Inclinação: 35°");
  expect(viewState.textContent).toContain("Zoom: 125%");
  fireEvent.click(scope.getByRole("button", { name: "Vista inicial" }));
  expect(viewState.textContent).toContain("Giro: 30°");
  expect(viewState.textContent).toContain("Zoom: 100%");
  fireEvent.change(scope.getByRole("slider", { name: /width/ }), { target: { value: "5" } });
  fireEvent.click(scope.getByRole("button", { name: "Voltar para 2D" }));
  expect(block.querySelectorAll("svg polygon")).toHaveLength(0);
  fireEvent.click(scope.getByRole("button", { name: "Face superior" }));
  expect(scope.getByText(/Topo: 5 × 4 cm/)).toBeTruthy();
  fireEvent.click(scope.getByRole("button", { name: "Abrir em 3D" }));
  await settle(6);
  expect(block.querySelectorAll("svg polygon")).toHaveLength(6);
  expect(scope.getByText(/Volume: 60 cm³/)).toBeTruthy();
  const shownFace = () =>
    [...block.querySelectorAll("svg polygon")].findIndex((face) => face.getAttribute("fill") === "var(--line2)");
  fireEvent.click(scope.getByRole("button", { name: "Lado" }));
  expect(shownFace()).toBe(5);
  expect(replies).toEqual([]);
});

test("reviews the frozen scene and queues only after explicitly confirming a format", async () => {
  const requests: Parameters<StoryboardApi["request"]>[2][] = [];
  const queued = { id: "preview", status: "queued", format: "gif", artifactId: null, error: null } as const;
  await renderSpecBlock(
    "Café Aurora",
    {
      parts: [
        {
          type: "timeline",
          items: [{ time: "0–3", text: "Roteiro original" }],
        },
      ],
    },
    {
      get: async () => ({ available: true, stale: false, blocked: false, job: requests.length ? queued : null }),
      review: async () => ({
        rev: 3,
        digest: "reviewed",
        composition: {
          template: { id: "portrait-captions", version: 1 },
          seconds: 7,
          scenes: [
            { position: 0, seconds: 3, title: "Abertura", caption: "Café fresco.", transition: "cut", asset: null },
            { position: 1, seconds: 4, title: "Produto", caption: "Café em grãos.", transition: "cut", asset: null },
          ],
        },
      }),
      request: async (_org, _id, input) => {
        requests.push(input);
        return queued;
      },
      change: async () => ({ ...queued, status: "canceled" }),
    },
  );
  fireEvent.click(await screen().findByRole("button", { name: "Revisar prévia" }));
  const scene = await screen().findByRole("button", { name: /Abertura.*Café fresco/ });
  expect(scene.getAttribute("aria-pressed")).toBe("true");
  expect(screen().getByText("0–3 s")).toBeTruthy();
  fireEvent.click(screen().getByRole("button", { name: /Produto.*Café em grãos/ }));
  expect(screen().getByText("3–7 s")).toBeTruthy();
  expect(screen().getByRole("button", { name: "Ampliar cena" }).querySelector("svg")?.textContent).toContain(
    "Café em grãos.",
  );
  expect(scene.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen().getByRole("button", { name: "Ampliar cena" }));
  expect(screen().getByRole("button", { name: "Reduzir cena" }).querySelector("svg")?.getAttribute("viewBox")).toBe(
    "0 0 360 640",
  );
  expect(requests).toHaveLength(0);
  fireEvent.click(screen().getByText("GIF"));
  fireEvent.click(screen().getByRole("button", { name: "Gerar prévia" }));
  expect(await screen().findByText("Na fila para gerar")).toBeTruthy();
  expect(requests).toEqual([
    expect.objectContaining({ part: "parts.0", version: 1, rev: 3, digest: "reviewed", format: "gif" }),
  ]);
});

test("an older storyboard version does not offer a preview review", async () => {
  const unexpected = async () => {
    throw new Error("old version must not request a review or render");
  };
  await renderSpecBlock(
    "Roteiro antigo",
    { parts: [{ type: "timeline", items: [{ time: "00–03s", text: "Cena" }] }] },
    {
      get: async () => ({ available: true, stale: true, blocked: false, job: null }),
      review: unexpected,
      request: unexpected,
      change: unexpected,
    },
  );
  expect(await screen().findByText("Abra a versão mais recente do roteiro para gerar uma prévia.")).toBeTruthy();
  expect(screen().queryByRole("button", { name: "Revisar prévia" })).toBeNull();
});

test("a blocked DM explains why it cannot generate a preview and offers no retry", async () => {
  const unexpected = async () => {
    throw new Error("a blocked DM must not request a new preview");
  };
  const { services } = await renderSpecBlock(
    "Roteiro em DM",
    { parts: [{ type: "timeline", items: [{ time: "00–03s", text: "Cena" }] }] },
    {
      get: async () => ({
        available: true,
        stale: false,
        blocked: true,
        job: { id: "preview", status: "failed", format: "gif", artifactId: null, error: "storyboard.publish_failed" },
      }),
      review: unexpected,
      request: unexpected,
      change: unexpected,
    },
  );
  expect(await screen().findByText(/enquanto o envio de mensagens estiver bloqueado/)).toBeTruthy();
  expect(screen().queryByText(/tente de novo/i)).toBeNull();
  expect(screen().queryByRole("button", { name: "Revisar prévia" })).toBeNull();
  expect(screen().queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  await showIn(services, "en");
  expect(await screen().findByText(/while messages are blocked/)).toBeTruthy();
});

test("a historical diagram is readable but does not offer edits or canvas expansion", async () => {
  const { block } = await renderSpecBlock(
    "Fluxo antigo",
    {
      parts: [
        {
          type: "diagram",
          name: "fluxo",
          label: "Fluxo",
          description: "Uma etapa.",
          nodes: [{ id: "inicio", label: "Etapa anterior", role: "start", x: 10, y: 10 }],
          edges: [],
        },
      ],
    },
    undefined,
    2,
  );
  const diagram = within(block).getByRole("region", { name: "Fluxo" });
  expect(within(diagram).getByText("Versão anterior · somente leitura")).toBeTruthy();
  expect(within(diagram).getByText(/Etapa anterior/)).toBeTruthy();
  expect(within(diagram).queryAllByRole("button")).toEqual([]);
});

test("diagram review simulates with synthetic data without proposing or activating", async () => {
  const { block, api } = await renderSpecBlock("Pedidos", {
    parts: [
      {
        type: "diagram",
        name: "pedidos",
        label: "Pedidos",
        description: "Receber pedido.",
        nodes: [
          { id: "order", label: "Pedido", role: "start", x: 10, y: 10 },
          { id: "end", label: "Fim", role: "end", x: 90, y: 90 },
        ],
        edges: [{ id: "next", from: "order", to: "end", label: "Finalizar" }],
      },
    ],
  });
  let writes = 0;
  api.artifacts.proposeDiagram = async () => {
    writes++;
    throw new Error("unexpected proposal");
  };
  api.artifacts.activateDiagram = async () => {
    writes++;
    throw new Error("unexpected activation");
  };
  api.artifacts.simulateDiagram = async (_org, _id, input) => {
    expect(input).toMatchObject({ version: 1, rev: 0, sample: { sku: "DEMO", quantity: 3 } });
    return {
      cost: 2,
      steps: [
        { node: "order", operation: "order_received", cost: 1 },
        { node: "end", operation: "finish", cost: 1 },
      ],
      drafts: [],
    };
  };
  fireEvent.click(await within(block).findByRole("button", { name: "Revisar fluxo" }));
  const simulate = await within(block).findByRole("button", { name: "Simular" });
  await act(async () => fireEvent.click(simulate));
  expect(await within(block).findByText("Custo da simulação: 2")).toBeTruthy();
  expect(block.querySelectorAll(".spec-diagram-drawing")).toHaveLength(1);
  expect(block.querySelectorAll('.spec-diagram-drawing__node[data-path="true"]')).toHaveLength(2);
  expect(block.querySelectorAll('[data-path="true"] .spec-diagram-drawing__edge')).toHaveLength(1);
  fireEvent.change(within(block).getByRole("spinbutton", { name: "Estoque sintético" }), { target: { value: "0" } });
  expect(block.querySelector("[data-path]")).toBeNull();
  expect(within(block).queryByRole("button", { name: "Ativar rotina" })).toBeNull();
  expect(writes).toBe(0);
});

test("changing a condition to another operation omits its old outcome from simulation", async () => {
  const { block, api } = await renderSpecBlock("Pedidos", {
    parts: [
      {
        type: "diagram",
        name: "pedidos",
        label: "Pedidos",
        description: "Receber pedido.",
        nodes: [
          { id: "order", label: "Pedido", role: "start", x: 0, y: 0 },
          { id: "stock", label: "Estoque", role: "decision", x: 50, y: 50 },
          { id: "end", label: "Fim", role: "end", x: 100, y: 100 },
        ],
        edges: [
          { id: "next", from: "order", to: "stock", label: "Verificar" },
          { id: "done", from: "stock", to: "end", label: "Concluir" },
        ],
      },
    ],
  });
  api.artifacts.simulateDiagram = async (_org, _id, input) => {
    expect(input.branches).toEqual({});
    expect(input.nodes).toContainEqual({ id: "stock", op: "read_stock" });
    return { cost: 3, steps: [], drafts: [] };
  };
  const card = within(block);
  const connection = card.getByText("1. Pedido para 2. Estoque: Verificar");
  expect(connection.closest("ul")).not.toBeNull();
  fireEvent.click(await card.findByRole("button", { name: "Revisar fluxo" }));
  const pick = async (index: number, option: string) => {
    const trigger = (await card.findAllByRole("combobox"))[index];
    if (!trigger) throw new Error("missing operation field");
    trigger.focus();
    await act(async () => fireEvent.keyDown(trigger, { key: "Enter" }));
    await act(async () => fireEvent.click(await screen().findByRole("option", { name: option })));
  };
  await pick(3, "Verdadeiro");
  await pick(1, "Ler estoque");
  await act(async () => fireEvent.click(card.getByRole("button", { name: "Simular" })));
  expect(await card.findByText("Custo da simulação: 3")).toBeTruthy();
});

test("reopening a diagram review discovers an approved saved proposal and lets its proposer activate", async () => {
  const { block, api, artifactId, client } = await renderSpecBlock("Pedidos", {
    parts: [
      {
        type: "diagram",
        name: "pedidos",
        label: "Pedidos",
        description: "Receber pedido.",
        nodes: [{ id: "order", label: "Pedido", role: "start", x: 0, y: 0 }],
        edges: [],
      },
    ],
  });
  const proposal = { id: "proposal", approvalId: "flow-approval", graphHash: "a".repeat(64), routineId: null };
  let saved = false;
  api.artifacts.currentDiagramProposal = async (_orgId, id, query) => {
    expect(id).toBe(artifactId);
    expect(query).toEqual({ name: "pedidos", version: 1, rev: 0 });
    return { proposal: saved ? proposal : null };
  };
  api.approvals.get = async () => ({
    id: proposal.approvalId,
    runId: null,
    agentId: ATLAS_ID,
    channelId: ENG_ID,
    threadId: null,
    messageId: null,
    tool: "activate_diagram_flow",
    scope: "write",
    title: "Ativar fluxo",
    detail: "Pedidos",
    params: {},
    status: "approved",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    createdAt: new Date().toISOString(),
    decidedByUserId: null,
    decidedAt: null,
    reason: null,
    canDecide: false,
  });
  api.artifacts.activateDiagram = async (_orgId, id, proposalId) => {
    expect(id).toBe(artifactId);
    expect(proposalId).toBe(proposal.id);
    return { routineId: "routine" };
  };
  const card = within(block);
  const toggle = card.getByRole("button", { name: "Revisar fluxo" });
  expect(card.getByText("Pedido (Início)")).toBeTruthy();
  expect(card.queryByRole("button", { name: "Pedido (Início)" })).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Editar diagrama" }));
  expect(card.getByRole("button", { name: "Pedido (Início)" })).toBeTruthy();
  fireEvent.click(card.getByRole("button", { name: "Editar diagrama" }));
  await act(async () => fireEvent.click(toggle));
  await card.findByRole("button", { name: "Simular" });
  await act(async () => fireEvent.click(toggle));
  client.removeQueries({ queryKey: ["diagramFlowProposal"] });
  saved = true;
  await act(async () => fireEvent.click(toggle));
  const hash = await card.findByText("aaaaaaaaaaaa…");
  expect(hash.getAttribute("aria-label")).toBe(proposal.graphHash);
  await act(async () => fireEvent.click(await card.findByRole("button", { name: "Ativar rotina" })));
  expect(await card.findByText(/Rotina ativada/)).toBeTruthy();
});

test("expanded diagram shows the current canvas preview and hides it if access is lost", async () => {
  const { block, api, created, client } = await renderSpecBlock("Processo", {
    parts: [
      {
        type: "diagram",
        name: "processo",
        label: "Processo no chat",
        description: "Acompanhe o diagrama.",
        nodes: [{ id: "inicio", label: "Etapa original", role: "start", x: 20, y: 30 }],
        edges: [],
      },
    ],
  });
  const card = within(block);
  expect(card.getByText(/Etapa original/)).toBeTruthy();
  const canvasId = "expanded-canvas";
  const get = api.artifacts.get;
  let canRead = true;
  let unreachable = false;
  let text = "Etapa no canvas";
  api.artifacts.get = async (orgId, id, version) => {
    if (id !== canvasId) return get(orgId, id, version);
    if (unreachable) throw new TypeError("offline");
    if (!canRead) throw new ApiError(403, "forbidden", "Forbidden");
    return {
      ...(await get(orgId, created.id)),
      id,
      kind: "canvas",
      content: {
        kind: "canvas",
        preview: {
          bg: "plain",
          bounds: { x: 0, y: 0, w: 100, h: 60 },
          count: 1,
          shapes: [{ id: "shape", type: "text", x: 0, y: 0, w: 100, h: 60, text }],
        },
      },
    };
  };
  await act(async () => {
    client.setQueryData(keys.blockState(ORG_ID, created.id, 1), {
      id: created.id,
      version: 1,
      state: { "_diagram_processo--canvas": canvasId },
      changes: {},
      rev: 1,
    });
  });
  await card.findByText(text, { selector: "li" });
  expect(card.queryByText(/Etapa original/)).toBeNull();
  text = "Etapa alterada no canvas";
  await act(() => client.invalidateQueries({ queryKey: keys.artifact(ORG_ID, canvasId) }));
  await card.findByText(text, { selector: "li" });
  unreachable = true;
  await act(() => client.invalidateQueries({ queryKey: keys.artifact(ORG_ID, canvasId) }));
  await waitFor(() => expect(client.getQueryState(keys.artifact(ORG_ID, canvasId))?.status).toBe("error"));
  expect(card.getByText(text, { selector: "li" })).toBeTruthy();
  expect(card.getByRole("button", { name: "Abrir no canvas" })).toBeTruthy();
  expect(card.queryByText("Não foi possível carregar a prévia do canvas.")).toBeNull();
  unreachable = false;
  canRead = false;
  await act(() => client.invalidateQueries({ queryKey: keys.artifact(ORG_ID, canvasId) }));
  await card.findByText("Não foi possível carregar a prévia do canvas.");
  expect(card.queryByText(text, { selector: "li" })).toBeNull();
  expect(card.queryByRole("button", { name: "Abrir no canvas" })).toBeNull();
});
test("the chat pins a visible result by revision and path, not by client-calculated data", async () => {
  const { block, api, artifactId } = await renderSpecBlock("Orçamento", {
    parts: [
      {
        type: "card",
        label: "Cenário",
        name: "scenario",
        value: "estimate",
        parts: [{ type: "result", label: "Total do cenário", value: "'R$ 950,57'" }],
      },
    ],
  });
  const requests: unknown[] = [];
  api.dashboards.pinWidget = async (_orgId, _dashboardId, input) => {
    requests.push(input);
    throw new Error("stop after verifying the request");
  };
  const card = within(block).getByRole("button", { name: /Cenário/, pressed: false });
  const pin = within(card).getByRole("button", { name: /Total do cenário/ });
  expect(fireEvent.keyDown(pin, { key: "Enter" })).toBe(true);
  fireEvent.click(pin);
  expect(card.getAttribute("aria-pressed")).toBe("false");
  const dialog = within(await within(document.body).findByRole("dialog"));
  expect(dialog.getByText("R$ 950,57")).toBeTruthy();
  const keep = dialog.getByRole("switch");
  fireEvent.click(keep);
  expect(dialog.getAllByRole("combobox")).toHaveLength(2);
  fireEvent.click(keep);
  expect(dialog.getAllByRole("combobox")).toHaveLength(1);
  const submit = dialog.getByRole<HTMLButtonElement>("button", { name: /^(fixar|pin)$/i });
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests).toEqual([
    {
      artifactId,
      version: 1,
      partPath: "parts.0.0",
      rev: 0,
      mode: "snapshot",
      schedule: "manual",
      locale: expect.stringMatching(/^(en|pt-BR)$/),
      clientRequestId: expect.any(String),
      size: expect.any(String),
    },
  ]);
});

test("an older block version shows its result without offering to pin it", async () => {
  const { block } = await renderSpecBlock(
    "Orçamento",
    { parts: [{ type: "result", label: "Total antigo", value: "'R$ 950,57'" }] },
    undefined,
    2,
  );
  expect(within(block).getByText("R$ 950,57")).toBeTruthy();
  expect(within(block).queryByRole("button", { name: /Total antigo/ })).toBeNull();
});

test("a scenario updates its comparison and chart table without sending a reply or moving focus", async () => {
  const { block, replies } = await renderSpecBlock("Orçamento de cadernos", {
    data: { quantity: 20, unitCents: 5000 },
    compute: {
      base: "quantity * unitCents",
      total: "round(base*(10000-round(discount*100,0))/10000,0)",
      baseText: "fmt(floor(base/100),'brl')+','+slice('0'+text(base%100),-2)",
      totalText: "fmt(floor(total/100),'brl')+','+slice('0'+text(total%100),-2)",
    },
    parts: [
      { type: "slider", name: "discount", label: "Desconto", min: 0, max: 10, value: 0, format: "pct" },
      {
        type: "compare",
        left: { title: "Original", metrics: [{ label: "Total", value: "baseText" }] },
        right: { title: "Estimativa", metrics: [{ label: "Total", value: "totalText" }] },
      },
      {
        type: "chart",
        chart: "bar",
        label: "Totais comparados",
        unit: "R$",
        items: [
          { label: "Original", value: "base / 100" },
          { label: "Estimativa", value: "total / 100" },
        ],
      },
    ],
  });
  const scope = within(block);
  const chart = within(scope.getByRole("figure"));
  const toggle = chart.getByRole("button", { name: /tabela|table/i });
  const slider = scope.getByRole("slider");
  expect(chart.queryByRole("table")).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  const table = within(chart.getByRole("table"));
  act(() => slider.focus());
  fireEvent.change(slider, { target: { value: "10" } });
  await settle(5);
  expect(document.activeElement).toBe(slider);
  expect(scope.getByText(/R\$ 1[.,]000[.,]00/)).toBeTruthy();
  expect(scope.getByText(/R\$ 900[.,]00/)).toBeTruthy();
  expect(table.getByRole("cell", { name: "R$ 900" })).toBeTruthy();
  expect(replies).toEqual([]);
});

test("a block pie's table shows the signed values and the shares drawn in the pie", async () => {
  const { block } = await renderSpecBlock("Movimentações", {
    parts: [
      {
        type: "chart",
        chart: "pie",
        label: "Movimentações",
        items: [
          { label: "Entrada A", value: 30 },
          { label: "Entrada B", value: 10 },
          { label: "Saída", value: -20 },
        ],
      },
    ],
  });
  const chart = within(within(block).getByRole("figure"));
  expect(chart.getByText("40", { selector: ".chart-pie__total" })).toBeTruthy();
  fireEvent.click(chart.getByRole("button", { name: /tabela|table/i }));
  expect(within(chart.getByRole("row", { name: "Saída -20 0%" })).getByRole("cell", { name: "-20" })).toBeTruthy();
  expect(chart.getByRole("row", { name: "Entrada A 30 75%" })).toBeTruthy();
});

test("a late block-state read cannot roll back a newer channel event", async () => {
  const { api, artifactId, block, services, sockets } = await renderSpecBlock("Orçamento", {
    parts: [
      { type: "slider", label: "Desconto", name: "discount", min: 0, max: 10, value: 0 },
      { type: "stat", label: "Desconto atual", value: "discount" },
    ],
  });
  const socket = sockets.last();
  await act(async () => socket.open());
  const stateAt = (rev: number, discount: number) => ({
    id: artifactId,
    version: 1,
    rev,
    state: { discount },
    changes: {},
  });
  const { promise, resolve } = Promise.withResolvers<ReturnType<typeof stateAt>>();
  api.artifacts.blockState = () => promise;
  let refetch: Promise<void> | undefined;
  await act(async () => {
    refetch = services.queryClient.refetchQueries({
      queryKey: keys.blockState(ORG_ID, artifactId, 1),
    });
  });
  const push = (rev: number, discount: number) =>
    socket.push({
      type: "event",
      channelId: ENG_ID,
      event: { type: "block.state", channelId: ENG_ID, block: stateAt(rev, discount) },
    });
  await act(async () => push(3, 8));
  await settle();
  const value = () => block.querySelector(".spec-block__stat b")?.textContent;
  expect(value()).toBe("8");
  await act(async () => push(2, 4));
  await settle();
  expect(value()).toBe("8");
  await act(async () => {
    resolve(stateAt(1, 2));
    await refetch;
  });
  await settle();
  expect(value()).toBe("8");
});

describe("CHESS creative studio UI in Web SpecBlock", () => {
  test("IdeasDeck filters by format, toggles card selection and dispatches selected handoff", async () => {
    const { block, replies } = await renderSpecBlock("Mesa de Pautas", {
      parts: [
        {
          type: "ideas",
          name: "pautas",
          label: "Pautas da semana",
          note: "14 referências",
          items: [
            {
              id: "i1",
              format: "Carrossel · 6 lâminas",
              funnel: "Topo",
              title: "Café gelado não é café velho com gelo.",
              thesis: "Quebra objeção de amargor.",
              signal: "Alta em buscas",
              owner: "Rosa",
              selected: true,
            },
            {
              id: "i2",
              format: "Reels · 36s",
              funnel: "Meio",
              title: "ASMR da extração de madrugada",
              owner: "Sony",
              selected: false,
            },
          ],
        },
      ],
    });

    const scope = within(block);
    expect(scope.getByText("Desenvolver 1 pauta selecionada")).toBeTruthy();

    // Filter to Reels only -> Carrossel card disappears from DOM
    fireEvent.click(scope.getByRole("button", { name: "Reels" }));
    await settle(4);
    expect(scope.queryByText("Café gelado não é café velho com gelo.")).toBeNull();
    expect(scope.getByText("ASMR da extração de madrugada")).toBeTruthy();

    // Select Reels card while filtered -> count becomes 2
    fireEvent.click(scope.getByRole("checkbox", { name: /ASMR da extração de madrugada/i }));
    await settle(4);
    expect(scope.getByText("2 de 2 selecionadas")).toBeTruthy();

    const cta = scope.getByRole("button", { name: "Desenvolver 2 pautas selecionadas" });
    fireEvent.click(cta);
    await settle(4);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("Café gelado não é café velho com gelo.");
    expect(replies[0]).toContain("ASMR da extração de madrugada");
  });

  test("Hooks + editable Slides + Instagram Feed preview + inline caption editing work live", async () => {
    const { block, replies } = await renderSpecBlock("Carrossel Cold Brew", {
      parts: [
        {
          type: "hooks",
          name: "gancho",
          label: "Escolha o gancho",
          items: [
            { angle: "Contraintuitivo", text: "Gancho Alfa.", recommended: true },
            { angle: "Curiosidade", text: "Gancho Beta." },
          ],
        },
        {
          type: "slides",
          label: "Lâminas",
          editable: true,
          preview: "instagram",
          account: "@cafeaurora",
          items: [
            { tag: "Capa", title: "{gancho}", text: "Cold brew 16h.", art: "copo macro" },
            { tag: "Mito", title: "Gelo quente oxida", text: "Libera amargor.", art: "split" },
          ],
        },
        {
          type: "copy",
          label: "Legenda",
          editable: true,
          preview: "instagram",
          text: `{gancho}\n\n${"Extração lenta a frio sem ácido e sem açúcar. ".repeat(4)}`,
        },
        {
          type: "actions",
          buttons: [{ label: "Aprovar e mandar pra Rosa", say: "Enviar pra Rosa: {gancho}", primary: true }],
        },
      ],
    });

    const scope = within(block);
    expect(scope.getAllByText("Gancho Alfa.").length).toBeGreaterThanOrEqual(2);

    // Switch hook -> updates cover slide & caption live
    fireEvent.click(scope.getByRole("radio", { name: /Curiosidade/i }));
    await settle(4);
    expect(scope.getAllByText("Gancho Beta.").length).toBeGreaterThanOrEqual(2);

    // Click Slide 02 to open inline editor and update headline
    fireEvent.click(scope.getByRole("button", { name: /02 · Mito/i }));
    await settle(4);
    const titleInput = screen().getByLabelText("Título na lâmina") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Expresso + gelo perde sabor" } });
    await settle(4);
    expect(scope.getByText("Expresso + gelo perde sabor")).toBeTruthy();

    // Switch to Feed preview -> checks "... mais" truncation & full-hook visibility hint
    fireEvent.click(scope.getByRole("radio", { name: "Preview Feed" }));
    await settle(4);
    expect(scope.getByText("@cafeaurora")).toBeTruthy();
    expect(scope.getByRole("button", { name: "… mais" })).toBeTruthy();
    expect(scope.getAllByText('Gancho inteiro visível antes do "… mais"').length).toBeGreaterThanOrEqual(1);

    // Click handoff CTA -> sends selected hook + inline edit note
    fireEvent.click(scope.getByRole("button", { name: "Aprovar e mandar pra Rosa" }));
    await settle(4);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("Enviar pra Rosa: Gancho Beta.");
    expect(replies[0]).toContain("Expresso + gelo perde sabor");
  });

  test("Timeline switches cleanly between Storyboard and clean Teleprompter reading mode", async () => {
    const { block } = await renderSpecBlock("Roteiro Reels", {
      parts: [
        {
          type: "timeline",
          label: "Reels · 36s",
          pace: "Ritmo rápido",
          style: "Estilo Sony",
          teleprompter: true,
          items: [
            {
              time: "00–03s",
              stage: "Gancho",
              text: "O problema não era o gelo.",
              note: "Close no copo",
              screen: "NÃO ERA O GELO",
            },
            { time: "03–12s", stage: "Prova", text: "Aqui extraímos por 16 horas.", note: "B-roll torre" },
          ],
        },
      ],
    });

    const scope = within(block);
    expect(scope.getByText("Close no copo")).toBeTruthy();
    expect(scope.getByText("NÃO ERA O GELO")).toBeTruthy();

    fireEvent.click(scope.getByRole("radio", { name: "Modo Teleprompter" }));
    await settle(4);
    expect(scope.queryByText("Close no copo")).toBeNull();
    expect(scope.queryByText("NÃO ERA O GELO")).toBeNull();
    expect(scope.getByText("O problema não era o gelo.")).toBeTruthy();
    expect(scope.getByText("Aqui extraímos por 16 horas.")).toBeTruthy();
  });

  test("ScheduleGrid, ArtReview Safe Zone, ScopeBuilder, Checklist & MeetingActions render and respond interactively", async () => {
    const { block, replies } = await renderSpecBlock("Estúdio Completo", {
      compute: {
        total: "round(escopo * (1 - desc / 100), 0)",
      },
      parts: [
        {
          type: "schedule_grid",
          name: "grade",
          label: "Semana",
          account: "@cafeaurora",
          days: ["Seg", "Ter", "Qua"],
          published: [{ title: "Antigo 1" }],
          items: [
            { id: "g1", day: "Seg", title: "Post A", format: "Carrossel", selected: true },
            { id: "g2", day: "Ter", title: "Post B", format: "Reels", selected: true },
          ],
        },
        {
          type: "art_review",
          name: "arte",
          label: "Prancheta Rosa",
          variants: [
            { id: "v1", label: "Editorial", title: "Cold Brew" },
            { id: "v2", label: "Creme", title: "16h" },
          ],
        },
        {
          type: "scope_builder",
          name: "escopo",
          label: "Módulos",
          items: [
            { id: "m1", title: "Módulo Alpha", price: 1000, selected: true },
            { id: "m2", title: "Módulo Beta", price: 2000, selected: true },
          ],
        },
        { type: "slider", name: "desc", label: "Desconto", min: 0, max: 20, value: 0, format: "pct" },
        { type: "stat", label: "Final", value: "total", format: "brl" },
        {
          type: "checklist",
          name: "chk",
          items: [{ id: "c1", text: "Subir arte", owner: "Rosa", status: "pending" }],
        },
      ],
    });

    const scope = within(block);
    // Toggle ScheduleGrid -> Raio-X 3x3
    fireEvent.click(scope.getByRole("radio", { name: "Raio-X 3x3" }));
    await settle(4);
    expect(scope.getByText("NOVA #1")).toBeTruthy();
    expect(scope.getByText("Publicado")).toBeTruthy();

    // Toggle ArtReview Safe Zone + drop quick pin + request revision
    fireEvent.click(scope.getByRole("button", { name: "Mostrar Safe Zone" }));
    await settle(4);
    expect(scope.getByText("Topo HUD")).toBeTruthy();
    fireEvent.click(scope.getByRole("button", { name: "Subir headline 12%" }));
    await settle(4);
    fireEvent.click(scope.getByRole("button", { name: "Pedir ajustes (1)" }));
    await settle(4);
    expect(replies[0]).toContain("Subir headline 12%");

    // Toggle Checklist item pending -> done -> unlocks approve launch
    fireEvent.click(scope.getByRole("button", { name: /Subir arte/i }));
    await settle(4);
    expect(scope.getByRole("button", { name: "Liberar publicação" })).toBeTruthy();
  });
});
