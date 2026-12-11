import { describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { appDrawn, holdBootCover } from "../src/lib/boot-cover";

/** A page as index.html leaves it: `#root` empty and the boot screen beside it, already on screen. */
function page(opacity = "1") {
  document.body.innerHTML =
    '<div id="root"></div><div class="boot" aria-hidden="true"><div class="boot__ghost"></div></div>';
  const root = document.getElementById("root") as HTMLElement;
  const cover = document.querySelector(".boot") as HTMLElement;
  cover.style.opacity = opacity;
  const later: (() => void)[] = [];
  const env = {
    frame: (run: () => void) => run(),
    later: (run: () => void) => void later.push(run),
    still: () => false,
  };
  return { root, cover, later, env };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the boot screen over the app", () => {
  test("stays while the app shows nothing, or only the workspace's opening", async () => {
    const { root, cover, env } = page();
    holdBootCover(root, env);
    root.innerHTML = '<div class="sky-boot vd-boot"></div>';
    await settle();
    expect(cover.isConnected).toBe(true);
    expect(cover.style.opacity).toBe("1");
  });

  test("fades into the app once it draws something of its own, then goes", async () => {
    const { root, cover, later, env } = page();
    holdBootCover(root, env);
    root.innerHTML = '<div class="shell"><aside class="sidebar"></aside></div>';
    await settle();
    expect(cover.style.opacity).toBe("0");
    expect(cover.style.transition).toContain("opacity");
    expect(cover.style.pointerEvents).toBe("none");
    for (const run of later) run();
    expect(cover.isConnected).toBe(false);
  });

  test("one not on screen yet (a fast load) goes at once, without a fade", async () => {
    const { root, cover, env } = page("0");
    holdBootCover(root, env);
    root.innerHTML = "<main></main>";
    await settle();
    expect(cover.isConnected).toBe(false);
  });

  test("a boot that failed keeps its box: it says what happened", () => {
    const { root, cover, env } = page();
    cover.innerHTML = '<div class="boot__box" role="alert"></div>';
    holdBootCover(root, env)();
    expect(cover.isConnected).toBe(true);
  });

  test("what counts as drawn", () => {
    const root = document.createElement("div");
    expect(appDrawn(root)).toBe(false);
    root.innerHTML = '<div class="sky-boot"></div>';
    expect(appDrawn(root)).toBe(false);
    root.innerHTML = "<main></main>";
    expect(appDrawn(root)).toBe(true);
  });
});
