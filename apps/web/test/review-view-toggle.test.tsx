import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, VideoReviewSummary } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* The review list, as a list or as big icons (like Finder); the choice is kept for next time. */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const summary = (): VideoReviewSummary =>
  ({
    id: "21111111-2222-4333-8444-555555555555",
    medium: "design",
    title: "Carrossel de dezembro",
    client: "Café Aurora",
    status: "in_review",
    version: 1,
    cover: null,
    agent: { id: "agent-1", name: "Rosa", handle: "rosa" },
    channelId: ENG_ID,
    openNotes: 0,
    updatedAt: new Date().toISOString(),
  }) as unknown as VideoReviewSummary;

const go = async () => {
  const api = createFakeApi(seedState()) as ApiClient;
  api.videoReviews = { ...api.videoReviews, list: async () => ({ reviews: [summary()] }) } as ApiClient["videoReviews"];
  await renderApp(`/org/${ORG_ID}/review?view=list`, { api });
  await settle(10);
  return screen().getByRole("main");
};

test("the review list switches between list and big icons and remembers it", async () => {
  const main = await go();
  const m = within(main);
  expect(main.querySelector(".vr-list--icons")).toBeNull();
  await act(async () => fireEvent.click(m.getByRole("radio", { name: "Em ícones" })));
  await settle(2);
  expect(main.querySelector(".vr-list--icons")).toBeTruthy();
  expect(main.querySelector(".vr-row--icon")).toBeTruthy();
  expect(localStorage.getItem("talos.review.view")).toBe("icons");
  await act(async () => fireEvent.click(m.getByRole("radio", { name: "Em lista" })));
  await settle(2);
  expect(main.querySelector(".vr-list--icons")).toBeNull();
  expect(localStorage.getItem("talos.review.view")).toBe("list");
});
