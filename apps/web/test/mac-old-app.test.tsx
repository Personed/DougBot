import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { DesktopRelease } from "@talos/client";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { InstallSteps } from "@/components/install/guide";
import { createI18n } from "@/i18n";
import { isNewerVersion, oldMacApp } from "@/lib/desktop";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

// The Electron build needs macOS 13 and the Tauri apps ran on 11 (docs/adr/doug-0104-desktop-electron.md, addendum
// 2026-12-03): the older Mac app is told so, in a line that goes to the download page, and the download page keeps the
// last build of the Tauri era for a Mac below 13.

afterEach(() => {
  cleanup();
  localStorage.clear();
  (window as { __agentesDesktop?: unknown }).__agentesDesktop = undefined;
});

const setApp = (app: Record<string, unknown> | undefined) => {
  (window as { __agentesDesktop?: unknown }).__agentesDesktop = app;
};

const NEW: DesktopRelease = {
  version: "0.8.20",
  url: "https://app.example.com/api/desktop/download/0.8.20/TALOS_0.8.20_universal.dmg",
  sha256: "a".repeat(64),
  publishedAt: "2026-12-03T12:00:00Z",
  legacy: {
    version: "0.8.19",
    url: "https://app.example.com/api/desktop/download/0.8.19/TALOS_0.8.19_universal.dmg",
    sha256: "b".repeat(64),
  },
};

test("only the Tauri-era Mac app is the old one", () => {
  expect(oldMacApp()).toBeNull();
  setApp({ version: "0.8.19", platform: "mac" });
  expect(oldMacApp()).toEqual({ version: "0.8.19" });
  setApp({ platform: "mac" });
  expect(oldMacApp()).toEqual({ version: null });
  setApp({ version: "0.8.20", platform: "mac", engine: "electron" });
  expect(oldMacApp()).toBeNull();
  setApp({ version: "0.8.19", platform: "windows" });
  expect(oldMacApp()).toBeNull();
  expect(isNewerVersion("0.8.20", "0.8.19")).toBe(true);
  expect(isNewerVersion("0.8.19", "0.8.19")).toBe(false);
  expect(isNewerVersion("0.10.0", "0.9.9")).toBe(true);
});

const go = async (release: DesktopRelease | null) => {
  const api = createFakeApi(seedState());
  api.machines.desktopLatest = async () => release;
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
};
const banner = () => document.querySelector('section[aria-label="Novo app do TALOS"]');

test("in the older Mac app: a line names the new version and links to the download page; hiding keeps it hidden", async () => {
  setApp({ version: "0.8.19", platform: "mac" });
  await go(NEW);
  const line = banner() as HTMLElement;
  expect(line.textContent).toContain("Tem um app novo do TALOS para o seu Mac: 0.8.20.");
  expect(line.textContent).toContain("macOS 13");
  const link = line.querySelector("a") as HTMLAnchorElement;
  expect(new URL(link.href).pathname).toBe("/download");
  expect(link.getAttribute("target")).toBe("_blank");
  await act(async () => fireEvent.click(line.querySelector(".outage__close") as Element));
  expect(banner()).toBeNull();
  cleanup();
  await go(NEW);
  expect(banner()).toBeNull();
});

test("nowhere else: not in the site, not in the Electron app, not on Windows, not when it is the newest", async () => {
  await go(NEW);
  expect(banner()).toBeNull();
  cleanup();
  setApp({ version: "0.8.20", platform: "mac", engine: "electron" });
  await go(NEW);
  expect(banner()).toBeNull();
  cleanup();
  setApp({ version: "0.8.19", platform: "windows" });
  await go(NEW);
  expect(banner()).toBeNull();
  cleanup();
  setApp({ version: "0.8.19", platform: "mac" });
  await go({ ...NEW, version: "0.8.19", legacy: undefined });
  expect(banner()).toBeNull();
});

const steps = (system: "mac" | "windows", r: DesktopRelease) =>
  render(
    <I18nextProvider i18n={createI18n("en")}>
      <InstallSteps build={{ system, arm: false }} release={r} />
    </I18nextProvider>,
  ).container;

test("the download page keeps the Mac's last build of the Tauri era under the Mac steps, and only there", () => {
  const mac = steps("mac", NEW);
  const block = [...mac.querySelectorAll(".ist__stuck")].find((e) => e.textContent?.includes("macOS 11 or 12"));
  expect(block?.querySelector(".ist__line")?.textContent).toBe("macOS 11 or 12: version 0.8.19");
  const link = block?.querySelector("a");
  expect(link?.getAttribute("href")).toBe(NEW.legacy?.url);
  expect(link?.textContent).toBe("Download 0.8.19");
  expect(steps("mac", { ...NEW, legacy: undefined }).textContent).not.toContain("macOS 11 or 12");
  expect(steps("windows", NEW).textContent).not.toContain("macOS 11 or 12");
});
