import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  CHANNEL_ROUTE_ID,
  KEPT_CHANNELS,
  type KeptChannel,
  KeptChannels,
  keepChannel,
} from "@/chat/channel-keep-alive";
import { ensureSpecProperties, useSpecularPointer } from "@/components/lab/lab-motion";
import { EMPTY_LIVE_STATE, type LiveState, RealtimeContext, useLive } from "@/realtime/live-context";

afterEach(() => cleanup());

const settle = async (times = 3) => {
  for (let i = 0; i < times; i++) await act(() => new Promise((r) => setTimeout(r, 0)));
};

describe("the kept conversations' order", () => {
  const c = (channelId: string, extra: Partial<KeptChannel> = {}): KeptChannel => ({ channelId, ...extra });

  test("the one opened goes first, the least recent leaves past the limit, nothing changes when nothing does", () => {
    let pool: readonly KeptChannel[] = [];
    for (const id of ["a", "b", "a", "c", "d", "e"]) pool = keepChannel(pool, c(id));
    expect(KEPT_CHANNELS).toBe(4);
    expect(pool.map((x) => x.channelId)).toEqual(["e", "d", "c", "a"]);
    expect(keepChannel(pool, c("e"))).toBe(pool);
    // What its address asks (a message, a range) is the one on screen's, kept with it.
    const at = keepChannel(pool, c("a", { focusMessageId: "m1" }));
    expect(at.map((x) => x.channelId)).toEqual(["a", "e", "d", "c"]);
    expect(at[0]).toEqual({ channelId: "a", focusMessageId: "m1", gen: 0 });
    expect(keepChannel(at, c("a"))[0]).toEqual({ channelId: "a", gen: 0 });
    expect(keepChannel(pool, c("x"), 1).map((x) => x.channelId)).toEqual(["x"]);
    // An arrival the page must open anew for: the kept one made again, under a new key.
    const fresh = keepChannel(pool, c("d"), 4, true);
    expect(fresh.map((x) => [x.channelId, x.gen])).toEqual([
      ["d", 1],
      ["e", 0],
      ["c", 0],
      ["a", 0],
    ]);
    expect(keepChannel(fresh, c("d"))).toBe(fresh);
  });
});

/**
 * What each stand-in conversation did: made (a new instance, its state from zero), its effects started (again when it
 * shows again), its effects live now.
 */
const life = {
  made: new Map<string, number>(),
  effects: new Map<string, number>(),
  renders: new Map<string, number>(),
  live: new Set<string>(),
};
const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
/** Channels with something unread, as the channel list would say. */
const unreadNow = new Set<string>();

/** A conversation: a counter (its state), its effects (a shortcut, a read mark) and a list that scrolls. */
function Conversation({ id, channel }: { id: string; channel: KeptChannel }) {
  const [panel, setPanel] = useState(false);
  const [count, setCount] = useState(() => {
    bump(life.made, id);
    return 0;
  });
  bump(life.renders, id);
  useEffect(() => {
    bump(life.effects, id);
    life.live.add(id);
    return () => void life.live.delete(id);
  }, [id]);
  return (
    <main className="shell__main shell__main--chat" data-probe={id}>
      <button type="button" onClick={() => setCount((n) => n + 1)}>
        {`${id} ${count}`}
      </button>
      <span data-focus={channel.focusMessageId ?? ""} data-adjust={channel.adjustThreadId ?? ""} />
      <section className="channel__messages" />
      <button type="button" onClick={() => setPanel(true)}>
        {`painel ${id}`}
      </button>
      {panel && createPortal(<aside className="thread-panel" data-panel={id} />, document.body)}
    </main>
  );
}

