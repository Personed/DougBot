import { expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { PermissionNeed } from "@talos/adapters/machine-protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { AppProvider } from "../src/app";
import { allowSteps, PERMISSION_ASK_PREF } from "../src/control/permissions";
import { DesktopStore, pairedHomes } from "../src/control/store";
import { writePref } from "../src/hooks";
import { createFakeHost, type FakeHost } from "../src/host/fake";
import { createDesktopI18n } from "../src/i18n";
import { ToastProvider } from "../src/ui/Toast";
import { WindowView } from "../src/WindowView";
import { until } from "./until";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const need = (permission: PermissionNeed["permission"], trigger: string): PermissionNeed => ({
  permission,
  trigger,
  agentId: "ag_ada",
  since: "2026-11-26T18:00:00.000Z",
});

/**
 * The welcome window's permission sheet (ADR 0255), as opened by `PERMISSION_ASK_PREF`, or reopened by macOS after Quit
 * & Reopen on a kept setup (`prepare` sets up `host` before it draws).
 */
async function sheet(
  check: (el: HTMLElement, host: FakeHost, store: DesktopStore) => Promise<void>,
  prepare?: (host: FakeHost) => void,
) {
  const host = createFakeHost("welcome", "selfhost");
  prepare?.(host);
  const store = new DesktopStore(host, {});
  const stop = store.start();
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <I18nextProvider i18n={createDesktopI18n("en", host.platform)}>
          <AppProvider host={host} store={store}>
            <ToastProvider>
              <WindowView name="welcome" />
            </ToastProvider>
          </AppProvider>
        </I18nextProvider>,
      ),
    );
    await until(() => pairedHomes(store.getSnapshot()).length > 0);
    await check(el, host, store);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    stop();
    writePref(PERMISSION_ASK_PREF, false);
    for (const runner of host.runners.values()) runner.stop();
  }
}

const button = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);
const buttons = (el: HTMLElement) => [...el.querySelectorAll("button")].map((b) => b.textContent);
const firstRunner = (host: FakeHost) => [...host.runners.values()][0];

test("Full Disk Access an agent's command waits on: what, why, who asked, one button; on when back, the wait ends", () =>
  sheet(
    async (el, host) => {
      const runner = firstRunner(host);
      host.mac.disk = false;
      await act(async () => runner?.setPermissions([need("disk", "ls ~/Desktop")]));
      await until(() => el.querySelector("h1")?.textContent === "TALOS needs Full Disk Access");
      const frame = el.querySelector('[data-screen="pair"] .dk-fr__sheet');
      expect(frame).toBeTruthy();
      expect([...(frame?.querySelectorAll("p") ?? [])].map((p) => p.textContent)).toEqual([
        "Agents need it to open your files without macOS asking for each folder.",
        "Asked by Adals ~/Desktop",
      ]);
      expect(frame?.querySelector(".dk-path")?.textContent).toBe("ls ~/Desktop");
      expect(frame?.querySelector(".dk-ask-how summary")?.textContent).toBe("How to allow it");
      expect(buttons(frame as HTMLElement)).toEqual(["Not now", "Open Settings"]);
      expect(button(el, "I allowed it")).toBeUndefined();
      expect([...el.querySelectorAll(".dk-fr__acts .ac-btn--primary")].map((b) => b.textContent)).toEqual([
        "Open Settings",
      ]);
      await act(async () => button(el, "Open Settings")?.click());
      expect(host.mac.panes).toEqual(["disk"]);
      // macOS quits the app to apply it: the sheet is kept to come back.
      expect(host.mac.setup).toMatchObject({ step: "permission", permission: "disk", agent: "Ada" });
      // Turned on in System Settings: back in front, the wait ends here and on the server, and the sheet goes.
      host.mac.disk = true;
      await act(async () => window.dispatchEvent(new Event("focus")));
      await until(() => runner?.permissions.length === 0);
      await until(() => el.querySelector("h1")?.textContent !== "TALOS needs Full Disk Access");
    },
    () => writePref(PERMISSION_ASK_PREF, true),
  ));

