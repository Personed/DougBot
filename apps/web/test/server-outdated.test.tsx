import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ServerUpdateNotice } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// A newer TALOS server is out (docs/adr/doug-0071-outdated-server-notice.md): a line on top of the work area for
// owners and admins (the server sends it only to them), "Como atualizar" with the command, hidden until the page loads.

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const NEW = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const notice: ServerUpdateNotice = {
  current: { version: null, commit: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
  latest: { version: "2026.11.27.1", commit: NEW, date: "2026-11-27T12:00:00.000Z" },
  notes: ["Chat: respostas mais rápidas", "Celular: Editar abre uma tela do app"],
  howTo: {
    guideUrl: "https://talos.app/docs/install-on-a-server#upgrades",
    command: "docker compose pull && docker compose up -d",
  },
};

const go = async (withNotice: boolean, shown = notice) => {
  const state = seedState();
  if (withNotice && state.me) state.me = { ...state.me, updateAvailable: shown };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
};
const banner = () => document.querySelector('section[aria-label="Versão nova do servidor"]');
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};

test("nothing while the server is the newest, or for whoever the server doesn't tell", async () => {
  await go(false);
  expect(banner()).toBeNull();
});

test("the line names the version; Como atualizar shows the command, what's new and the guide", async () => {
  await go(true);
  const line = banner() as HTMLElement;
  expect(line.textContent).toContain("Há uma versão nova do TALOS para este servidor: 2026.11.27.1.");
  expect(line.textContent).toContain("Atualize para receber as novidades.");
  await click(within(line).getByRole("button", { name: "Como atualizar" }));
  const dialog = screen().getByRole("dialog", { name: "Atualizar este servidor" });
  expect(dialog.textContent).toContain("De 1111111 para 2026.11.27.1");
  expect(dialog.textContent).toContain("docker compose pull && docker compose up -d");
  expect([...dialog.querySelectorAll(".server-update__changes li")].map((li) => li.textContent)).toEqual(notice.notes);
  expect(within(dialog).getByRole("link", { name: "Guia completo" }).getAttribute("href")).toBe(notice.howTo.guideUrl);
});

test("a server held on a version says so over a command that takes the pin out", async () => {
  const command = "sed -i.bak '/^TALOS_IMAGE=/d' .env && docker compose pull && docker compose up -d";
  await go(true, {
    ...notice,
    latest: { ...notice.latest, commit: "3".repeat(40) },
    howTo: { guideUrl: "", command, pinned: true },
  });
  await click(within(banner() as HTMLElement).getByRole("button", { name: "Como atualizar" }));
  const dialog = screen().getByRole("dialog", { name: "Atualizar este servidor" });
  expect(dialog.textContent).toContain("Este servidor está preso numa versão (TALOS_IMAGE no .env).");
  expect(dialog.querySelector(".ac-dialog__desc code")?.textContent).toBe("TALOS_IMAGE");
  expect(dialog.textContent).toContain(command);
});

test("hidden only while the page lasts, and nothing is stored that keeps it hidden", async () => {
  await go(true);
  await click(within(banner() as HTMLElement).getByRole("button", { name: "Esconder por agora" }));
  expect(banner()).toBeNull();
  const stored = [sessionStorage, localStorage].flatMap((s) =>
    Array.from({ length: s.length }, (_, i) => s.key(i) ?? ""),
  );
  expect(stored.filter((k) => /outdated/i.test(k))).toEqual([]);
  // A remount in the same page (another workspace) keeps it hidden; a new page load starts with the module fresh.
  cleanup();
  await go(true);
  expect(banner()).toBeNull();
});