function workspaceApp(initial: string) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const org = createRoute({
    getParentRoute: () => root,
    path: "/org/$orgId",
    component: function Org() {
      const { orgId } = org.useParams();
      const page = useCallback(
        (c: KeptChannel) => <Conversation id={`${orgId}:${c.channelId}`} channel={c} />,
        [orgId],
      );
      return (
        <div className="shell__pages">
          <KeptChannels orgId={orgId} page={page} unread={(id) => unreadNow.has(id)}>
            <Outlet />
          </KeptChannels>
        </div>
      );
    },
  });
  const channel = createRoute({
    getParentRoute: () => org,
    path: "c/$channelId",
    validateSearch: (s: Record<string, unknown>): { m?: string; adjust?: string; thread?: string } => ({
      ...(typeof s.m === "string" ? { m: s.m } : {}),
      ...(typeof s.adjust === "string" ? { adjust: s.adjust } : {}),
      ...(typeof s.thread === "string" ? { thread: s.thread } : {}),
    }),
    component: () => null,
  });
  const issues = createRoute({
    getParentRoute: () => org,
    path: "issues",
    component: () => <main className="shell__main" data-page="issues" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([org.addChildren([channel, issues])]),
    history: createMemoryHistory({ initialEntries: [initial] }),
  });
  expect(channel.id as string).toBe(CHANNEL_ROUTE_ID);
  return router;
}

const probe = (id: string) => document.querySelector<HTMLElement>(`[data-probe="${id}"]`);
const probes = () => [...document.querySelectorAll<HTMLElement>("[data-probe]")].map((el) => el.dataset.probe);
const isHidden = (el: HTMLElement | null) =>
  Boolean(el) && el?.style.display === "none" && el.hasAttribute("inert") && el.getAttribute("aria-hidden") === "true";
const isShown = (el: HTMLElement | null) =>
  Boolean(el) && el?.style.display !== "none" && !el?.hasAttribute("inert") && !el?.hasAttribute("aria-hidden");

/** A list with something to scroll, as a browser lays one out (happy-dom lays nothing out). */
function scrollable(el: HTMLElement, height: { scroll: number; client: number }) {
  let top = 0;
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => height.scroll });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => height.client });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = Math.max(0, Math.min(v, height.scroll - height.client));
    },
  });
}

