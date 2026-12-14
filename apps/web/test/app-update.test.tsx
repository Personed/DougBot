import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { AppUpdateCard } from "@/components/AppUpdateCard";
import { createI18n } from "@/i18n";
import {
  appDownloadUrl,
  createAppUpdateStore,
  isOfflineError,
  LATER_MS,
  listenForAppUpdates,
  noteLines,
  progressOf,
} from "@/lib/app-update";

/**
 * The desktop app's new version, said in the window (apps/desktop `app-update.ts`). Before, only the tray's menu and
 * Preferences knew, and people stayed on an old app for days without knowing a new one was out.
 */

type Desk = {
  __agentesDesktop?: unknown;
  __TAURI_INTERNALS__?: unknown;
  __agentesAppUpdate?: unknown;
  __agentesAppUpdateProgress?: unknown;
};

afterEach(() => {
  cleanup();
  const page = window as Desk;
  delete page.__agentesDesktop;
  delete page.__TAURI_INTERNALS__;
  delete page.__agentesAppUpdate;
  delete page.__agentesAppUpdateProgress;
  localStorage.clear();
});

const show = (store: ReturnType<typeof createAppUpdateStore>) =>
  render(
    <I18nextProvider i18n={createI18n("pt-BR")}>
      <AppUpdateCard store={store} />
    </I18nextProvider>,
  );

describe("the notes and the progress", () => {
  test("lines without bullets or headings, three at most", () => {
    expect(
      noteLines("## 0.8.34\n- Aviso de versão nova\n* Downloads com pasta\n\n• Windows mais leve\n- Mais um"),
    ).toEqual(["Aviso de versão nova", "Downloads com pasta", "Windows mais leve"]);
  });

  test("a percent when the size is known, else the megabytes so far", () => {
    expect(progressOf(50, 200)).toEqual({ percent: 25, size: 0 });
    expect(progressOf(300, 200).percent).toBe(100);
    expect(progressOf(5 * 1_048_576 + 10, null)).toEqual({ percent: null, size: 5 });
  });
});

