import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createElement, useState } from "react";
import { useNearScreen } from "@/components/blocks/near-screen";

class Observed {
  static all: Observed[] = [];
  element: Element | null = null;
  constructor(readonly callback: IntersectionObserverCallback) {
    Observed.all.push(this);
  }
  observe(element: Element) {
    this.element = element;
  }
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds = [];
}

function Probe() {
  const [shown, setShown] = useState(false);
  const { ref, near } = useNearScreen<HTMLDivElement>();
  return createElement(
    "button",
    { type: "button", onClick: () => setShown(true) },
    shown ? createElement("span", { ref, "data-target": true }) : null,
    near ? "near" : "far",
  );
}

afterEach(() => {
  cleanup();
  Observed.all = [];
});

describe("useNearScreen", () => {
  test("follows a target that appears only after the first render", () => {
    const original = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = Observed as unknown as typeof IntersectionObserver;
    try {
      const view = render(createElement(Probe));
      expect(Observed.all).toHaveLength(0);
      const button = view.container.querySelector("button");
      if (!button) throw new Error("button missing");
      fireEvent.click(button);
      expect(Observed.all).toHaveLength(1);
      expect(Observed.all[0]?.element).toBe(view.container.querySelector("[data-target]"));
      act(() => {
        Observed.all[0]?.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      expect(view.container.textContent).toContain("near");
    } finally {
      globalThis.IntersectionObserver = original;
    }
  });
});
