import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, VideoReview } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * Revisão as the glass mock (docs/adr/doug-0055-redesign-vidro.md): the first piece waiting in front with its pins and
 * comments, Aprovar and Comentar no vídeo doing what the full page does, the rest one click away, the old list at
 * `?view=list`.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const VIDEO = "11111111-2222-4333-8444-555555555551";
const PIECE = "11111111-2222-4333-8444-555555555552";
const DONE = "11111111-2222-4333-8444-555555555553";
const note = (n: Partial<VideoReview["notes"][number]>): VideoReview["notes"][number] => ({
  id: crypto.randomUUID(),
  version: 3,
  atMs: null,
  endMs: null,
  page: null,
  kind: null,
  x: null,
  y: null,
  body: "",
  attachments: [],
  voice: false,
  author: { id: "u-walter", name: "Walter" },
  sent: false,
  createdAt: new Date().toISOString(),
  ...n,
});
const review = (over: Partial<VideoReview>): VideoReview => ({
  id: VIDEO,
  medium: "video",
  title: "Vista Mar",
  client: "Vento Sul",
  status: "in_review",
  version: 3,
  artifactId: "v3",
  cover: null,
  agent: { id: "agent-1", name: "SONY", handle: "sony" },
  channelId: ENG_ID,
  threadId: null,
  openNotes: 1,
  updatedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  brief: "",
  links: [],
  versions: [
    { version: 2, artifactId: "v2", note: "", light: false, pages: [], source: false, editedBy: null, createdAt: "" },
    { version: 3, artifactId: "v3", note: "", light: false, pages: [], source: false, editedBy: null, createdAt: "" },
  ],
  notes: [
    note({ atMs: 31_000, body: "Trocar a música", author: { id: "c1", name: "Cliente" }, fromClient: true }),
    note({ version: 2, atMs: 11_000, body: "Logo maior no começo", sent: true }),
  ],
  decidedBy: null,
  decidedAt: null,
  ...over,
});

const go = async (path = `/org/${ORG_ID}/review`) => {
  const first = review({});
  const reviews = [
    first,
    review({ id: PIECE, medium: "design", title: "Carrossel Aurora", cover: "p1", notes: [], version: 1 }),
    review({ id: DONE, title: "Teaser antigo", status: "approved", notes: [] }),
  ];
  const api = createFakeApi(seedState()) as ApiClient;
  const calls: string[] = [];
  api.videoReviews = {
    list: async () => ({ reviews }),
    get: async (_o, id) => reviews.find((r) => r.id === id) ?? first,
    videoUrl: (_o, id, v) => `/video/${id}/${v}`,
    addNote: async (_o, id, input) => {
      calls.push(`note:${id}:${input.version}:${input.atMs}:${input.body}`);
      return note({ body: input.body, atMs: input.atMs });
    },
    addVoiceNote: async () => note({}),
    deleteNote: async () => {},
    decide: async (_o, id, input) => {
      calls.push(`decide:${id}:${input.decision}`);
      return first;
    },
  };
  const app = await renderApp(path, { api });
  await settle(10);
  return { calls, router: app.router, main: screen().getByRole("main") };
};

test("opens on the first piece waiting: its player, pins at the comments' seconds and the comments", async () => {
  const { main } = await go();
  expect(within(main).getByRole("button", { name: "Para ver · 2" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(main).getByText("Vista Mar · versão 3")).toBeTruthy();
  expect(main.querySelector("video")?.getAttribute("src")).toBe(`/video/${VIDEO}/3`);
  // The last version's note the agent answered, then this version's, in the video's order, numbered as their pins.
  expect(within(main).getByRole("button", { name: "Comentário 1 em 0:11" })).toBeTruthy();
  expect(within(main).getByRole("button", { name: "Comentário 2 em 0:31" })).toBeTruthy();
  expect(within(main).getByText("Logo maior no começo")).toBeTruthy();
  expect(within(main).getByText("Você · resolvido pelo Sony ✓")).toBeTruthy();
  expect(within(main).getByText("Cliente · pelo portal")).toBeTruthy();
  // The other piece waiting is one click away; the approved one is under its own chip.
  const side = within(main).getByRole("complementary", { name: "Também para ver" });
  expect(within(side).getByText("Carrossel Aurora")).toBeTruthy();
  expect(within(main).queryByText("Teaser antigo")).toBeNull();
});

test("Aprovar decides it as the full page does", async () => {
  const { main, calls } = await go();
  await act(async () => fireEvent.click(within(main).getByRole("button", { name: "Aprovar" })));
  await settle(4);
  expect(calls).toContain(`decide:${VIDEO}:approve`);
});

test("Comentar no vídeo writes a comment at the paused second; Pedir ajustes sends this version's", async () => {
  const { main, calls } = await go();
  await act(async () => fireEvent.click(within(main).getByRole("button", { name: "Comentar no vídeo" })));
  await settle(3);
  fireEvent.change(within(main).getByPlaceholderText("O que muda aqui?"), { target: { value: "Cortar antes" } });
  await act(async () => fireEvent.click(within(main).getByRole("button", { name: "Salvar" })));
  await settle(4);
  expect(calls).toContain(`note:${VIDEO}:3:0:Cortar antes`);
  await act(async () => fireEvent.click(within(main).getByRole("button", { name: "Pedir ajustes · 1" })));
  await settle(4);
  expect(calls).toContain(`decide:${VIDEO}:changes`);
});

test("a piece from the side comes to the front; the chips filter; Todos opens the full list", async () => {
  const { main, router } = await go();
  await act(async () => fireEvent.click(within(main).getByRole("button", { name: /Carrossel Aurora/ })));
  await settle(6);
  expect(within(main).getByText("Carrossel Aurora · versão 1")).toBeTruthy();
  expect(within(main).getByRole("link", { name: "Ver a peça" }).getAttribute("href")).toBe(
    `/org/${ORG_ID}/review/${PIECE}`,
  );
  await act(async () => fireEvent.click(within(main).getByRole("button", { name: "Aprovados" })));
  await settle(6);
  expect(within(main).getByText("Teaser antigo · versão 3")).toBeTruthy();
  expect(within(main).queryByRole("button", { name: "Aprovar" })).toBeNull();
  await act(async () => fireEvent.click(within(main).getByRole("link", { name: "Todos" })));
  await settle(6);
  expect(router.state.location.search).toMatchObject({ view: "list" });
  const list = screen().getByRole("main");
  expect(within(list).getByRole("link", { name: /Vista Mar/ })).toBeTruthy();
  expect(within(list).getByRole("link", { name: "Voltar à Revisão" })).toBeTruthy();
});

test("a review's own address still opens the full page", async () => {
  const { main } = await go(`/org/${ORG_ID}/review/${VIDEO}`);
  expect(within(main).getByRole("heading", { name: "Vista Mar" })).toBeTruthy();
  expect(within(main).getByRole("button", { name: "Pedir mudanças" })).toBeTruthy();
});
