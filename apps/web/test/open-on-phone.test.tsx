import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { PHONE_STORES } from "@talos/client/lib/phone-stores";
import { connectLink } from "@talos/client/lib/server";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { encode } from "uqr";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => {
  cleanup();
  setSystemTime();
});

const click = (el: Element) => act(async () => fireEvent.click(el));
const APP_STEP = "Instale o app TALOS no celular.App StoreEm breveGoogle PlayEm breve";

/** Configurações › Sua conta → Abrir no celular. */
async function openPhoneDialog(state: ReturnType<typeof seedState>) {
  const app = await renderApp(`/org/${ORG_ID}/settings/account`, { api: createFakeApi(state) });
  await settle(6);
  await click(screen().getByRole("button", { name: /^Parear celular/ }));
  await settle(4);
  return Object.assign(screen().getByRole("dialog", { name: "Parear celular" }), { app });
}

describe("Abrir no celular", () => {
  test("a QR code of the connect link with a fresh sign-in, how long it lasts and what to do", async () => {
    const state = seedState();
    const dialog = await openPhoneDialog(state);
    expect(state.calls.filter((c) => c.method === "account.phoneSignIn")).toHaveLength(1);

    const qr = within(dialog).getByRole("img", { name: "QR code para entrar no app TALOS" });
    const expected = encode(connectLink("https://app.agentes.chat", { token: "tok-1" }), { ecc: "M", border: 2 });
    expect(qr.getAttribute("viewBox")).toBe(`0 0 ${expected.size} ${expected.size}`);
    const modules = qr.querySelector("path")?.getAttribute("d")?.match(/M/g)?.length;
    expect(modules).toBe(expected.data.flat().filter(Boolean).length);

    expect(dialog.textContent).toMatch(/Vale por [23]:\d\d/);
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([APP_STEP, "Aponte a câmera do celular para o código."]);
    // Our phone app is in neither store yet: each one disabled, marked Em breve, and no link.
    const app = within(dialog).getAllByRole("listitem")[0] as HTMLElement;
    expect(
      within(app)
        .getAllByRole("button")
        .map((b) => [b.textContent, (b as HTMLButtonElement).disabled]),
    ).toEqual([
      ["App StoreEm breve", true],
      ["Google PlayEm breve", true],
    ]);
    expect(within(app).queryAllByRole("link")).toEqual([]);
    expect(dialog.textContent).toContain("Quem escanear este código entra na sua conta.");
  });

  test("on a tailnet, installing Tailscale comes before scanning", async () => {
    const state = seedState();
    state.phoneServer = "https://box.tail1234.ts.net";
    const dialog = await openPhoneDialog(state);
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      APP_STEP,
      "Instale o Tailscale no celular e entre com a mesma conta do Tailscale deste servidor. App Store · Google Play",
      "Aponte a câmera do celular para o código.",
    ]);
    expect(within(dialog).getByRole("link", { name: "Google Play" }).getAttribute("href")).toBe(
      "https://play.google.com/store/apps/details?id=com.tailscale.ipn",
    );
  });

  test("the longest store marks (Dutch), beside the Tailscale step, for the layout check", async () => {
    const state = seedState();
    state.phoneServer = "https://box.tail1234.ts.net";
    const dialog = await openPhoneDialog(state);
    await showIn(dialog.app.services, "nl");
    const app = within(dialog).getAllByRole("listitem")[0] as HTMLElement;
    expect(
      within(app)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["App StoreBinnenkort", "Google PlayBinnenkort"]);
  });

  test("a server only its own computer answers at: how to turn on access, never a QR code that opens nothing", async () => {
    const state = seedState();
    state.phoneServer = "http://127.0.0.1:4310";
    const dialog = await openPhoneDialog(state);
    expect(within(dialog).queryByRole("img", { name: "QR code para entrar no app TALOS" })).toBeNull();
    // In a browser, the same words as any address without HTTPS; the desktop app's switch is said inside it, below.
    expect(dialog.textContent).toContain("O celular precisa de um endereço HTTPS");
    expect(within(dialog).queryByRole("button", { name: "Abrir Servidores" })).toBeNull();
    cleanup();
    // In the app that runs it, on that computer: the switch's tab one click away, its path gone from the words.
    const win = window as { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
    const asked: Record<string, unknown>[] = [];
    win.__agentesDesktop = { version: "0.8.6" };
    win.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { request?: Record<string, unknown> }) => {
        if (cmd !== "this_mac" || !args.request) return {};
        asked.push(args.request);
        return args.request.kind === "status" ? { orgs: [], agentsHere: true, local: true } : {};
      },
    };
    try {
      const inApp = await openPhoneDialog(state);
      expect(inApp.textContent).toContain("Ligue Acessar pelo celular e pela equipe. Depois volte aqui.");
      expect(inApp.textContent).not.toContain("Preferências");
      await click(within(inApp).getByRole("button", { name: "Abrir Servidores" }));
      expect(asked).toContainEqual({ kind: "prefs", tab: "servers" });
    } finally {
      delete win.__agentesDesktop;
      delete win.__TAURI_INTERNALS__;
    }
  });

  test("back on the tab after the code ran low, a new one takes its place", async () => {
    const state = seedState();
    await openPhoneDialog(state);
    const mints = () => state.calls.filter((c) => c.method === "account.phoneSignIn").length;
    // The renewal timer doesn't run in a hidden tab; showing the tab again is what renews.
    const showTab = () => act(async () => void window.dispatchEvent(new Event("visibilitychange")));
    setSystemTime(new Date(Date.now() + 100_000));
    await showTab();
    await settle(4);
    expect(mints()).toBe(1);
    setSystemTime(new Date(Date.now() + 70_000));
    await showTab();
    await settle(4);
    expect(mints()).toBe(2);
  });
});

