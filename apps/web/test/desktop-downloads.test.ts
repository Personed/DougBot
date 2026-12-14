import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { TFunction } from "i18next";
import { downloadToasts } from "../src/lib/desktop-downloads";
import type { ToastAction } from "../src/lib/toast";

/**
 * The desktop app saves downloads in Downloads without asking; the window says where the file went and shows it in its
 * folder (apps/desktop `downloads.ts`). The system's notification alone was hidden on Windows: "it just downloads".
 */

type Desk = { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown; __agentesDownloaded?: unknown };
const asked: unknown[] = [];
const t = ((key: string, values?: Record<string, string>) =>
  values ? `${key}:${JSON.stringify(values)}` : key) as unknown as TFunction;

afterEach(() => {
  asked.length = 0;
  delete (window as Desk).__agentesDesktop;
  delete (window as Desk).__TAURI_INTERNALS__;
  delete (window as Desk).__agentesDownloaded;
});

describe("a download the desktop app finished", () => {
  test("the toast says the folder and the file, and Show in folder names the app's token back", async () => {
    (window as Desk).__agentesDesktop = { platform: "windows" };
    (window as Desk).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: unknown) => {
        asked.push([cmd, args]);
        return {};
      },
    };
    const shown: Array<{ text: unknown; tone: unknown; action: ToastAction; detail: unknown }> = [];
    downloadToasts(t, (text, tone, action, detail) => {
      shown.push({ text, tone, action: action as ToastAction, detail });
    });
    const call = (window as Desk).__agentesDownloaded as (...args: unknown[]) => boolean;
    expect(call("tok-1", "foto.png", "Downloads")).toBe(true);
    expect(shown).toHaveLength(1);
    const toast = shown[0];
    expect(toast?.text).toBe('common.downloadedIn:{"folder":"Downloads"}');
    expect(toast?.tone).toBe("success");
    expect(toast?.detail).toBe("foto.png");
    expect(toast?.action.label).toBe("common.showInFolder");
    toast?.action.run();
    await Promise.resolve();
    expect(asked).toEqual([["this_mac", { request: { kind: "revealDownload", id: "tok-1" } }]]);
    // Anything but words is no download: the app then shows its own notification.
    expect(call(1, "x", "y")).toBe(false);
  });

  test("outside the app nothing is installed", () => {
    downloadToasts(t, () => {});
    expect((window as Desk).__agentesDownloaded).toBeUndefined();
  });
});
