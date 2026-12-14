import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { type FetchWatch, pageReadyWhenSettled, SETTLE_QUIET_MS } from "../src/lib/desktop";

/**
 * The app's cover leaves once the first screen has its first data (docs/adr/doug-0055-redesign-vidro.md, "Abrir
 * leve"), or at the cap on a slow network, where it thins into the skeletons: never into an empty window, nor into a
 * list that says "nothing here" before anything came.
 */

type Desk = { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
const calls: string[] = [];
const inApp = () => {
  (window as Desk).__agentesDesktop = { platform: "mac" };
  (window as Desk).__TAURI_INTERNALS__ = {
    invoke: async (cmd: string) => {
      calls.push(cmd);
      return null;
    },
  };
};

/** A query client's fetch count, changed by hand. */
function fakeQueries(start: number) {
  let fetching = start;
  const listeners = new Set<() => void>();
  const watch: FetchWatch = {
    fetching: () => fetching,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const set = (n: number) => {
    fetching = n;
    for (const l of listeners) l();
  };
  return { watch, set, listeners };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Past the quiet window and the two frames `pageReadyAfterPaint` waits. */
const settle = () => sleep(SETTLE_QUIET_MS + 80);

afterEach(() => {
  calls.length = 0;
  delete (window as Desk).__agentesDesktop;
  delete (window as Desk).__TAURI_INTERNALS__;
});

describe("the cover leaves when the first data came", () => {
  test("nothing fetching: at once (after the quiet window)", async () => {
    inApp();
    const q = fakeQueries(0);
    pageReadyWhenSettled(q.watch, 5000);
    await settle();
    expect(calls).toEqual(["page_ready"]);
  });

  test("waits while the lists load, and one load handing over to the next doesn't count as done", async () => {
    inApp();
    const q = fakeQueries(1);
    pageReadyWhenSettled(q.watch, 5000);
    await settle();
    expect(calls).toEqual([]);
    // The session came; the workspace's lists start right after.
    q.set(0);
    await sleep(10);
    q.set(3);
    await settle();
    expect(calls).toEqual([]);
    q.set(0);
    await settle();
    expect(calls).toEqual(["page_ready"]);
    expect(q.listeners.size).toBe(0);
  });

  test("a slow network: at the cap, into the skeletons, once", async () => {
    inApp();
    const q = fakeQueries(2);
    pageReadyWhenSettled(q.watch, 60);
    await sleep(160);
    expect(calls).toEqual(["page_ready"]);
    q.set(0);
    await settle();
    expect(calls).toEqual(["page_ready"]);
  });

  test("cleaned up (the page left): nothing is said", async () => {
    inApp();
    const q = fakeQueries(1);
    const stop = pageReadyWhenSettled(q.watch, 60);
    stop();
    await sleep(160);
    expect(calls).toEqual([]);
    expect(q.listeners.size).toBe(0);
  });

  test("outside the app: nothing is watched", async () => {
    const q = fakeQueries(0);
    pageReadyWhenSettled(q.watch, 10);
    await sleep(60);
    expect(calls).toEqual([]);
    expect(q.listeners.size).toBe(0);
  });
});
