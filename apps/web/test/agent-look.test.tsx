import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { ACCESSORIES, AGENT_ACCESSORIES, Avatar, normalizeAppearance, PIXEL_ART, randomAppearance } from "@talos/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedDm, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));

describe("accessories: pixel art from the agent engine", () => {
  test("every accessory the app offers is drawn by the engine; glasses are gone", () => {
    for (const a of AGENT_ACCESSORIES) if (a !== "none") expect(ACCESSORIES[a]).toBeTruthy();
    expect(AGENT_ACCESSORIES).not.toContain("glasses" as never);
    expect(normalizeAppearance({ accessory: "glasses" }).accessory).toBeUndefined();
    expect(normalizeAppearance({ accessory: "antenna" }).accessory).toBe("antenna");
  });
});

describe("the agent's look", () => {
  test("only known values; random differs from the current look", () => {
    expect(normalizeAppearance({ color: "rose", eyes: "laser", accessory: "crown", extra: 1 })).toEqual({
      color: "rose",
      eyes: undefined,
      accessory: "crown",
    });
    expect(normalizeAppearance(null)).toEqual({ color: undefined, eyes: undefined, accessory: undefined });
    let i = 0;
    const seq = [0, 0, 0, 0.5, 0.5, 0.5];
    const r = randomAppearance({ color: "sky", eyes: "round", accessory: "none" }, () => seq[i++ % seq.length] ?? 0);
    expect(r).not.toEqual({ color: "sky", eyes: "round", accessory: "none" });
  });

  test("the avatar draws color, eyes and the accessory, and keeps its live state", () => {
    const { container } = render(
      <Avatar
        kind="agent"
        name="Theo"
        size="sm"
        state="thinking"
        appearance={{ color: "rose", eyes: "happy", accessory: "crown" }}
      />,
    );
    const a = container.querySelector(".ac-avatar") as HTMLElement;
    expect(a.className).toContain("ac-avatar--thinking");
    if (!PIXEL_ART) {
      // TALOS (IDENTIDADE.md §7): the agent is its bot, drawn by code; with no shape picked it comes from its trade.
      expect(a.querySelector(".ac-bot")).not.toBeNull();
      return;
    }
    expect(a.getAttribute("data-eyes")).toBe("happy");
    // Each agent now draws as its own bot face, in its color (`--bot-cor`), not on the old canvas.
    expect(a.style.getPropertyValue("--bot-cor")).toBeTruthy();
    expect(a.getAttribute("data-accessory")).toBe("crown");
    // The engine draws the agent on its canvas.
    expect(a.querySelector("canvas.ac-avatar__canvas")).not.toBeNull();
  });

  test("Configurações: the bot's picker (shape, color, eyes, accessory) and a photo (Enviar foto, Usar avatar do TALOS)", async () => {
    const state = seedState();
    seedDm(state, { type: "agent", id: ADA_ID });
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings`, { api: createFakeApi(state) });
    await settle(8);
    // The bot draws what is picked (shape, color, eyes, accessory), and a photo can stand in for it.
    for (const group of ["Formato", "Cor", "Olhos"]) expect(screen().getByRole("group", { name: group })).toBeTruthy();
    const block = document.querySelector(".agent-photo") as HTMLElement;
    expect(block).not.toBeNull();
    expect(within(block).getByRole("button", { name: /Enviar foto/ })).toBeTruthy();
    // No photo yet: going back to the bot has nothing to undo.
    expect((within(block).getByRole("button", { name: /Usar avatar do TALOS/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(block.querySelector(".ac-avatar--bot .ac-boop")).not.toBeNull();
  });

  test("Configurações: editing BoopFace head shape on a regular agent enables Save and persists appearance.boop", async () => {
    const state = seedState();
    seedDm(state, { type: "agent", id: ADA_ID });
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings`, { api: createFakeApi(state) });
    await settle(8);
    const shapeGroup = screen().getByRole("group", { name: "Formato" });
    await click(within(shapeGroup).getByRole("button", { name: "Gato" }));
    await settle(4);
    const saveBar = screen().getByRole("region", { name: "Alterações não salvas" });
    await click(within(saveBar).getByRole("button", { name: /^Salvar/ }));
    await settle(6);
    const call = state.calls.find((c) => c.method === "agents.update");
    expect(call?.args[2]).toMatchObject({ appearance: { boop: { headShape: "cat" } } });
    expect(
      (state.agents.find((a) => a.id === ADA_ID)?.appearance as { boop?: { headShape?: string } })?.boop?.headShape,
    ).toBe("cat");
  });
});

describe("the agent's name and role", () => {
  const key = async (el: Element, k: string) => {
    await act(async () => {
      fireEvent.keyDown(el, { key: k });
      fireEvent.keyUp(el, { key: k });
    });
    await act(() => new Promise((r) => setTimeout(r, 0)));
  };

  test("Mais ações → Editar nome e função: edited in Configurações, saved together; the @handle follows", async () => {
    const state = seedState();
    // The full page (`?tab=`): the agent's address alone is its lean front (ADR doug-0017).
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=overview`, { api: createFakeApi(state) });
    await settle(8);
    const trigger = screen().getAllByRole("button", { name: "Mais ações" })[0] as HTMLElement;
    trigger.focus();
    await key(trigger, "Enter");
    // The name and role edit in Configurações, saved together.
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Editar nome e função" }));
    await settle(6);
    expect(document.body.textContent).toContain("É como todo mundo vê o agente. O @ acompanha o nome.");
    // The menu's item leaves the name's field open, ready to type.
    const name = screen().getByLabelText("Nome") as HTMLInputElement;
    await act(async () => fireEvent.change(name, { target: { value: "Ada Lovelace" } }));
    await act(async () => fireEvent.keyDown(name, { key: "Enter" }));
    await click(screen().getByRole("button", { name: /^Editar função/ }));
    const role = screen().getByRole("combobox", { name: "Função" });
    await act(async () => fireEvent.change(role, { target: { value: "Tech lead" } }));
    await act(async () => fireEvent.keyDown(role, { key: "Enter" }));
    // The page title follows the draft.
    expect(screen().getByRole("heading", { level: 1 }).textContent).toBe("Ada Lovelace");
    await click(
      within(screen().getByRole("region", { name: "Alterações não salvas" })).getByRole("button", { name: /^Salvar/ }),
    );
    await settle(6);
    const call = state.calls.find((c) => c.method === "agents.update");
    expect(call?.args[2]).toEqual({ name: "Ada Lovelace", handle: "adalovelace", role: "Tech lead" });
    expect(state.agents.find((a) => a.id === ADA_ID)?.handle).toBe("adalovelace");
  });
});