describe("the last conversations stay mounted, hidden, and come back as they were", () => {
  test("a switch back keeps state and scroll, never remounts; a hidden one's effects are off; the pool holds 4", async () => {
    life.made.clear();
    life.effects.clear();
    life.renders.clear();
    life.live.clear();
    const router = workspaceApp("/org/o1/c/a");
    render(<RouterProvider router={router} />);
    await settle();
    const go = async (to: string) => {
      await act(async () => {
        await router.history.push(to);
      });
      await settle(2);
    };
    expect(isShown(probe("o1:a"))).toBe(true);
    fireEvent.click(probe("o1:a")?.querySelector("button") as HTMLElement);
    expect(probe("o1:a")?.textContent).toContain("o1:a 1");
    const list = probe("o1:a")?.querySelector(".channel__messages") as HTMLElement;
    const height = { scroll: 1000, client: 200 };
    scrollable(list, height);
    list.scrollTop = 300;

    await go("/org/o1/c/b?m=m9");
    expect(probes()).toEqual(["o1:b", "o1:a"]);
    expect(isShown(probe("o1:b"))).toBe(true);
    expect(isHidden(probe("o1:a"))).toBe(true);
    expect(probe("o1:b")?.querySelector("[data-focus]")?.getAttribute("data-focus")).toBe("m9");
    // The hidden one's shortcuts, read marks and subscriptions are off: only the conversation on screen runs them.
    expect([...life.live]).toEqual(["o1:b"]);
    // A browser drops a hidden box's scroll.
    list.scrollTop = 0;

    const started = performance.now();
    await act(async () => {
      await router.history.push("/org/o1/c/a");
    });
    const took = performance.now() - started;
    expect(isShown(probe("o1:a"))).toBe(true);
    expect(isHidden(probe("o1:b"))).toBe(true);
    expect(probe("o1:a")?.textContent).toContain("o1:a 1");
    // Never made again: the same instance, its effects started again as it shows.
    expect(life.made.get("o1:a")).toBe(1);
    expect(life.effects.get("o1:a")).toBe(2);
    expect(list.isConnected).toBe(true);
    expect(list.scrollTop).toBe(300);
    expect(probes()[0]).toBe("o1:a");
    console.info(`[phase1] back to a kept conversation: ${took.toFixed(2)} ms, no remount`);

    // At its end when left, at its end again under what arrived meanwhile.
    list.scrollTop = 800;
    await go("/org/o1/c/c");
    height.scroll = 1400;
    list.scrollTop = 0;
    await go("/org/o1/c/a");
    expect(list.scrollTop).toBe(1200);

    // A hidden one isn't drawn again while others open: its entry stays the same.
    const drawn = life.renders.get("o1:b");
    await go("/org/o1/c/c");
    await go("/org/o1/c/a");
    expect(life.renders.get("o1:b")).toBe(drawn);

    // Other pages: every conversation hidden, the page itself first.
    await go("/org/o1/issues");
    expect(document.querySelector(".shell__pages > :first-child")?.getAttribute("data-page")).toBe("issues");
    for (const id of probes()) expect(isHidden(probe(id as string))).toBe(true);
    expect(life.live.size).toBe(0);

    // Four at most: the least recent goes, unmounted.
    await go("/org/o1/c/d");
    await go("/org/o1/c/e");
    expect(probes()).toEqual(["o1:e", "o1:d", "o1:a", "o1:c"]);
    expect(probe("o1:b")).toBeNull();
    expect(life.made.get("o1:a")).toBe(1);

    // A thread in its panel (`?thread=`) is the same conversation: no new one.
    await go("/org/o1/c/e?thread=t1");
    expect(probes()).toEqual(["o1:e", "o1:d", "o1:a", "o1:c"]);
    expect(life.made.get("o1:e")).toBe(1);

    // Coming back by an address that asks for something (a thread, a message) opens it anew, as it always did; so does
    // coming back to messages unread (the page opens at the last one read, with its line).
    const madeD = life.made.get("o1:d") ?? 0;
    await go("/org/o1/c/d?thread=t9");
    expect(life.made.get("o1:d")).toBe(madeD + 1);
    // …while a change of the address on screen (the thread closing) keeps it.
    await go("/org/o1/c/d");
    expect(life.made.get("o1:d")).toBe(madeD + 1);
    const madeA = life.made.get("o1:a") ?? 0;
    unreadNow.add("a");
    await go("/org/o1/c/a");
    expect(life.made.get("o1:a")).toBe(madeA + 1);
    unreadNow.clear();

    // Left with a panel open in <body>: not kept, so no hidden conversation holds anything outside its place.
    fireEvent.click(document.querySelector('[data-probe="o1:a"] button + span + section + button') as HTMLElement);
    expect(document.querySelector('body > aside[data-panel="o1:a"]')).not.toBeNull();
    await go("/org/o1/c/e");
    expect(probe("o1:a")).toBeNull();
    expect(document.querySelector('aside[data-panel="o1:a"]')).toBeNull();
    expect(probes()).toEqual(["o1:e", "o1:d", "o1:c"]);
    const madeE = life.made.get("o1:e");
    await go("/org/o1/c/a");
    expect(life.made.get("o1:a")).toBe(madeA + 2);
    await go("/org/o1/c/e");
    expect(life.made.get("o1:e")).toBe(madeE);

    // Another workspace starts with none of these.
    await go("/org/o2/c/a");
    expect(probes()).toEqual(["o2:a"]);
    expect(life.made.get("o2:a")).toBe(1);
    expect([...life.live]).toEqual(["o2:a"]);
  });

  test("outside the pool there's nothing kept: the route draws the page itself", async () => {
    const { useChannelsKept } = await import("@/chat/channel-keep-alive");
    let seen: boolean | null = null;
    function Look() {
      seen = useChannelsKept();
      return null;
    }
    render(<Look />);
    expect(seen as boolean | null).toBe(false);
  });
});

