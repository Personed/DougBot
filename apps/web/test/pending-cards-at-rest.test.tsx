import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { cleanup, render } from "@testing-library/react";
import { type DockOption, sameOptions, touchesOptions } from "../src/components/ask-dock-options";
import { RequestCard, watchedHeights } from "../src/components/RequestCard";

/*
 * Twelve pending cards froze a good computer: each one's Doug redrew at 60 fps, the dock over the composer read the
 * card's buttons again on its changes, and every card had an observer of its own. At rest, nothing of that runs.
 */

afterEach(() => cleanup());

const option = (key: string, button: HTMLButtonElement): DockOption => ({
  key,
  label: key,
  button,
  press: () => {},
});

describe("the dock above the composer, while its card's Doug redraws", () => {
  test("a change inside the card's decoration (the Doug on its edge) never reads the buttons again", () => {
    const card = document.createElement("div");
    const peek = document.createElement("span");
    peek.className = "rq__peek";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.appendChild(path);
    peek.appendChild(svg);
    const foot = document.createElement("div");
    foot.className = "rq__foot";
    const text = document.createTextNode("Aprovar");
    foot.appendChild(text);
    card.append(peek, foot);

    expect(touchesOptions([{ target: path }, { target: svg }, { target: peek }])).toBe(false);
    expect(touchesOptions([{ target: path }, { target: foot }])).toBe(true);
    // A text node's change counts by its parent.
    expect(touchesOptions([{ target: text }])).toBe(true);
    expect(touchesOptions([])).toBe(false);
  });

  test("the same buttons read again are no new state: same words, same places, same elements", () => {
    const a = document.createElement("button");
    const b = document.createElement("button");
    expect(
      sameOptions([option("0:Aprovar", a), option("1:Recusar", b)], [option("0:Aprovar", a), option("1:Recusar", b)]),
    ).toBe(true);
    expect(sameOptions([option("0:Aprovar", a)], [option("0:Aprovar", b)])).toBe(false);
    expect(sameOptions([option("0:Aprovar", a)], [option("0:Aprovar", a), option("1:Recusar", b)])).toBe(false);
    expect(sameOptions([option("0:Aprovar", a)], [option("0:Aprovado", a)])).toBe(false);
  });
});

describe("waiting cards' heights", () => {
  test("one shared observer watches every waiting card, and lets each go when it ends or leaves", () => {
    const made: unknown[] = [];
    const g = globalThis as unknown as { ResizeObserver?: unknown };
    const was = g.ResizeObserver;
    const watched = new Set<Element>();
    g.ResizeObserver = class {
      constructor() {
        made.push(this);
      }
      observe(el: Element) {
        watched.add(el);
      }
      unobserve(el: Element) {
        watched.delete(el);
      }
      disconnect() {
        watched.clear();
      }
    };
    try {
      const card = (id: string, ended?: boolean) => (
        <RequestCard
          key={id}
          id={id}
          kind="approval"
          agent={undefined}
          label="Pedido de autorização"
          mine
          ended={ended}
          actions={<button type="button">Aprovar</button>}
          what="Rodar comando"
        />
      );
      const ids = Array.from({ length: 12 }, (_, i) => `w${i}`);
      const { rerender, unmount } = render(<div>{ids.map((id) => card(id))}</div>);
      const before = watchedHeights();
      expect(before).toBeGreaterThanOrEqual(12);
      expect(made.length).toBeLessThanOrEqual(1);
      rerender(<div>{ids.map((id, i) => card(id, i < 4))}</div>);
      expect(watchedHeights()).toBe(before - 4);
      unmount();
      expect(watchedHeights()).toBe(before - 12);
    } finally {
      g.ResizeObserver = was;
    }
  });
});
