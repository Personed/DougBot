import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ServerUpdate } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { updaterCommand } from "@/components/ServerUpdate";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// The sidebar's foot (docs/adr/doug-0063-update-from-the-app.md): Uso for everyone, and the installation owner's update
// while a newer TALOS is published.

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const OLD = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const NEW = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const available = (over: Partial<ServerUpdate> = {}): ServerUpdate => ({
  current: OLD,
  latest: NEW,
  available: true,
  behind: 2,
  changes: ["Celular: Editar antes abre uma tela do app", "Rodapé com Uso e Atualizar"],
  updater: true,
  state: "idle",
  since: null,
  ...over,
});

type State = ReturnType<typeof seedState>;
let path = () => "";
const go = async (state: State) => {
  const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  path = () => router.state.location.pathname;
  await settle(8);
  return state;
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};
const nav = () => document.getElementById("app-nav") as HTMLElement;
const foot = () => nav().querySelector(".sidebar__footbar") as HTMLElement;

test("Uso is at the foot for every member; the update only when the owner has one", async () => {
  await go(seedState());
  const uso = within(foot()).getByRole("button", { name: "IA e uso" });
  expect(within(foot()).queryByRole("button", { name: "Atualizar o TALOS" })).toBeNull();
  await click(uso);
  expect(path()).toBe(`/org/${ORG_ID}/settings/usage`);
});

test("a newer TALOS: the dialog says from where to where and what changed, and asks the updater", async () => {
  const state = await go(seedState({ serverUpdate: available() }));
  await click(within(foot()).getByRole("button", { name: "Atualizar o TALOS" }));
  const dialog = screen().getByRole("dialog", { name: "Atualizar o TALOS" });
  expect(dialog.textContent).toContain("Da versão 1111111 para a 2222222");
  expect([...dialog.querySelectorAll(".server-update__changes li")].map((li) => li.textContent)).toEqual([
    "Celular: Editar antes abre uma tela do app",
    "Rodapé com Uso e Atualizar",
  ]);
  expect(dialog.querySelector(".machine-command")).toBeNull();
  await click(within(dialog).getByRole("button", { name: "Atualizar agora" }));
  expect(state.calls.some((c) => c.method === "system.requestServerUpdate")).toBe(true);
  expect(dialog.textContent).toContain("Pedido. O servidor começa em até um minuto.");
  expect(within(dialog).getByRole("button", { name: "Atualizar agora" }).hasAttribute("disabled")).toBe(true);
});

test("no updater on the machine: the command comes from the server address, never private GitHub, and no button to press", async () => {
  await go(seedState({ serverUpdate: available({ updater: false, current: null }) }));
  await click(within(foot()).getByRole("button", { name: "Atualizar o TALOS" }));
  const dialog = screen().getByRole("dialog", { name: "Atualizar o TALOS" });
  expect(dialog.textContent).toContain("Versão nova: 2222222");
  const code = dialog.querySelector(".machine-command code")?.textContent ?? "";
  expect(code).toBe(
    "sudo curl -fsSL https://app.agentes.chat/install/doug-update.sh -o doug-update.sh && sudo sh doug-update.sh install",
  );
  expect(code).not.toContain("raw.githubusercontent.com");
  expect(code).not.toContain("github.com/TALOSAPP");
  expect(within(dialog).getByRole("button", { name: "Atualizar agora" }).hasAttribute("disabled")).toBe(true);

  cleanup();
  await go(
    seedState({
      serverUpdate: available({ updater: false, current: null }),
      instance: { url: "https://meu.servidor.example" },
    }),
  );
  await click(within(foot()).getByRole("button", { name: "Atualizar o TALOS" }));
  const customCode = screen()
    .getByRole("dialog", { name: "Atualizar o TALOS" })
    .querySelector(".machine-command code")?.textContent;
  expect(customCode).toBe(
    "sudo curl -fsSL https://meu.servidor.example/install/doug-update.sh -o doug-update.sh && sudo sh doug-update.sh install",
  );
});

test("updaterCommand normalizes the server origin and falls back cleanly", () => {
  expect(updaterCommand("https://srv.example.com/app/path")).toBe(
    "sudo curl -fsSL https://srv.example.com/install/doug-update.sh -o doug-update.sh && sudo sh doug-update.sh install",
  );
  expect(updaterCommand(null)).toBe(
    "sudo curl -fsSL https://talos.app/install/doug-update.sh -o doug-update.sh && sudo sh doug-update.sh install",
  );
  expect(updaterCommand("javascript:alert(1)")).toBe(
    "sudo curl -fsSL https://talos.app/install/doug-update.sh -o doug-update.sh && sudo sh doug-update.sh install",
  );
});
