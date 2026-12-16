import "./src/boot-styles";
import "./src/styles.css";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AppProviders } from "./src/app/providers";
import { createQueryClient } from "./src/app/query-client";
import { createI18n } from "./src/i18n";
import { createToastStore } from "./src/lib/toast";
import { routeTree } from "./src/routeTree.gen";
import { ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./test/fake-api";
import { createFakeAuth } from "./test/fake-auth";
import { fakeSockets } from "./test/fake-socket";

const url = new URL(location.href);
const theme = url.searchParams.get("theme") ?? "light";
document.documentElement.dataset.theme = theme;
localStorage.setItem("agentes.theme", theme);
const state = seedState();
const api = createFakeApi(state);
api.artifacts.blockState = async (_orgId, id, version) => ({ id, version, state: {}, changes: {}, rev: 0 });
const solid = url.searchParams.get("view") === "solid";
const before = url.searchParams.has("legacy");
const science = {
  summary: "A inclinação determina quanto y muda quando x aumenta.",
  formula: "a * x + b",
  domain: { label: "x", unit: "1", min: -1, max: 1, step: 1 },
  output: { label: "y", unit: "1", precision: 2 },
  parameters: [
    { name: "a", label: "Inclinação", unit: "1", min: 0, max: 4, step: 1, value: 2 },
    { name: "b", label: "Intercepto", unit: "1", min: -2, max: 4, step: 1, value: 1 },
  ],
  steps: ["Multiplique x pelo valor da inclinação.", "Some o intercepto ao resultado."],
};
const cuboid = {
  shape: "cuboid",
  description: "Explore as faces de um sólido retangular.",
  dimensions: ["width", "height", "depth"].map((name, i) => ({
    name,
    label: ["Largura", "Altura", "Profundidade"][i],
    unit: "cm",
    min: 1,
    max: 8,
    step: 1,
    value: i + 2,
  })),
  camera: { yaw: 30, pitch: 20 },
  points: [{ face: "top", label: "Face superior" }],
};
const note = before
  ? {
      type: "note",
      text: solid
        ? "Explore as faces de um sólido retangular.\n2 × 3 × 4 cm → 24 cm³"
        : "A inclinação determina quanto y muda quando x aumenta.\ny = a * x + b\nx → y: (-1; -1) (0; 1) (1; 3)",
    }
  : solid
    ? { type: "note", solid: cuboid }
    : { type: "note", science };
const count = Number(url.searchParams.get("count") ?? "1");
for (let i = 0; i < count; i++) {
  const artifact = await api.artifacts.create(ORG_ID, {
    title: solid ? "Volume de um sólido" : "A equação da reta",
    channelId: ENG_ID,
    content: { kind: "block", spec: { parts: [note] } },
  });
  state.messages.push({
    id: `visual-${i}`,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: solid ? "Compare as faces e confira o volume." : "Mude os coeficientes e acompanhe o resultado.",
    mentionedAgentIds: [],
    agentRunId: `run-${i}`,
    meta: { artifacts: [{ id: artifact.id, version: 1 }] },
    createdAt: "2026-12-15T10:00:00Z",
  });
}
const queryClient = createQueryClient({ onUnauthorized() {} });
const services = {
  api,
  queryClient,
  auth: createFakeAuth().auth,
  createSocket: fakeSockets().factory,
  toasts: createToastStore(),
  i18n: createI18n("pt-BR"),
};
const router = createRouter({
  routeTree,
  history: createMemoryHistory({ initialEntries: [`/org/${ORG_ID}/c/${ENG_ID}`] }),
  context: { queryClient, api },
});
const root = document.querySelector("#root");
if (!root) throw new Error("Evidence root is missing");
createRoot(root).render(
  <AppProviders services={services}>
    <RouterProvider router={router} />
  </AppProviders>,
);
