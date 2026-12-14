import { afterEach, describe, expect, test } from "bun:test";
import { domWindow, setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { localAppsWords } from "@/components/local-apps/words";
import { ATLAS_ID, createFakeApi, ENG_ID, fakeLocalAppsOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

const originalCreateObjectUrl = URL.createObjectURL;
let originalWindowOpen: ReturnType<typeof domWindow>["open"] | undefined;

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  URL.createObjectURL = originalCreateObjectUrl;
  const win = domWindow();
  if (originalWindowOpen) win.open = originalWindowOpen;
  delete (win as unknown as { __talosLocalApp?: unknown }).__talosLocalApp;
  delete (win as unknown as { __agentesDesktop?: unknown }).__agentesDesktop;
});

const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : typeof value === "function"
      ? [String(value("X", 2))]
      : value && typeof value === "object"
        ? Object.values(value).flatMap(strings)
        : [];

const click = async (el: Element) => {
  fireEvent.click(el);
  await settle(6);
};

const seedLocalAppsState = () => seedState({ authConfig: { localApps: true } });

const pickMenu = async (scope: HTMLElement, triggerName: string | RegExp, itemName: string | RegExp) => {
  const trigger = within(scope).getByRole("button", { name: triggerName });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.keyUp(trigger, { key: "Enter" });
  await settle(4);
  const item = within(screen().getByRole("menu")).getByRole("menuitem", { name: itemName });
  await click(item);
};

describe("mini-apps words & brand", () => {
  test("provides pt-BR and en copy with TALOS brand and no semicolons", () => {
    expect(localAppsWords("pt-BR").saveAsApp).toBe("Salvar como app");
    expect(localAppsWords("en").saveAsApp).toBe("Save as app");
    expect(localAppsWords("de").saveAsApp).toBe("Save as app");

    for (const lang of ["pt-BR", "en"]) {
      for (const text of strings(localAppsWords(lang))) {
        expect(text).not.toContain(";");
        expect(text.toLowerCase()).not.toContain("agentes.chat");
      }
    }
  });
});

describe("default-off feature flag", () => {
  test("hides Save as app, Ferramentas tile, and renders disabled states without API calls when off", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const block = await api.artifacts.create(ORG_ID, {
      title: "Bloco HTML",
      channelId: ENG_ID,
      content: { kind: "block", subtitle: "HTML ao vivo", html: "<button>Ok</button>" },
    });
    state.messages.push({
      id: "m-live-off",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ATLAS_ID },
      body: "Aqui:",
      mentionedAgentIds: [],
      agentRunId: "r-live-off",
      meta: { artifacts: [{ id: block.id, version: 1 }] },
      createdAt: new Date().toISOString(),
    });

    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    expect(screen().queryByRole("button", { name: "Salvar como app" })).toBeNull();
    cleanup();

    await renderApp(`/org/${ORG_ID}/tools`, { api });
    await settle(10);
    expect(screen().queryByText("Mini-apps")).toBeNull();
    cleanup();

    await renderApp(`/org/${ORG_ID}/apps`, { api });
    await settle(10);
    expect(screen().getByText("Mini-apps desativados")).toBeTruthy();
    expect(state.calls.some((c) => c.method.startsWith("localApps."))).toBe(false);
    cleanup();

    await renderApp(`/local-app/${ORG_ID}/la_starter_ledger__`, { api });
    await settle(10);
    expect(screen().getByText("Mini-apps desativados")).toBeTruthy();
    expect(state.calls.some((c) => c.method.startsWith("localApps."))).toBe(false);
  });
});

describe("SaveAsApp on HTML pages and HTML Live Blocks", () => {
  test("saves an HTML Live Block as a Mini-App and navigates to its page", async () => {
    const state = seedLocalAppsState();
    const api = createFakeApi(state);
    const block = await api.artifacts.create(ORG_ID, {
      title: "Simulador de Margem",
      channelId: ENG_ID,
      content: { kind: "block", subtitle: "HTML ao vivo", html: "<button>Calcular</button>" },
    });
    state.messages.push({
      id: "m-live-html",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ATLAS_ID },
      body: "Aqui está o simulador:",
      mentionedAgentIds: [],
      agentRunId: "r-live-html",
      meta: { artifacts: [{ id: block.id, version: 1 }] },
      createdAt: new Date().toISOString(),
    });

    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);

    const saveBtn = screen().getByRole("button", { name: "Salvar como app" });
    await click(saveBtn);
    await settle(6);

    const saveCalls = state.calls.filter((c) => c.method === "localApps.save");
    expect(saveCalls).toHaveLength(1);
    expect(router.state.location.pathname).toMatch(new RegExp(`^/org/${ORG_ID}/apps/la_`));
  });

  test("saves an HTML artifact from its viewer modal and closes the modal", async () => {
    const state = seedLocalAppsState();
    const api = createFakeApi(state);
    const list = await api.artifacts.list(ORG_ID);
    const htmlArt = list.find((a) => a.kind === "html")!;

    state.messages.push({
      id: "m-html-art",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ATLAS_ID },
      body: "Painel pronto.",
      mentionedAgentIds: [],
      agentRunId: "r-html-art",
      meta: { artifacts: [{ id: htmlArt.id, version: 1 }] },
      createdAt: new Date().toISOString(),
    });

    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);

    await click(screen().getByRole("button", { name: `Abrir ${htmlArt.title}` }));
    const dialog = screen().getByRole("dialog", { name: htmlArt.title });
    const saveBtn = within(dialog).getByRole("button", { name: "Salvar como app" });
    await click(saveBtn);
    await settle(6);

    expect(screen().queryByRole("dialog", { name: htmlArt.title })).toBeNull();
    expect(router.state.location.pathname).toMatch(new RegExp(`^/org/${ORG_ID}/apps/la_`));
  });
});

