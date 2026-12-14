import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { measureIndicator, useSlidingIndicator, useSpecularPointer } from "../src/components/lab/lab-motion";

afterEach(() => cleanup());

function mockBox(el: Element, rect: { left: number; top: number; width: number; height: number }) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }),
  });
}

function pointerMove(target: Element, opts: { clientX: number; clientY: number; pointerType?: string }) {
  const ev = new Event("pointermove", { bubbles: true, cancelable: true });
  Object.assign(ev, {
    clientX: opts.clientX,
    clientY: opts.clientY,
    pointerType: opts.pointerType ?? "mouse",
  });
  target.dispatchEvent(ev);
}

describe("lab-motion helpers", () => {
  test("measureIndicator measures x and y axis using offset metrics and bounding rect fallback", () => {
    const container = document.createElement("div");
    const first = document.createElement("button");
    const second = document.createElement("button");
    second.setAttribute("aria-selected", "true");
    container.append(first, second);

    Object.defineProperty(second, "offsetParent", { configurable: true, value: container });
    Object.defineProperty(second, "offsetLeft", { configurable: true, value: 48 });
    Object.defineProperty(second, "offsetWidth", { configurable: true, value: 64 });
    expect(measureIndicator(container, '[aria-selected="true"]', "x")).toEqual({ pos: 48, size: 64 });

    mockBox(container, { left: 100, top: 200, width: 56, height: 220 });
    Object.defineProperty(container, "scrollTop", { configurable: true, value: 12 });
    Object.defineProperty(second, "offsetParent", { configurable: true, value: null });
    mockBox(second, { left: 108, top: 264, width: 40, height: 40 });
    expect(measureIndicator(container, '[aria-selected="true"]', "y")).toEqual({ pos: 76, size: 40 });

    expect(measureIndicator(container, '[data-missing="true"]', "x")).toBeNull();
  });

  test("useSlidingIndicator tracks initial snap then glides on active attribute change", async () => {
    function TabsProbe({ activeId }: { activeId: string }) {
      const ref = useRef<HTMLDivElement>(null);
      const state = useSlidingIndicator(ref, '[role="tab"][aria-selected="true"]', "x", true, [activeId]);
      return (
        <div
          ref={ref}
          data-active={String(state.active)}
          data-pos={String(state.pos)}
          data-size={String(state.size)}
          data-glide={String(state.glide)}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeId === "a"}
            ref={(el) => {
              if (!el) return;
              Object.defineProperty(el, "offsetParent", { configurable: true, value: ref.current });
              Object.defineProperty(el, "offsetLeft", { configurable: true, value: 6 });
              Object.defineProperty(el, "offsetWidth", { configurable: true, value: 44 });
            }}
          >
            Todas
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeId === "b"}
            ref={(el) => {
              if (!el) return;
              Object.defineProperty(el, "offsetParent", { configurable: true, value: ref.current });
              Object.defineProperty(el, "offsetLeft", { configurable: true, value: 58 });
              Object.defineProperty(el, "offsetWidth", { configurable: true, value: 72 });
            }}
          >
            Não lidas
          </button>
        </div>
      );
    }

    const view = render(<TabsProbe activeId="a" />);
    const host = view.container.firstElementChild as HTMLElement;
    expect(host.dataset.active).toBe("true");
    expect(host.dataset.pos).toBe("6");
    expect(host.dataset.size).toBe("44");
    expect(host.dataset.glide).toBe("false");

    await act(async () => {
      view.rerender(<TabsProbe activeId="b" />);
    });
    expect(host.dataset.active).toBe("true");
    expect(host.dataset.pos).toBe("58");
    expect(host.dataset.size).toBe("72");
    expect(host.dataset.glide).toBe("true");
  });

  test("useSpecularPointer updates coordinates for mouse moves, clears on handoff/unmount, and honors reduced motion", () => {
    const origRaf = window.requestAnimationFrame;
    const origCancel = window.cancelAnimationFrame;
    const origMatch = window.matchMedia;
    let reduced = false;
    const queue: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (cb) => {
      queue.push(cb);
      return queue.length;
    };
    window.cancelAnimationFrame = (id) => {
      queue.splice(Math.max(0, id - 1), 1);
    };
    window.matchMedia = (query) =>
      ({
        matches: query.includes("prefers-reduced-motion") ? reduced : false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;

    const flushRaf = () => {
      const pending = queue.splice(0, queue.length);
      for (const cb of pending) cb(0);
    };

    try {
      function SpecularHarness({ enabled }: { enabled: boolean }) {
        useSpecularPointer(enabled);
        return (
          <div>
            <a className="lab-mural__tile" href="#tile">
              Tile
            </a>
            <div className="ac-composer">Composer</div>
          </div>
        );
      }

      const view = render(<SpecularHarness enabled />);
      const tile = view.container.querySelector<HTMLElement>(".lab-mural__tile");
      const composer = view.container.querySelector<HTMLElement>(".ac-composer");
      if (!tile || !composer) throw new Error("Missing specular test targets");
      mockBox(tile, { left: 20, top: 40, width: 128, height: 100 });
      mockBox(composer, { left: 300, top: 500, width: 520, height: 64 });

      pointerMove(tile, { clientX: 84, clientY: 90, pointerType: "touch" });
      flushRaf();
      expect(tile.getAttribute("data-spec-hot")).toBeNull();

      pointerMove(tile, { clientX: 84, clientY: 90, pointerType: "mouse" });
      flushRaf();
      expect(tile.getAttribute("data-spec-hot")).toBe("1");
      expect(tile.style.getPropertyValue("--spec-x")).toBe("64px");
      expect(tile.style.getPropertyValue("--spec-y")).toBe("50px");

      pointerMove(composer, { clientX: 360, clientY: 530, pointerType: "mouse" });
      flushRaf();
      expect(tile.getAttribute("data-spec-hot")).toBeNull();
      expect(composer.getAttribute("data-spec-hot")).toBe("1");
      expect(composer.style.getPropertyValue("--spec-x")).toBe("60px");
      expect(composer.style.getPropertyValue("--spec-y")).toBe("30px");

      view.rerender(<SpecularHarness enabled={false} />);
      expect(composer.getAttribute("data-spec-hot")).toBeNull();

      reduced = true;
      view.rerender(<SpecularHarness enabled />);
      pointerMove(tile, { clientX: 50, clientY: 60, pointerType: "mouse" });
      flushRaf();
      expect(tile.getAttribute("data-spec-hot")).toBeNull();
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancel;
      window.matchMedia = origMatch;
    }
  });
});