describe("a live slice built anew with the same items re-renders nothing", () => {
  test("a store change that leaves the selected items as they were is no render", async () => {
    let state: LiveState = EMPTY_LIVE_STATE;
    const listeners = new Set<() => void>();
    const store = {
      get: () => state,
      subscribe: (l: () => void) => {
        listeners.add(l);
        return () => void listeners.delete(l);
      },
    };
    const emit = (next: LiveState) => {
      state = next;
      for (const l of listeners) l();
    };
    let renders = 0;
    function Row() {
      // A new array on every call: the slice a streaming row reads.
      const pair = useLive((s) => [s.typing, s.receipts]);
      renders += 1;
      return <span>{pair.length}</span>;
    }
    render(
      <RealtimeContext.Provider value={{ connection: null, streams: store as never }}>
        <Row />
      </RealtimeContext.Provider>,
    );
    await settle();
    const before = renders;
    for (let i = 0; i < 10; i++) await act(async () => emit({ ...state, notices: { [`c${i}`]: [] } }));
    expect(renders).toBe(before);
    await act(async () => emit({ ...state, typing: { c1: {} } as never }));
    expect(renders).toBe(before + 1);
  });
});

describe("the composer's light follows the pointer without restyling the composer", () => {
  test("its two variables are registered, not inherited, and the light still takes them", () => {
    document.head.querySelector("style[data-spec-properties]")?.remove();
    ensureSpecProperties(document);
    ensureSpecProperties(document);
    const sheets = document.head.querySelectorAll("style[data-spec-properties]");
    expect(sheets).toHaveLength(1);
    const text = sheets[0]?.textContent ?? "";
    for (const name of ["--spec-x", "--spec-y"]) {
      expect(text).toContain(
        `@property ${name} { syntax: '<length-percentage>'; inherits: false; initial-value: 50%; }`,
      );
    }
    expect(text).toContain(":is(.lab-mural__tile, .ac-composer)::after { --spec-x: inherit; --spec-y: inherit; }");
  });

  test("the surface's box is read once while hovered, again after a scroll; moves under 2px write nothing", async () => {
    const queue: FrameRequestCallback[] = [];
    const own = {
      raf: window.requestAnimationFrame,
      cancel: window.cancelAnimationFrame,
      match: window.matchMedia,
    };
    // Motion allowed, whatever a file before left the page's preference at (the app's screen tests reduce it).
    window.matchMedia = (query) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
    window.requestAnimationFrame = (cb) => {
      queue.push(cb);
      return queue.length;
    };
    window.cancelAnimationFrame = () => {};
    const flush = () => {
      for (const cb of queue.splice(0, queue.length)) cb(0);
    };
    const move = (target: Element, x: number, y: number) => {
      const ev = new Event("pointermove", { bubbles: true });
      Object.assign(ev, { clientX: x, clientY: y, pointerType: "mouse" });
      target.dispatchEvent(ev);
      flush();
    };
    try {
      function Lit() {
        useSpecularPointer(true);
        return <div className="ac-composer">Composer</div>;
      }
      const view = render(<Lit />);
      const composer = view.container.querySelector(".ac-composer") as HTMLElement;
      let reads = 0;
      Object.defineProperty(composer, "getBoundingClientRect", {
        configurable: true,
        value: () => {
          reads += 1;
          return { left: 100, top: 500, width: 400, height: 60, right: 500, bottom: 560, x: 100, y: 500 };
        },
      });
      let writes = 0;
      const set = composer.style.setProperty.bind(composer.style);
      composer.style.setProperty = (name: string, value: string | null, priority?: string) => {
        if (name.startsWith("--spec")) writes += 1;
        set(name, value, priority);
      };
      move(composer, 150, 520);
      // The size watcher's first answer comes after observing: the box is read once more, then kept.
      await settle(1);
      move(composer, 160, 520);
      const settled = reads;
      for (let x = 170; x < 270; x += 10) move(composer, x, 530);
      expect(reads).toBe(settled);
      expect(composer.style.getPropertyValue("--spec-x")).toBe("160px");
      expect(composer.style.getPropertyValue("--spec-y")).toBe("30px");
      const before = writes;
      move(composer, 261, 531);
      expect(writes).toBe(before);
      document.dispatchEvent(new Event("scroll"));
      move(composer, 200, 540);
      expect(reads).toBe(settled + 1);
      expect(composer.style.getPropertyValue("--spec-x")).toBe("100px");
      expect(composer.getAttribute("data-spec-hot")).toBe("1");
    } finally {
      window.requestAnimationFrame = own.raf;
      window.cancelAnimationFrame = own.cancel;
      window.matchMedia = own.match;
    }
  });
});