describe("LocalAppsPage catalog", () => {
  test("lists starters + saved apps, filters, searches, renames inline, opens window, and supports Undo on remove", async () => {
    const state = seedLocalAppsState();
    const api = createFakeApi(state);
    const htmlArt = (await api.artifacts.list(ORG_ID)).find((a) => a.kind === "html")!;
    const { app: saved } = await api.localApps.save(ORG_ID, { artifactId: htmlArt.id, name: "Radar Semanal" });

    const openedWindows: string[] = [];
    originalWindowOpen = domWindow().open;
    window.open = ((url: string) => {
      openedWindows.push(url);
      return null;
    }) as typeof window.open;

    await renderApp(`/org/${ORG_ID}/apps`, { api });
    await settle(10);

    expect(screen().getByRole("heading", { name: "Mini-apps" })).toBeTruthy();
    expect(screen().getByText("Radar Semanal")).toBeTruthy();
    expect(screen().getByText("Ledger")).toBeTruthy();
    expect(screen().getByText("Cohort Studio")).toBeTruthy();
    expect(screen().getByText("Fleet Telemetry")).toBeTruthy();
    expect(screen().getByText("BigTable")).toBeTruthy();

    // Filter to saved only.
    await click(screen().getByRole("radio", { name: "Salvos" }));
    expect(screen().getByText("Radar Semanal")).toBeTruthy();
    expect(screen().queryByText("Ledger")).toBeNull();

    // Filter to samples only.
    await click(screen().getByRole("radio", { name: "Exemplos" }));
    expect(screen().getByText("Ledger")).toBeTruthy();
    expect(screen().queryByText("Radar Semanal")).toBeNull();

    // All + search.
    await click(screen().getByRole("radio", { name: "Todos" }));
    fireEvent.change(screen().getByLabelText("Buscar mini-apps"), { target: { value: "Radar" } });
    await settle(4);
    expect(screen().getByText("Radar Semanal")).toBeTruthy();
    expect(screen().queryByText("Ledger")).toBeNull();

    // Open in window from saved card.
    const savedCard = screen().getByTestId(`local-app-card-${saved.id}`);
    await click(within(savedCard).getByRole("button", { name: "Abrir em janela" }));
    expect(openedWindows).toContain(`/local-app/${ORG_ID}/${saved.id}`);

    // Inline rename.
    await pickMenu(savedCard, "Mais ações", "Renomear");
    const renameInput = within(savedCard).getByLabelText("Renomear");
    fireEvent.change(renameInput, { target: { value: "Radar Executivo" } });
    fireEvent.submit(renameInput.closest("form")!);
    await settle(6);
    expect(screen().getByText("Radar Executivo")).toBeTruthy();

    // Clear search and test remove + undo on a starter app.
    fireEvent.change(screen().getByLabelText("Buscar mini-apps"), { target: { value: "" } });
    await settle(4);
    const ledgerCard = screen().getByTestId("local-app-card-la_starter_ledger__");
    await pickMenu(ledgerCard, "Mais ações", "Remover");
    await settle(6);
    expect(screen().queryByTestId("local-app-card-la_starter_ledger__")).toBeNull();

    // Click inline Undo button.
    const [undoBtn] = screen().getAllByRole("button", { name: "Desfazer" });
    await click(undoBtn!);
    await settle(8);
    expect(screen().getByTestId("local-app-card-la_starter_ledger__")).toBeTruthy();
  });
});

