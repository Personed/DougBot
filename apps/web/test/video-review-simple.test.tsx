import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, VideoReview } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * The video review's simple view (docs/adr/doug-0012-editor-delivery.md, addendum 2026-11-27): Aprovar and Pedir
 * mudanças, one box for what changes, the editor's tools behind Ferramentas or Modo Dev.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const REVIEW_ID = "21111111-2222-4333-8444-555555555555";
const note = (n: Partial<VideoReview["notes"][number]>): VideoReview["notes"][number] => ({
  id: crypto.randomUUID(),
  version: 1,
  atMs: null,
  endMs: null,
  page: null,
  kind: null,
  x: null,
  y: null,
  body: "",
  attachments: [],
  voice: false,
  author: { id: "u1", name: "Ana" },
  sent: false,
  createdAt: new Date().toISOString(),
  ...n,
});
const version = (n: number): VideoReview["versions"][number] => ({
  version: n,
  artifactId: `v${n}`,
  note: "",
  light: true,
  pages: [],
  source: false,
  editedBy: null,
  createdAt: "",
});
const review = (over: Partial<VideoReview> = {}): VideoReview => ({
  id: REVIEW_ID,
  medium: "video",
  title: "Reels Café Aurora",
  client: "Café Aurora",
  status: "in_review",
  version: 1,
  artifactId: "v1",
  cover: null,
  agent: { id: "agent-1", name: "Rosa", handle: "rosa" },
  channelId: ENG_ID,
  threadId: null,
  openNotes: 0,
  updatedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  brief: "Reels de 30 s.",
  links: [],
  versions: [version(1)],
  notes: [],
  decidedBy: null,
  decidedAt: null,
  ...over,
});

const go = async (r: VideoReview, advanced = false) => {
  const api = createFakeApi(withChatPrefs(seedState(), advanced ? { advanced: true } : {})) as ApiClient;
  const calls: string[] = [];
  api.videoReviews = {
    list: async () => ({ reviews: [r] }),
    get: async () => r,
    videoUrl: () => "",
    pageUrl: () => "",
    source: async () => "",
    saveDesign: async () => r,
    addNote: async (_o, _r, input) => {
      calls.push(`note:${input.atMs}:${input.body}`);
      return note({ body: input.body, atMs: input.atMs ?? null });
    },
    addVoiceNote: async () => note({ voice: true }),
    deleteNote: async () => {},
    decide: async (_o, _r, input) => {
      calls.push(`decide:${input.decision}${input.message ? `:${input.message}` : ""}`);
      return r;
    },
  };
  await renderApp(`/org/${ORG_ID}/review/${REVIEW_ID}`, { api });
  await settle(10);
  return { calls, main: screen().getByRole("main") };
};

test("at rest the client sees two actions and the hint, with no editor's tools", async () => {
  const { main } = await go(review());
  const m = within(main);
  expect(m.getByRole("button", { name: "Aprovar" })).toBeTruthy();
  expect(m.getByRole("button", { name: "Pedir mudanças" })).toBeTruthy();
  expect(m.getByText("Toque no vídeo onde quer uma mudança")).toBeTruthy();
  // Frames, speed, HD and the keys' line wait behind Ferramentas.
  expect(m.queryByRole("button", { name: "Voltar um quadro" })).toBeNull();
  expect(m.queryByRole("radiogroup", { name: "Velocidade" })).toBeNull();
  expect(m.queryByRole("button", { name: "HD" })).toBeNull();
  expect(main.querySelector(".vr-keys")).toBeNull();
  // No old cards: one place for what changes.
  expect(m.queryByText("Sobre o vídeo todo")).toBeNull();
  expect(m.queryByRole("button", { name: "Falar o que muda" })).toBeNull();

  await act(async () => fireEvent.click(m.getByRole("button", { name: "Ferramentas" })));
  await settle(2);
  expect(m.getByRole("button", { name: "Voltar um quadro" })).toBeTruthy();
  expect(m.getByRole("button", { name: "HD" })).toBeTruthy();
  expect(main.querySelector(".vr-keys")).toBeTruthy();
});

