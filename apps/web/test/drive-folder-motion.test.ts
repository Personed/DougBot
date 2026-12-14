import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import path from "node:path";
import { followPointer, restPointer } from "@/components/drive/DriveFolders";

/**
 * The Drive's folder cards (the owner, 5 December 2026): an aurora that turns, drifts and leans toward the pointer.
 * With reduced motion nothing of it moves: no loop, no follow, no lean or lift.
 */
const css = await Bun.file(path.join(import.meta.dir, "../src/pages/drive.css")).text();
const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the `@media (prefers-reduced-motion: reduce)` block that holds the folder cards' rules. */
function reduceBlock() {
  const starts = [...plain.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{/g)];
  for (const m of starts) {
    let depth = 1;
    let i = (m.index ?? 0) + m[0].length;
    const from = i;
    while (depth > 0 && i < plain.length) {
      if (plain[i] === "{") depth++;
      else if (plain[i] === "}") depth--;
      i++;
    }
    const body = plain.slice(from, i - 1);
    if (body.includes(".drive-folder")) return body;
  }
  return "";
}

const rulesIn = (text: string) =>
  [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: (m[1] ?? "").trim(), body: m[2] ?? "" }));

describe("Drive folder cards and reduced motion", () => {
  test("every looping animation of the card is turned off under reduced motion", () => {
    const looping = rulesIn(plain).filter(
      (r) => r.selectors.includes(".drive-folder") && /animation:[^;]*infinite/.test(r.body),
    );
    expect(looping.length).toBeGreaterThanOrEqual(4);
    const reduce = rulesIn(reduceBlock());
    for (const r of looping) {
      const off = reduce.some((x) => x.selectors === r.selectors && /animation:\s*none/.test(x.body));
      expect(`${r.selectors}: ${off ? "off" : "still loops"}`).toBe(`${r.selectors}: off`);
    }
  });

  test("the pointer's lean, the ↗'s turn and the card's lift stay still under reduced motion", () => {
    const reduce = rulesIn(reduceBlock());
    const drift = reduce.find((r) => r.selectors === ".drive-folder__drift");
    expect(drift?.body).toMatch(/transform:\s*none/);
    expect(drift?.body).toMatch(/transition:\s*none/);
    const still = reduce.find((r) => r.selectors.includes(".drive-folder:hover"));
    expect(still?.selectors).toContain(".drive-folder__go");
    expect(still?.body).toMatch(/transform:\s*none/);
  });

  test("cards out of sight pause their aurora", () => {
    expect(plain).toMatch(/\.drive-folder\[data-asleep\][^{]*\{\s*animation-play-state:\s*paused/);
  });

  describe("followPointer", () => {
    let media: ReturnType<typeof spyOn> | null = null;
    afterEach(() => {
      media?.mockRestore();
      media = null;
    });
    const card = () => {
      const el = document.createElement("li");
      el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
      return el;
    };
    const prefers = (reduce: boolean) => {
      media = spyOn(window, "matchMedia").mockImplementation(
        (q: string) =>
          ({
            matches: reduce && q.includes("reduce"),
            media: q,
            addEventListener: () => {},
            removeEventListener: () => {},
          }) as unknown as MediaQueryList,
      );
    };

    test("leans up to ±22 px toward a mouse, and goes home when it leaves", () => {
      prefers(false);
      const el = card();
      followPointer(el, { clientX: 400, clientY: 0, pointerType: "mouse" });
      expect(el.style.getPropertyValue("--fold-x")).toBe("22.0px");
      expect(el.style.getPropertyValue("--fold-y")).toBe("-22.0px");
      followPointer(el, { clientX: 150, clientY: 50, pointerType: "mouse" });
      expect(el.style.getPropertyValue("--fold-x")).toBe("11.0px");
      restPointer(el);
      expect(el.style.getPropertyValue("--fold-x")).toBe("");
    });

    test("stays still with reduced motion and for touch", () => {
      prefers(true);
      const el = card();
      followPointer(el, { clientX: 400, clientY: 0, pointerType: "mouse" });
      expect(el.style.getPropertyValue("--fold-x")).toBe("");
      media?.mockRestore();
      prefers(false);
      followPointer(el, { clientX: 400, clientY: 0, pointerType: "touch" });
      expect(el.style.getPropertyValue("--fold-x")).toBe("");
    });
  });
});