/** Temporarily clears `PHONE_STORES.appStore` to cover the TestFlight fallback before the App Store listing. */
async function withoutAppStore<T>(fn: () => Promise<T>): Promise<T> {
  const real = PHONE_STORES.appStore;
  PHONE_STORES.appStore = null;
  try {
    return await fn();
  } finally {
    PHONE_STORES.appStore = real;
  }
}

/** The iPhone app through TestFlight (docs/adr/doug-0055-plug-and-play-install.md). */
describe("the iPhone app through TestFlight", () => {
  const TESTFLIGHT = { url: "https://testflight.apple.com/join/AEMk4kub", code: "AEMk4kub" };

  test("Parear celular offers the invitation and its code where it said Em breve", async () => {
    const state = seedState();
    state.instance = { testflight: TESTFLIGHT };
    const dialog = await openPhoneDialog(state);
    const app = within(dialog).getAllByRole("listitem")[0] as HTMLElement;
    expect(app.textContent).toContain("No iPhone, instale o TALOS pelo TestFlight (código AEMk4kub).");
    expect(
      within(app)
        .getByRole("link", { name: /Abrir o convite/ })
        .getAttribute("href"),
    ).toBe(TESTFLIGHT.url);
    expect(within(app).queryAllByRole("button")).toEqual([]);
  });

  const APK = "https://pub-example.r2.dev/doug-android.apk";

  test("Parear celular says each phone's way in: the iPhone's invitation, and the APK for Android", async () => {
    const state = seedState();
    state.instance = { testflight: TESTFLIGHT, androidApk: APK };
    state.phoneServer = "https://time.example.com";
    const dialog = await openPhoneDialog(state);
    const app = within(dialog).getAllByRole("listitem")[0] as HTMLElement;
    expect(app.textContent).toContain("No iPhone, instale o TALOS pelo TestFlight (código AEMk4kub).");
    expect(app.textContent).toContain(
      "No Android, abra time.example.com/download no navegador do celular e instale o arquivo APK.",
    );
    expect(
      within(app)
        .getByRole("link", { name: /Baixar o APK/ })
        .getAttribute("href"),
    ).toBe(APK);
  });

  test("with only one phone's app offered, the other system is told it isn't there yet", async () => {
    const state = seedState();
    state.instance = { testflight: null, androidApk: APK };
    const dialog = await openPhoneDialog(state);
    const app = within(dialog).getAllByRole("listitem")[0] as HTMLElement;
    expect(app.textContent).toContain("No iPhone, o app ainda não está disponível.");
    expect(
      within(app)
        .getByRole("link", { name: /Baixar o APK/ })
        .getAttribute("href"),
    ).toBe(APK);
    expect(within(app).queryByRole("link", { name: /Abrir o convite/ })).toBeNull();
    cleanup();
    const iphone = seedState();
    iphone.instance = { testflight: TESTFLIGHT, androidApk: null };
    const only = await openPhoneDialog(iphone);
    expect(only.textContent).toContain("No Android, o app ainda não está disponível.");
    expect(within(only).queryByRole("link", { name: /Baixar o APK/ })).toBeNull();
  });

  // The longest address a server answers at, for the layout check.
  test("on a tailnet with an APK, Tailscale comes first: the phone gets the APK from this server", async () => {
    const state = seedState();
    state.instance = { testflight: TESTFLIGHT, androidApk: APK };
    state.phoneServer = "https://servidor-da-padaria-do-bairro.tail1234.ts.net";
    const dialog = await openPhoneDialog(state);
    const steps = within(dialog)
      .getAllByRole("listitem")
      .map((li) => li.textContent ?? "");
    expect(steps).toHaveLength(3);
    expect(steps[0]).toContain("Instale o Tailscale no celular");
    expect(steps[1]).toContain("servidor-da-padaria-do-bairro.tail1234.ts.net/download");
  });

  test("Apps do TALOS: the iPhone card, its three steps in the app's words, and the pairing QR code", async () =>
    withoutAppStore(async () => {
      const state = seedState();
      state.instance = { testflight: TESTFLIGHT, cloud: false, url: "https://time.example.com" };
      await renderApp(`/org/${ORG_ID}/settings/download`, { api: createFakeApi(state) });
      await settle(6);
      const card = screen().getByRole("region", { name: "iPhone" });
      expect(
        within(card)
          .getAllByRole("listitem")
          .map((li) => li.textContent),
      ).toEqual([
        "Instale o TestFlight pela App Store.",
        "Abra o convite no iPhone, ou digite o código AEMk4kub no TestFlight, e instale o TALOS.",
        "No TALOS, toque em Trocar, escolha No seu servidor e digite time.example.com.",
      ]);
      expect(
        within(card)
          .getByRole("link", { name: /Abrir o convite/ })
          .getAttribute("href"),
      ).toBe(TESTFLIGHT.url);
      await click(within(card).getByRole("button", { name: "Parear celular" }));
      await settle(4);
      expect(screen().getByRole("dialog", { name: "Parear celular" })).toBeTruthy();
    }));

  test("at a plain local address there is nothing to type on the iPhone: it says the server needs HTTPS", async () =>
    withoutAppStore(async () => {
      const state = seedState();
      state.instance = { testflight: TESTFLIGHT, cloud: false, url: "http://localhost:3000" };
      await renderApp(`/org/${ORG_ID}/settings/download`, { api: createFakeApi(state) });
      await settle(6);
      const card = screen().getByRole("region", { name: "iPhone" });
      const last = within(card).getAllByRole("listitem")[2]?.textContent ?? "";
      expect(last).toContain("O celular precisa de um endereço HTTPS, e este servidor está em localhost:3000");
      expect(card.textContent).not.toContain("escolha No seu servidor");
      expect(within(card).queryByRole("button", { name: "Parear celular" })).toBeNull();
    }));

  test("none on a server that turned it off, and no address to type on the Cloud", async () =>
    withoutAppStore(async () => {
      const off = seedState();
      off.instance = { testflight: null };
      await renderApp(`/org/${ORG_ID}/settings/download`, { api: createFakeApi(off) });
      await settle(6);
      expect(screen().queryByRole("region", { name: "iPhone" })).toBeNull();
      cleanup();
      const cloud = seedState();
      cloud.instance = { testflight: TESTFLIGHT };
      await renderApp(`/org/${ORG_ID}/settings/download`, { api: createFakeApi(cloud) });
      await settle(6);
      expect(within(screen().getByRole("region", { name: "iPhone" })).getAllByRole("listitem")).toHaveLength(2);
    }));

  test("Apps do TALOS: live App Store link hides the TestFlight card and shows the phone stores card", async () => {
    const state = seedState();
    state.instance = { testflight: TESTFLIGHT };
    await renderApp(`/org/${ORG_ID}/settings/download`, { api: createFakeApi(state) });
    await settle(6);
    expect(screen().queryByRole("region", { name: "iPhone" })).toBeNull();
    const card = screen().getByRole("region", { name: "Celular" });
    expect(
      within(card)
        .getByRole("link", { name: /App Store/ })
        .getAttribute("href"),
    ).toBe(PHONE_STORES.appStore);
  });

  // Meu Início, where the old home lives: Conversas holds nothing but its widgets and list (docs/adr/doug-0055, R2-10).
  test("Meu Início: one line to the apps, gone for good once closed", async () => {
    window.localStorage.clear();
    const state = seedState();
    await renderApp(`/org/${ORG_ID}/dashboards/home`, { api: createFakeApi(state) });
    await settle(6);
    const line = screen().getByRole("region", { name: "Use o TALOS no Mac, no Windows e no iPhone" });
    expect(within(line).getByRole("link", { name: "Ver os apps" }).getAttribute("href")).toBe(
      `/org/${ORG_ID}/settings/download`,
    );
    await click(within(line).getByRole("button", { name: "Fechar" }));
    expect(screen().queryByRole("region", { name: "Use o TALOS no Mac, no Windows e no iPhone" })).toBeNull();
    cleanup();
    await renderApp(`/org/${ORG_ID}/dashboards/home`, { api: createFakeApi(state) });
    await settle(6);
    expect(screen().queryByRole("region", { name: "Use o TALOS no Mac, no Windows e no iPhone" })).toBeNull();
  });
});