test("Automation, which macOS never tells: its pane, and I allowed it ends the wait", () =>
  sheet(
    async (el, host) => {
      const runner = firstRunner(host);
      await act(async () => runner?.setPermissions([need("automation", "osascript -e 'tell app \"Finder\" to quit'")]));
      await until(() => el.querySelector("h1")?.textContent === "TALOS needs Automation");
      expect(el.querySelector(".dk-lead")?.textContent).toBe("Agents need it to control other apps on this Mac.");
      expect(el.textContent).not.toContain("Quit & Reopen");
      expect(el.querySelector(".dk-path")?.textContent).toBe("osascript -e 'tell app \"Finder\" to quit'");
      expect(button(el, "I allowed it")).toBeUndefined();
      await act(async () => button(el, "Open Settings")?.click());
      expect(host.mac.panes).toEqual(["automation"]);
      // Only the person knows: the one button is now I allowed it, and nothing is kept for a reopening.
      expect(button(el, "Open Settings")).toBeUndefined();
      expect(host.mac.setup).toBeNull();
      await act(async () => button(el, "I allowed it")?.click());
      await until(() => runner?.permissions.length === 0);
    },
    () => writePref(PERMISSION_ASK_PREF, true),
  ));

test("Screen Recording: the app asks before macOS, and its one button raises macOS's prompt, with the steps for this macOS", () =>
  sheet(
    async (el, host) => {
      const runner = firstRunner(host);
      await act(async () => runner?.setPermissions([need("screen", "screencapture -x a.png")]));
      await until(() => el.querySelector("h1")?.textContent === "TALOS needs Screen Recording");
      expect(el.textContent).toContain("Agents need it to take screenshots of this Mac.");
      expect(buttons(el.querySelector(".dk-fr__sheet") as HTMLElement)).toEqual(["Not now", "Allow"]);
      // macOS 15: the pane's new name, + for an app not in the list, then Quit & Reopen.
      expect([...el.querySelectorAll(".dk-steps li")].map((li) => li.textContent)).toEqual([
        "Open System Settings\u00a0›\u00a0Privacy & Security\u00a0›\u00a0Screen & System Audio Recording.",
        "Turn on TALOS. Not in the list? Click +, then choose TALOS in Applications.",
        "When macOS asks, choose Quit & Reopen: TALOS opens again here, and the agent goes on by itself.",
      ]);
      expect(host.mac.screenAsks).toBe(0);
      await act(async () => button(el, "Allow")?.click());
      await until(() => host.mac.screenAsks === 1);
      expect(host.mac.panes).toEqual([]);
      expect(host.mac.setup).toMatchObject({ step: "permission", permission: "screen", agent: "Ada" });
    },
    () => writePref(PERMISSION_ASK_PREF, true),
  ));

test("reopened by macOS with it on: the sheet says so and that the agent goes on, and closing forgets it", () =>
  sheet(
    async (el, host) => {
      await until(() => el.querySelector("h1")?.textContent === "Screen Recording is on");
      expect(el.textContent).toContain("Ada goes on with what it was doing.");
      await act(async () => button(el, "Done")?.click());
      expect(host.mac.setup).toBeNull();
      expect(host.mac.screenAsks).toBe(0);
    },
    (host) => {
      host.mac.screen = true;
      host.mac.setup = { step: "permission", permission: "screen", agent: "Ada", resumed: true };
    },
  ));

test(
  "reopened with it still off and nothing waiting: the sheet goes, never left empty",
  () =>
    sheet(
      async (_el, host) => {
        await until(() => host.mac.setup === null, 8000);
      },
      (host) => {
        host.mac.setup = { step: "permission", permission: "screen", agent: "Ada", resumed: true };
      },
    ),
  15_000,
);

test("How to allow follows the Mac's version: System Preferences before 13, Screen Recording's old name before 15", () => {
  expect(allowSteps("screen", "12.7")).toEqual([
    { step: "prefs", pane: "screen" },
    { step: "turnOnAdd" },
    { step: "reopen" },
  ]);
  expect(allowSteps("screen", "14.6")[0]).toEqual({ step: "settings", pane: "screen" });
  expect(allowSteps("screen", null)[0]).toEqual({ step: "settings", pane: "screen15" });
  expect(allowSteps("automation", "15.5")).toEqual([
    { step: "settings", pane: "automation" },
    { step: "automation" },
    { step: "back" },
  ]);
  expect(allowSteps("camera", "15.5")[1]).toEqual({ step: "turnOn" });
});
