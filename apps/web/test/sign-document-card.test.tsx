import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Message } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ATLAS_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// happy-dom draws nothing: a 2d context that takes every call, and a PNG the server would read.
const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
const kept = { getContext: proto.getContext, toDataURL: proto.toDataURL, Path2D: globalThis.Path2D };
beforeAll(() => {
  const ctx = new Proxy({}, { get: () => () => {}, set: () => true });
  proto.getContext = () => ctx;
  proto.toDataURL = () => "data:image/png;base64,iVBORw0KGgo=";
  (globalThis as { Path2D: unknown }).Path2D = function Path2D() {
    return new Proxy({}, { get: () => () => {} });
  };
});
afterAll(() => {
  proto.getContext = kept.getContext;
  proto.toDataURL = kept.toDataURL;
  (globalThis as { Path2D: unknown }).Path2D = kept.Path2D;
});
afterEach(() => cleanup());

type State = ReturnType<typeof seedState>;

/** Atlas's Sign card in #eng (`meta.actionCard`), as `request_signature` posts it. */
const card = (forUserId: string, request: Record<string, unknown> = {}): Message => ({
  id: "m-sign",
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ATLAS_ID },
  body: "Sign Contrato: server text",
  mentionedAgentIds: [],
  agentRunId: "r-sign",
  meta: {
    bodyCode: "action_sign_document",
    actionCard: {
      kind: "sign_document",
      forUserId,
      params: {
        why: "O contrato está pronto, falta a sua assinatura.",
        request: {
          id: "sig-1",
          agentId: ATLAS_ID,
          runId: "r-sign",
          state: "waiting",
          file: { id: "f-contrato", kind: "pdf", title: "Contrato.pdf" },
          until: new Date(Date.now() + 3_600_000).toISOString(),
          ...request,
        },
      },
    },
  },
  createdAt: NOW.toISOString(),
});

const open = async (state: State) => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(5);
};
const click = async (el: HTMLElement, rounds = 6) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
const cardRow = () =>
  screen()
    .getAllByRole("article")
    .find((a) => a.querySelector(".rq-open, .rq-done")?.textContent?.includes("Contrato.pdf")) as HTMLElement;

describe("an agent's Sign card (docs/adr/doug-0171-draw-to-sign.md)", () => {
  test("Assinar opens the white box; Enviar waits for a real stroke; sent, the card opens the signed PDF", async () => {
    const state = seedState();
    state.messages.push(card("u-walter"));
    await open(state);
    const row = cardRow();
    expect(row.textContent).toContain("Assinar Contrato.pdf");
    expect(row.textContent).toContain("O contrato está pronto, falta a sua assinatura.");
    expect(row.textContent).not.toContain("server text");
    await click(within(row).getByRole("button", { name: "Assinar" }));
    const box = screen().getByRole("dialog", { name: "Assinar Contrato.pdf" });
    const send = within(box).getByRole("button", { name: "Assinar e enviar" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    const pad = within(box).getByRole("img", { name: "Caixa de assinatura" });
    // A tap is no signature.
    await act(async () => {
      fireEvent.pointerDown(pad, { clientX: 20, clientY: 20, pointerId: 1, button: 0 });
      fireEvent.pointerUp(pad, { pointerId: 1 });
    });
    expect(send.disabled).toBe(true);
    await act(async () => {
      fireEvent.pointerDown(pad, { clientX: 20, clientY: 60, pointerId: 1, button: 0 });
      for (let x = 30; x <= 160; x += 10)
        fireEvent.pointerMove(pad, { clientX: x, clientY: 60 + (x % 20), pointerId: 1 });
      fireEvent.pointerUp(pad, { pointerId: 1 });
    });
    expect(send.disabled).toBe(false);
    await click(send);
    expect(state.calls.some((c) => c.method === "signatures.sign" && c.args[1] === "sig-1" && c.args[2] === true)).toBe(
      true,
    );
    expect(screen().queryByRole("dialog", { name: "Assinar Contrato.pdf" })).toBeNull();
    const done = cardRow();
    expect(done.textContent).toContain("Assinado");
    expect(within(done).getByRole("button", { name: "Abrir" })).toBeTruthy();
  });

  test("Não assinar answers no; someone else's card reads whose signature it waits on, with no buttons", async () => {
    const state = seedState();
    state.messages.push(card("u-walter"));
    await open(state);
    await click(within(cardRow()).getByRole("button", { name: "Não assinar" }));
    expect(state.calls.some((c) => c.method === "signatures.decline")).toBe(true);
    expect(cardRow().textContent).toContain("Não assinado: Contrato.pdf");
    cleanup();

    const other = seedState();
    other.messages.push(card("u-joao"));
    await open(other);
    const row = cardRow();
    expect(row.textContent).toContain("Esperando João assinar");
    expect(within(row).queryByRole("button", { name: "Assinar" })).toBeNull();
  });

  test("its time passed: one quiet line, nothing to press", async () => {
    const state = seedState();
    state.messages.push(card("u-walter", { until: new Date(Date.now() - 1000).toISOString() }));
    await open(state);
    const row = cardRow();
    expect(row.textContent).toContain("Parou de esperar a assinatura de Contrato.pdf");
    expect(within(row).queryByRole("button", { name: "Assinar" })).toBeNull();
  });
});
