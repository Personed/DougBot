import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { CHROME_EXTENSION_URL } from "@/components/XReplies";
import { openConnected, service } from "./catalog";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** Replies on X that call TALOS (docs/adr/doug-0148-x-replies.md): the catalog's entry, its two steps, its row. */

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));

describe("Respostas no X", () => {
  test("how it works, the extension, then the X agent added and its conversation opened", async () => {
    const state = seedState({ connections: [] });
    const api = createFakeApi(state);
    const { router } = await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
    await settle(8);
    await click(screen().getByRole("button", { name: "Conectar um app" }));
    const catalog = screen().getByRole("dialog", { name: "Conectar um app" });
    await click(within(catalog).getByRole("button", { name: "Respostas no X" }));

    // The service: how it works in three steps, through the extension, and its button.
    const detail = service("Respostas no X");
    expect(detail.textContent).toContain("Como funciona");
    expect(detail.textContent).toContain("“@talosapp resume isso”");
    expect(detail.textContent).toContain("Nada do TALOS aparece no X.");
    expect(detail.textContent).toContain("Pela extensão do TALOS no Chrome");
    await click(within(detail).getByRole("button", { name: "Conectar Respostas no X" }));

    // Step 1: the Chrome extension, from the store.
    const one = screen().getByRole("dialog", { name: "Adicione o TALOS ao Chrome" });
    expect(one.querySelectorAll(".xr-steps li")).toHaveLength(3);
    const opened: string[] = [];
    const before = window.open;
    window.open = ((url: string) => {
      opened.push(url);
      return null;
    }) as typeof window.open;
    await click(within(one).getByRole("button", { name: "Baixar a extensão" }));
    window.open = before;
    expect(opened).toEqual([CHROME_EXTENSION_URL]);
    await click(within(one).getByRole("button", { name: "Próximo" }));

    // Step 2: the X agent, what it does, and that it never posts.
    const two = screen().getByRole("dialog", { name: "Adicione o agente X" });
    expect(two.textContent).toContain("Nunca posta no X: a resposta espera na conversa dele");
    await click(within(two).getByRole("button", { name: "Adicionar agente" }));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "orgs.setUpXReplies")).toHaveLength(1);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/agent-x`);
  });

  test("set up: a connected row with the agent, Abrir conversa and Desligar", async () => {
    const state = seedState({ connections: [] });
    state.xReplies = {
      agent: { id: "agent-x", name: "X", handle: "x-agent" },
      handles: ["talosapp"],
      canSetUp: true,
    };
    await renderApp(`/org/${ORG_ID}/settings/connectors`, { api: createFakeApi(state) });
    await settle(8);
    await openConnected();
    const row = [...document.querySelectorAll(".connected-row")].find((r) => r.textContent?.includes("Respostas no X"));
    expect(row?.textContent).toContain("X responde às respostas com @talosapp");
    await click(within(row as HTMLElement).getByRole("button", { name: "Desconectar Respostas no X" }));
    const manage = screen().getByRole("dialog", { name: "Respostas no X" });
    await click(within(manage).getByRole("button", { name: "Desligar" }));
    await settle(2);
    expect(state.calls.filter((c) => c.method === "orgs.turnOffXReplies")).toHaveLength(1);
  });
});
