import { afterEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { join } from "node:path";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { declarations } from "./built-css";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

const state = () => {
  const s = seedState();
  s.approvals = s.approvals.filter((a) => a.id === "ap-deploy");
  return s;
};
const slide = async () => {
  const s = state();
  await renderApp(`/org/${ORG_ID}/approvals`, { api: createFakeApi(s) });
  await settle(8);
  const slider = document.querySelector<HTMLElement>('.ac-slide[data-approve="ap-deploy"]') as HTMLElement;
  slider.setPointerCapture = () => {};
  return { s, slider, capture: spyOn(slider, "setPointerCapture") };
};
const decided = (s: ReturnType<typeof state>) => s.approvals.some((a) => a.status !== "pending");

test("sliding to the end approves once, keeps label intact, and pointerLeave keeps capture active", async () => {
  const { s, slider, capture } = await slide();
  const label = slider.textContent;
  await act(async () => fireEvent.pointerDown(slider, { button: 0, pointerId: 7, clientX: 0 }));
  expect(capture).toHaveBeenCalledWith(7);
  expect(slider.classList.contains("is-dragging")).toBe(true);
  expect(slider.textContent).toBe(label);
  await act(async () => fireEvent.pointerMove(slider, { pointerId: 7, clientX: 145 }));
  await act(async () => fireEvent.pointerLeave(slider, { pointerId: 7 }));
  expect(slider.classList.contains("is-dragging")).toBe(true);
  await act(async () => fireEvent.pointerUp(slider, { pointerId: 7, clientX: 145 }));
  await settle(4);
  expect(decided(s)).toBe(true);
});

test("let go early or click without sliding: nothing is approved and the toast explains", async () => {
  const { s, slider } = await slide();
  await act(async () => fireEvent.pointerDown(slider, { button: 0, pointerId: 7, clientX: 0 }));
  await act(async () => fireEvent.pointerMove(slider, { pointerId: 7, clientX: 40 }));
  await act(async () => fireEvent.pointerUp(slider, { pointerId: 7, clientX: 40 }));
  await act(async () => fireEvent.click(slider, { detail: 1 }));
  expect(slider.classList.contains("is-dragging")).toBe(false);
  await settle(4);
  expect(decided(s)).toBe(false);
  expect(document.querySelector(".ac-toast")?.textContent).toContain("Deslize até o fim");
});

test("a failed slide resets cleanly so the next plain click explains and retry still works", async () => {
  const api = createFakeApi(state());
  let shouldFail = true;
  const origApprove = api.approvals.approve;
  api.approvals.approve = (id, body) => (shouldFail ? Promise.reject(new Error("offline")) : origApprove(id, body));
  await renderApp(`/org/${ORG_ID}/approvals`, { api });
  await settle(8);
  const slider = document.querySelector<HTMLElement>('.ac-slide[data-approve="ap-deploy"]') as HTMLElement;
  slider.setPointerCapture = () => {};
  await act(async () => fireEvent.pointerDown(slider, { button: 0, pointerId: 7, clientX: 0 }));
  await act(async () => fireEvent.pointerMove(slider, { pointerId: 7, clientX: 145 }));
  await act(async () => fireEvent.pointerUp(slider, { pointerId: 7, clientX: 145 }));
  await settle(4);
  await act(async () => new Promise((r) => setTimeout(r, 15)));
  await act(async () => fireEvent.click(slider, { detail: 1 }));
  expect(document.querySelector(".ac-toasts")?.textContent).toContain("Deslize até o fim");

  shouldFail = false;
  await act(async () => fireEvent.keyDown(slider, { key: "Enter" }));
  await settle(4);
  expect(document.querySelector('[data-approve="ap-deploy"]')).toBeNull();
});

test("the browser takes the press away (a scroll, a lost capture): the slide aborts", async () => {
  const { s, slider } = await slide();
  await act(async () => fireEvent.pointerDown(slider, { button: 0, pointerId: 7, clientX: 0 }));
  await act(async () => fireEvent.pointerMove(slider, { pointerId: 7, clientX: 145 }));
  await act(async () => fireEvent.lostPointerCapture(slider, { pointerId: 7 }));
  await settle(4);
  expect(decided(s)).toBe(false);
});

test("keyboard Enter confirms the high-risk approval", async () => {
  const { s, slider } = await slide();
  await act(async () => fireEvent.keyDown(slider, { key: "Enter" }));
  await settle(4);
  expect(decided(s)).toBe(true);
});

test("sliding selects no text and a finger drag isn't taken for a scroll", async () => {
  const css = await Bun.file(join(import.meta.dir, "../../../packages/ui/src/styles/components.css")).text();
  expect(declarations(css, ".ac-slide")).toEqual(
    expect.arrayContaining([
      ["user-select", "none"],
      ["touch-action", "none"],
    ]),
  );
});

test("confirming one approval resets the next slider cleanly and mixed batches keep approve tone", async () => {
  const s = seedState();
  const baseDeploy = s.approvals.find((a) => a.id === "ap-deploy");
  const baseMerge = s.approvals.find((a) => a.id === "ap-merge");
  if (!baseDeploy || !baseMerge) throw new Error("expected seed approvals");
  const now = Date.now();
  s.approvals = [
    {
      ...baseDeploy,
      runId: "run-batch",
      threadId: "m-1",
      messageId: "msg-batch",
      createdAt: new Date(now - 30 * 60_000).toISOString(),
      expiresAt: new Date(now + 20 * 60_000).toISOString(),
    },
    {
      ...baseDeploy,
      id: "ap-delete",
      tool: "github_delete_branch",
      scope: "git:delete",
      title: "Apagar branches antigas",
      detail: "git.delete_branch · legacy",
      runId: "run-batch",
      threadId: "m-1",
      messageId: "msg-batch",
      createdAt: new Date(now - 20 * 60_000).toISOString(),
      expiresAt: new Date(now + 40 * 60_000).toISOString(),
    },
    {
      ...baseMerge,
      agentId: baseDeploy.agentId,
      channelId: baseDeploy.channelId,
      runId: "run-batch",
      threadId: "m-1",
      messageId: "msg-batch",
      createdAt: new Date(now - 10 * 60_000).toISOString(),
      expiresAt: new Date(now + 60 * 60_000).toISOString(),
    },
  ];

  await renderApp(`/org/${ORG_ID}/approvals?open=ap-deploy`, { api: createFakeApi(s) });
  await settle(8);

  const batchBefore = document.querySelector<HTMLElement>('.ac-slide[data-approve^="all-"]') as HTMLElement;
  expect(batchBefore.classList.contains("ac-slide--approve")).toBe(true);
  expect(batchBefore.classList.contains("ac-slide--danger")).toBe(false);

  const deploySlider = document.querySelector<HTMLElement>(
    '.ap-review .ac-slide[data-approve="ap-deploy"]',
  ) as HTMLElement;
  await act(async () => fireEvent.keyDown(deploySlider, { key: "Enter" }));
  await settle(8);

  const nextSlider = document.querySelector<HTMLElement>(
    '.ap-review .ac-slide[data-approve="ap-delete"]',
  ) as HTMLElement;
  expect(nextSlider).not.toBeNull();
  expect(nextSlider.getAttribute("aria-valuenow")).toBe("0");
  expect(nextSlider.classList.contains("is-confirmed")).toBe(false);
  expect(nextSlider.classList.contains("ac-slide--danger")).toBe(true);

  // Mixed remaining batch (delete + merge) must stay approve tone rather than danger.
  const batchAfter = document.querySelector<HTMLElement>('.ac-slide[data-approve^="all-"]') as HTMLElement;
  expect(batchAfter.classList.contains("ac-slide--approve")).toBe(true);
  expect(batchAfter.classList.contains("ac-slide--danger")).toBe(false);
});