test("Modo Dev shows the tools without the toggle", async () => {
  const { main } = await go(review(), true);
  const m = within(main);
  expect(m.getByRole("button", { name: "Voltar um quadro" })).toBeTruthy();
  expect(m.queryByRole("button", { name: "Ferramentas" })).toBeNull();
});

test("Pedir mudanças opens one box; sending keeps what it says and asks for the changes", async () => {
  const { main, calls } = await go(review());
  const m = within(main);
  await act(async () => fireEvent.click(m.getByRole("button", { name: "Pedir mudanças" })));
  await settle(2);
  const box = within(m.getByRole("region", { name: "O que muda?" }));
  expect(box.getByText("No vídeo todo")).toBeTruthy();
  expect(box.getByRole("button", { name: "Falar" })).toBeTruthy();
  expect(box.getByRole("button", { name: "Foto ou vídeo" })).toBeTruthy();
  // While the box is open the two actions step aside.
  expect(m.queryByRole("button", { name: "Aprovar" })).toBeNull();
  fireEvent.change(box.getByRole("textbox", { name: "O que muda?" }), { target: { value: "música mais calma" } });
  await act(async () => fireEvent.click(box.getByRole("button", { name: "Enviar mudanças" })));
  await settle(4);
  expect(calls).toEqual(["note:null:música mais calma", "decide:changes"]);
});

test("a tap on the picture opens the box at that second, the microphone ready but off; Esc closes it", async () => {
  const { main } = await go(review());
  const m = within(main);
  const picture = main.querySelector(".vr-picture") as HTMLElement;
  const video = main.querySelector("video") as HTMLVideoElement;
  Object.defineProperty(video, "currentTime", { configurable: true, value: 12.4, writable: true });
  await act(async () => fireEvent.click(picture, { clientX: 5, clientY: 5 }));
  await settle(2);
  const region = m.getByRole("region", { name: "O que muda?" });
  expect(within(region).getByText("Em 0:12.4")).toBeTruthy();
  // One tap starts it: nothing records before.
  expect(within(region).getByRole("button", { name: "Falar" })).toBeTruthy();
  expect(main.querySelector(".vr-rec")).toBeNull();
  expect(m.queryByText("Toque no vídeo onde quer uma mudança")).toBeNull();
  await act(async () =>
    fireEvent.keyDown(within(region).getByRole("textbox", { name: "O que muda?" }), { key: "Escape" }),
  );
  await settle(2);
  expect(m.queryByRole("region", { name: "O que muda?" })).toBeNull();
  expect(m.getByRole("button", { name: "Pedir mudanças" })).toBeTruthy();
});

test("notes already made stay listed, and sending with an empty box sends them", async () => {
  const { main, calls } = await go(review({ notes: [note({ atMs: 3000, body: "logo maior" })] }));
  const m = within(main);
  expect(m.getByText("logo maior")).toBeTruthy();
  expect(m.queryByText("Toque no vídeo onde quer uma mudança")).toBeNull();
  await act(async () => fireEvent.click(m.getByRole("button", { name: "Pedir mudanças" })));
  await settle(2);
  await act(async () => fireEvent.click(m.getByRole("button", { name: "Enviar mudanças" })));
  await settle(4);
  expect(calls).toEqual(["decide:changes"]);
});

test("only the current version shows, the previous one a quiet click away", async () => {
  const { main } = await go(review({ version: 2, versions: [version(1), version(2)] }));
  const m = within(main);
  expect(m.queryByRole("radiogroup", { name: "Versão" })).toBeNull();
  expect(m.getByText("V2")).toBeTruthy();
  await act(async () => fireEvent.click(m.getByRole("button", { name: "Ver versão anterior" })));
  await settle(2);
  expect(m.getByText("V1")).toBeTruthy();
  // An older version takes no decision.
  expect(m.queryByRole("button", { name: "Aprovar" })).toBeNull();
  await act(async () => fireEvent.click(m.getByRole("button", { name: "Voltar à versão atual" })));
  await settle(2);
  expect(m.getByRole("button", { name: "Aprovar" })).toBeTruthy();
});