describe("LocalAppView runtime & Electron desktop bridge", () => {
  test("mounts sandboxed iframe, switches/pins versions, bridges postMessage RPC, and toggles Add to Desktop", async () => {
    const state = seedLocalAppsState();
    const api = createFakeApi(state);
    const htmlArt = (await api.artifacts.list(ORG_ID)).find((a) => a.kind === "html")!;
    const { app } = await api.localApps.save(ORG_ID, { artifactId: htmlArt.id, name: "CRM Mini" });

    // Seed v2 in fake store so version switching & pinning UI appears.
    const fake = fakeLocalAppsOf.get(api)!;
    const entry = fake.entries.get(app.id)!;
    entry.app.latestRev = 2;
    entry.app.activeRev = 2;
    entry.app.versions.unshift({ rev: 2, sourceVersion: 2, uses: ["state"], createdAt: entry.app.updatedAt });
    entry.versions[2] = {
      html: "<!doctype html><h1>v2</h1>",
      uses: ["state"],
      sourceVersion: 2,
      createdAt: entry.app.updatedAt,
    };

    const blobs: Blob[] = [];
    URL.createObjectURL = ((blob: Blob) => {
      blobs.push(blob);
      return `blob:la-${blobs.length}`;
    }) as typeof URL.createObjectURL;

    const installed = new Map<string, { desktopPath: string | null }>();
    const desktopCalls: string[] = [];
    (window as { __talosLocalApp?: unknown }).__talosLocalApp = {
      openChat: async (p: { orgId: string; channelId: string }) => {
        desktopCalls.push(`openChat:${p.orgId}:${p.channelId}`);
      },
      install: async (p: { orgId: string; appId: string; name: string }) => {
        desktopCalls.push(`install:${p.appId}`);
        const row = {
          orgId: p.orgId,
          appId: p.appId,
          name: p.name,
          launcherPath: `/tmp/${p.appId}.desktop`,
          iconPath: null,
          desktopPath: null,
          bundleId: "com.talos.test",
          installedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        installed.set(p.appId, { desktopPath: null });
        return row;
      },
      uninstall: async (p: { orgId: string; appId: string }) => {
        desktopCalls.push(`uninstall:${p.appId}`);
        installed.delete(p.appId);
        return { removed: true };
      },
      addToDesktop: async (p: { orgId: string; appId: string; name: string }) => {
        desktopCalls.push(`addToDesktop:${p.appId}`);
        const row = {
          orgId: p.orgId,
          appId: p.appId,
          name: p.name,
          launcherPath: `/tmp/${p.appId}.desktop`,
          iconPath: null,
          desktopPath: `/tmp/Desktop/${p.name}.desktop`,
          bundleId: "com.talos.test",
          installedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        installed.set(p.appId, { desktopPath: row.desktopPath });
        return row;
      },
      removeFromDesktop: async (p: { orgId: string; appId: string }) => {
        desktopCalls.push(`removeFromDesktop:${p.appId}`);
        installed.set(p.appId, { desktopPath: null });
        return {
          orgId: p.orgId,
          appId: p.appId,
          name: "CRM Mini",
          launcherPath: `/tmp/${p.appId}.desktop`,
          iconPath: null,
          desktopPath: null,
          bundleId: "com.talos.test",
          installedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      },
      listInstalled: async (p: { orgId: string }) => {
        return [...installed.entries()].map(([id, v]) => ({
          orgId: p.orgId,
          appId: id,
          name: "CRM Mini",
          launcherPath: `/tmp/${id}.desktop`,
          iconPath: null,
          desktopPath: v.desktopPath,
          bundleId: "com.talos.test",
          installedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }));
      },
    };

    await renderApp(`/local-app/${ORG_ID}/${app.id}`, { api });
    await settle(10);

    // Standalone window has no workspace sidebar.
    expect(document.getElementById("app-nav")).toBeNull();

    // Sandboxed iframe uses allow-scripts without allow-same-origin or srcdoc.
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe.hasAttribute("srcdoc")).toBe(false);

    // Extract injected per-mount token from generated blob HTML and verify postMessage RPC bridge.
    const pageHtml = await blobs[blobs.length - 1]!.text();
    const tokenMatch = /"token":"([^"]+)"/.exec(pageHtml);
    expect(tokenMatch?.[1]).toBeTruthy();
    const token = tokenMatch![1]!;

    const postedToFrame: unknown[] = [];
    const mockFrameWin = {
      postMessage: (payload: unknown) => {
        postedToFrame.push(payload);
      },
    };
    Object.defineProperty(iframe, "contentWindow", { configurable: true, get: () => mockFrameWin });

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: mockFrameWin as unknown as Window,
          data: { talosApp: 1, token, type: "ready" },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          source: mockFrameWin as unknown as Window,
          data: {
            talosApp: 1,
            token,
            type: "rpc",
            id: "rpc_1",
            method: "talos/state/set",
            params: { key: "filter", value: "active" },
            engaged: true,
          },
        }),
      );
    });
    await settle(6);

    expect(postedToFrame).toContainEqual({
      talosAppHost: 1,
      token,
      type: "rpc:res",
      id: "rpc_1",
      ok: true,
      result: { key: "filter", saved: true },
    });

    // Pin version.
    await click(screen().getByRole("button", { name: "Fixar nesta versão" }));
    expect(screen().getByRole("button", { name: "Seguir mais recente" })).toBeTruthy();

    // Add to Desktop -> toggles to Remove from Desktop.
    await click(screen().getByRole("button", { name: "Adicionar à Área de Trabalho" }));
    expect(desktopCalls).toContain(`addToDesktop:${app.id}`);
    expect(screen().getByRole("button", { name: "Remover da Área de Trabalho" })).toBeTruthy();
  });
});