describe("the card", () => {
  test("the version and its line, Update now and Later; nothing before the app finds one", () => {
    const store = createAppUpdateStore();
    const { container, rerender } = show(store);
    expect(container.querySelector(".ac-appup")).toBeNull();
    act(() => store.found("0.8.34", "- Aviso de versão nova"));
    rerender(
      <I18nextProvider i18n={createI18n("pt-BR")}>
        <AppUpdateCard store={store} />
      </I18nextProvider>,
    );
    const card = within(container.querySelector(".ac-appup") as HTMLElement);
    expect(card.getByText("TALOS 0.8.34 chegou")).toBeTruthy();
    expect(card.getByText("Atualiza em segundos e reabre onde você estava.")).toBeTruthy();
    expect(card.getByText("Aviso de versão nova")).toBeTruthy();
    expect(card.getByRole("button", { name: "Atualizar agora" })).toBeTruthy();
    expect(card.getByRole("button", { name: "Depois" })).toBeTruthy();
    // The Doug rises over its edge, out of a screen reader's way.
    expect(container.querySelector(".ac-appup__doug")?.getAttribute("aria-hidden")).toBe("true");
  });

  test("Update now: the download's percent, then Reopening, with no buttons to press twice", async () => {
    const store = createAppUpdateStore();
    act(() => store.found("0.8.34", ""));
    let finish: (answer: { installing: boolean }) => void = () => {};
    const { container } = show(store);
    const card = within(container);
    await act(async () => {
      void store.install(() => new Promise((resolve) => (finish = resolve)));
    });
    expect(card.queryByRole("button", { name: "Atualizar agora" })).toBeNull();
    act(() => store.progress(30, 120));
    expect(card.getByText("Baixando · 25%")).toBeTruthy();
    expect(card.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
    act(() => store.progress(7 * 1_048_576, null));
    expect(card.getByText("Baixando · 7 MB")).toBeTruthy();
    expect(card.getByRole("progressbar").hasAttribute("data-known")).toBe(false);
    await act(async () => finish({ installing: true }));
    expect(card.getByText("Reabrindo o TALOS…")).toBeTruthy();
  });

  test("a failed download says so and offers it again; Cancel in Preferences puts the offer back", async () => {
    const store = createAppUpdateStore();
    act(() => store.found("0.8.34", ""));
    const { container } = show(store);
    const card = within(container);
    await act(() => store.install(() => Promise.reject("net::ERR_INTERNET_DISCONNECTED")));
    expect(card.getByText("A atualização não baixou. Confira a internet e tente de novo.")).toBeTruthy();
    expect(card.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    await act(() => store.install(() => Promise.reject("cancelled")));
    expect(card.getByRole("button", { name: "Atualizar agora" })).toBeTruthy();
  });

  test("a failure that isn't the internet never blames it: the install failed, take it from the site", async () => {
    const store = createAppUpdateStore();
    act(() => store.found("0.8.35", ""));
    const { container } = show(store);
    const card = within(container);
    // The feed refused a file (the multi-range 404 of 0.8.34): the person's internet was fine.
    await act(() => store.install(() => Promise.reject("HttpError: 404 Not Found")));
    expect(card.getByText("Não deu para instalar a atualização por aqui. Baixe a versão nova pelo site.")).toBeTruthy();
    expect(card.queryByText(/Confira a internet/)).toBeNull();
    // An app whose own updater is broken fails the same way again: the site's installer takes the button's place.
    expect(card.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    const site = card.getByRole("link", { name: "Baixar do site" });
    expect(site.getAttribute("href")).toBe(appDownloadUrl());
    expect(site.getAttribute("target")).toBe("_blank");
    expect(isOfflineError("net::ERR_NAME_NOT_RESOLVED")).toBe(true);
    expect(isOfflineError(new Error("connect ECONNREFUSED 1.2.3.4:443"))).toBe(true);
    expect(isOfflineError("sha512 checksum mismatch")).toBe(false);
  });

  test("nothing newer after all: the card goes", async () => {
    const store = createAppUpdateStore();
    act(() => store.found("0.8.34", ""));
    await act(() => store.install(async () => ({ installing: false })));
    expect(store.get()).toBeNull();
  });

  test("Later puts it away for a day, kept across a reload; a newer version shows at once", () => {
    let now = 1_000;
    const store = createAppUpdateStore(() => now);
    act(() => store.found("0.8.34", ""));
    const { container } = show(store);
    fireEvent.click(within(container).getByRole("button", { name: "Depois" }));
    expect(container.querySelector(".ac-appup")).toBeNull();
    const reloaded = createAppUpdateStore(() => now);
    reloaded.found("0.8.34", "");
    expect(reloaded.get()).toBeNull();
    now += LATER_MS + 1;
    expect(reloaded.get()?.version).toBe("0.8.34");
    now = 1_000;
    reloaded.found("0.8.35", "");
    expect(reloaded.get()?.version).toBe("0.8.35");
  });
});

describe("in the desktop app", () => {
  test("the app's calls reach the card, and the page asks for a version found before it loaded", async () => {
    const asked: unknown[] = [];
    (window as Desk).__agentesDesktop = { platform: "macos" };
    (window as Desk).__TAURI_INTERNALS__ = {
      invoke: async (_cmd: string, args: { request: { kind: string } }) => {
        asked.push(args.request.kind);
        return { update: { version: "0.8.34", notes: "- Novo" } };
      },
    };
    const store = createAppUpdateStore();
    listenForAppUpdates(store);
    await Promise.resolve();
    await Promise.resolve();
    expect(asked).toEqual(["appUpdate"]);
    expect(store.get()?.version).toBe("0.8.34");
    const call = (window as Desk).__agentesAppUpdate as (...args: unknown[]) => boolean;
    expect(call("0.8.35", "- Outro")).toBe(true);
    expect(call(42, "x")).toBe(false);
    expect(store.get()).toMatchObject({ version: "0.8.35", notes: ["Outro"] });
    void store.install(() => new Promise(() => {}));
    const progress = (window as Desk).__agentesAppUpdateProgress as (step: unknown, total: unknown) => void;
    progress("reopening", null);
    expect(store.get()?.stage).toEqual({ kind: "reopening" });
  });

  test("outside the app nothing is installed", () => {
    listenForAppUpdates(createAppUpdateStore());
    expect((window as Desk).__agentesAppUpdate).toBeUndefined();
  });
});

describe("where Baixar do site leads", () => {
  test("a Mac gets the newest installer from DougBot's site; anything else the download page", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 DougBot/0.8.36 Electron/45.3.0";
    expect(appDownloadUrl(mac)).toBe("https://dougbot.app/api/desktop/download/latest?target=darwin");
    expect(appDownloadUrl("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45.3.0")).toBe(
      "https://dougbot.app/download",
    );
  });
});
