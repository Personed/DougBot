import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, VideoReview } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * A design piece in a conversation is the Instagram post it becomes: wherever its review's link is posted (the designer,
 * a group, another agent passing it on), the client's profile, the slides to swipe and the caption, then Aprovar and
 * Pedir ajuste, which opens it in Revisão.
 */

afterEach(() => {
  cleanup();
  try {
    localStorage.clear();
  } catch {}
});

const PIECE = "11111111-2222-4333-8444-555555555552";

const piece = (over: Partial<VideoReview> = {}): VideoReview => ({
  id: PIECE,
  medium: "design",
  title: "Carrossel Norte",
  client: "",
  status: "in_review",
  version: 2,
  artifactId: "page-v2",
  cover: "s1",
  coverVersion: 2,
  pageCount: 3,
  account: { name: "Norte Capital", handle: "nortecapital" },
  agent: { id: "agent-rosa", name: "Rosa", handle: "rosa" },
  channelId: ENG_ID,
  threadId: null,
  openNotes: 0,
  updatedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  portal: { client: "norte", afterApprove: "portal", caption: "Quem segue comprando casa nos EUA com juro alto?" },
  brief: "",
  links: [],
  versions: [],
  notes: [],
  decidedBy: null,
  decidedAt: null,
  ...over,
});

const open = async (review: VideoReview) => {
  const state = seedState();
  // Another agent passing on what the designer made: its message carries the review's link.
  const reply = state.messages.find((m) => m.id === "m-2");
  if (reply) {
    reply.author = { type: "agent", id: ADA_ID };
    reply.body = `A Rosa terminou o carrossel: /org/${ORG_ID}/review/${PIECE}`;
  }
  const api = createFakeApi(state) as ApiClient;
  const calls: string[] = [];
  api.videoReviews = {
    list: async () => ({ reviews: [review] }),
    get: async () => review,
    videoUrl: (_o, id, v) => `/video/${id}/${v}`,
    pageUrl: (_o, id, v, n, o) => `/pages/${id}/${v}/${n}?w=${o?.w ?? 0}`,
    pagesZipUrl: (_o, id, v) => `/pages/${id}/${v}.zip`,
    addNote: async () => {
      throw new Error("not here");
    },
    addVoiceNote: async () => {
      throw new Error("not here");
    },
    deleteNote: async () => {},
    decide: async (_o, id, input) => {
      calls.push(`decide:${id}:${input.decision}`);
      return review;
    },
  };
  const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(12);
  return { calls, router: app.router };
};

const post = (name: string) => screen().getByRole("region", { name: `Prévia do post no Instagram, ${name}` });

test("the piece shows as its post: the client's profile, every slide in order, the count and the caption", async () => {
  await open(piece());
  const p = post("Norte Capital");
  expect(within(p).getAllByText("nortecapital").length).toBeGreaterThan(0);
  const slides = [...p.querySelectorAll(".ig-slide img")].map((img) => img.getAttribute("src"));
  expect(slides).toEqual([1, 2, 3].map((n) => `/pages/${PIECE}/2/${n}?w=720`));
  expect(within(p).getByText("1/3")).toBeTruthy();
  expect(p.querySelectorAll(".ig-dots i")).toHaveLength(3);
  expect(within(p).getByText("Quem segue comprando casa nos EUA com juro alto?")).toBeTruthy();
  expect(within(p).getByRole("link", { name: "Baixar todas (.zip)" }).getAttribute("href")).toBe(
    `/pages/${PIECE}/2.zip`,
  );
});

test("a piece for nobody named is an Instagram user's post", async () => {
  await open(piece({ account: null, portal: null }));
  const p = post("Usuário do Instagram");
  expect(within(p).getAllByText("Usuário do Instagram").length).toBeGreaterThan(0);
});

test("Pedir ajuste opens the piece in Revisão; Aprovar decides it here", async () => {
  const { calls, router } = await open(piece());
  const p = post("Norte Capital");
  await act(async () => fireEvent.click(within(p).getByRole("button", { name: "Aprovar" })));
  await settle(4);
  expect(calls).toEqual([`decide:${PIECE}:approve`]);
  await act(async () => fireEvent.click(within(p).getByRole("button", { name: "Pedir ajuste" })));
  await settle(4);
  expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/review/${PIECE}`);
});

test("with notes not yet sent, Aprovar waits in Revisão: only Pedir ajuste here", async () => {
  await open(piece({ openNotes: 2 }));
  const p = post("Norte Capital");
  expect(within(p).queryByRole("button", { name: "Aprovar" })).toBeNull();
  expect(within(p).getByRole("button", { name: "Pedir ajuste" })).toBeTruthy();
  expect(within(p).getByText("V2 · 2 notas")).toBeTruthy();
});
