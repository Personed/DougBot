import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { PAINT_FALLBACK_MS, pageReadyAfterPaint } from "../src/lib/desktop";

/**
 * The app's cover leaves when the site says it painted. A window the system gives no frames (it counts it as covered
 * or hidden) never runs the two frames `pageReadyAfterPaint` waits: the signal goes after `PAINT_FALLBACK_MS` anyway,
 * or the cover stays over a page that is there ("O TALOS não abriu" until "Mostrar assim mesmo").
 */

type Desk = { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
const calls: string[] = [];
const inApp = () => {
  (window as Desk).__agentesDesktop = { platform: "windows" };
  (window as Desk).__TAURI_INTERNALS__ = {
    invoke: async (cmd: string) => {
      calls.push(cmd);
      return null;
    },
  };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  calls.length = 0;
  delete (window as Desk).__agentesDesktop;
  delete (window as Desk).__TAURI_INTERNALS__;
});

describe("a window that gives the page no frames", () => {
  test("page_ready goes once anyway, after PAINT_FALLBACK_MS, and once only when the frames come late", async () => {
    inApp();
    const frames: FrameRequestCallback[] = [];
    // The page reads the global one; the window's is the same in a browser.
    const real = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    };
    try {
      pageReadyAfterPaint();
      await sleep(PAINT_FALLBACK_MS - 200);
      expect(calls).toEqual([]);
      await sleep(400);
      expect(calls).toEqual(["page_ready"]);
      // The frames that come after never send it again.
      for (const cb of frames.splice(0)) cb(0);
      for (const cb of frames.splice(0)) cb(0);
      expect(calls).toEqual(["page_ready"]);
    } finally {
      globalThis.requestAnimationFrame = real;
    }
  });

  test("outside the app, nothing", async () => {
    pageReadyAfterPaint();
    await sleep(PAINT_FALLBACK_MS + 100);
    expect(calls).toEqual([]);
  });
});
