import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { pageReady } from "../src/lib/desktop";

/**
 * The site tells the desktop app the theme the person chose when it says it painted (`page_ready`): the app keeps it,
 * so its window's ground and its cover open in that theme next time, not only in the system's (apps/desktop cover.rs).
 */

type Desk = { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
const calls: { cmd: string; args: Record<string, unknown> }[] = [];
const inApp = () => {
  (window as Desk).__agentesDesktop = { platform: "mac" };
  (window as Desk).__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, args: Record<string, unknown>) => {
      calls.push({ cmd, args });
      return null;
    },
  };
};

afterEach(() => {
  calls.length = 0;
  localStorage.clear();
  delete (window as Desk).__agentesDesktop;
  delete (window as Desk).__TAURI_INTERNALS__;
});

describe("page_ready carries the person's theme", () => {
  test("light, system, and dark when nothing was chosen (TALOS opens dark)", () => {
    inApp();
    localStorage.setItem("agentes.theme", "light");
    pageReady();
    localStorage.setItem("agentes.theme", "system");
    pageReady();
    localStorage.removeItem("agentes.theme");
    pageReady();
    expect(calls).toEqual([
      { cmd: "page_ready", args: { theme: "light" } },
      { cmd: "page_ready", args: { theme: "system" } },
      { cmd: "page_ready", args: { theme: "dark" } },
    ]);
  });

  test("outside the app nothing is asked", () => {
    pageReady();
    expect(calls).toHaveLength(0);
  });
});
