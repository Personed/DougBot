import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import {
  joinBotBudget,
  RELEASE_OFFSCREEN_MS,
  resetBotBudget,
  seeBotFace,
} from "../../../packages/ui/src/components/bot-budget";
import { Composer } from "../../../packages/ui/src/components/Composer";
import { atRule, declarations, rules, topLevel } from "./built-css";

const ROOT = path.join(import.meta.dir, "../../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const settle = () => new Promise<void>((r) => queueMicrotask(r));

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});
// The budget is one per page: these tests start their own and leave none behind for the next file's stand-in observer.
beforeAll(resetBotBudget);
afterAll(resetBotBudget);

describe("a bot at work bobs on its own box, on the compositor", () => {
  const doug = read("packages/ui/src/styles/doug.css");
  const BOX = '.ac-bot:not(.ac-bot--vivo, .ac-bot--photo, .ac-bot--logo)[data-estado="trabalhando"]';

  test("db-corpo moves the face's HTML box, never the SVG inside it", () => {
    const moving = rules(doug).filter((r) =>
      r.declarations.some(([p, v]) => p === "animation" && /\bdb-corpo\b/.test(v)),
    );
    expect(moving.flatMap((r) => r.selectors).some((s) => /trabalhando"?\]\s*>\s*svg/.test(s))).toBe(false);
    const motion = atRule(doug, "@media (prefers-reduced-motion: no-preference)");
    const own = declarations(motion, BOX);
    expect(own).toContainEqual(["transform-origin", "50% 85%"]);
    expect(own.find(([p]) => p === "animation")?.[1]).toMatch(/^db-corpo 1\.6s .* infinite$/);
    // Only where motion is welcome: nothing at the top level moves it.
    expect(declarations(topLevel(doug), BOX)).toEqual([]);
  });

  test("less motion stills it, and the pauses off screen and away still reach the box", () => {
    const still = atRule(doug, "@media (prefers-reduced-motion: reduce)");
    expect(declarations(still, '.ac-bot[data-estado="trabalhando"]')).toContainEqual(["animation", "none"]);
    // The shared observer's pause holds every loop under a face (avatar-motion.ts), the box included.
    expect(declarations(doug, ".ac-avatar[data-offscreen] *").some(([p]) => p === "animation-play-state")).toBe(true);
    const desktop = read("apps/web/src/desktop.css");
    expect(desktop).toContain('html[data-sight="away"] *,');
    expect(desktop).toContain('html[data-sight="hidden"] *,');
  });
});

describe("the conversation follows its scroll at most once a frame", () => {
  const src = read("apps/web/src/pages/ChannelPage.tsx");

  test("the list hands its scroll to one gate and the reads run in followScroll", () => {
    expect(src).toContain("onScroll={(e) => followScrollEvent(e.currentTarget)}");
    const follow = src.slice(src.indexOf("const followScroll = "), src.indexOf("const followScrollRef"));
    for (const word of [
      "el.scrollTop",
      "el.clientHeight",
      "el.scrollHeight",
      "measureFarMetrics(gap, height)",
      "datePill.current?.poke()",
      "loadOlder()",
      "letGo()",
      "markRead()",
      "setHold(false)",
    ])
      expect(follow).toContain(word);
    // The gesture is read at the time of the scroll, not of the frame that follows it.
    expect(follow).toContain("at - lastGesture.current < GESTURE_MS");
    expect(follow).toContain("at - lastUpGesture.current < GESTURE_MS");
    const gate = src.slice(src.indexOf("const scrollGate"), src.indexOf("const openedAt"));
    expect(gate).toContain("requestAnimationFrame(");
    expect(gate).toContain("cancelAnimationFrame(");
    expect(gate).toContain("followScrollRef.current(el, gate.at)");
  });

  test("the round button's state is set only when it changes", () => {
    expect(src).toMatch(/const setFar = \(on: boolean\) => \{\s*if \(farRef\.current === on\) return;/);
  });
});

describe("the phone's lab page and the composer", () => {
  test("on a phone the lab's page keeps its glass paint but drops its 40px backdrop blur", () => {
    const lab = read("apps/web/src/lab.css");
    const phone = atRule(lab, "@media (max-width: 760px)");
    const own = declarations(phone, 'html[data-shape="lab"] .shell__pages::before');
    expect(own).toContainEqual(["backdrop-filter", "none"]);
    expect(own).toContainEqual(["-webkit-backdrop-filter", "none"]);
    expect(own.some(([p]) => p === "content")).toBe(false);
  });

  test("the composer's buttons are read from the box's attributes where no test pins a :has()", () => {
    const vidro = read("packages/ui/src/styles/vidro.css");
    expect(vidro).not.toContain(".ac-composer:has(.ac-composer__mic)");
    expect(vidro).not.toMatch(/\.ac-composer\[data-trailing\]:has\(/);
    expect(vidro).toContain(".ac-composer[data-trailing][data-sendable] .ac-composer__trailing");
    expect(vidro).toContain(".ac-composer[data-mic] .ac-composer__send:not([data-ready])");
  });

  test("the box says it can send exactly when its send button is ready", async () => {
    function Box() {
      const [value, setValue] = useState("");
      return <Composer value={value} onChange={setValue} onSend={() => {}} label="Mensagem" sendLabel="Enviar" />;
    }
    const { container } = render(<Box />);
    const box = container.querySelector(".ac-composer") as HTMLElement;
    const send = () => container.querySelector(".ac-composer__send") as HTMLElement;
    expect(box.hasAttribute("data-sendable")).toBe(false);
    expect(send().hasAttribute("data-ready")).toBe(false);
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Mensagem"), { target: { value: "oi" } });
    });
    expect(box.hasAttribute("data-sendable")).toBe(true);
    expect(send().hasAttribute("data-ready")).toBe(true);
    expect(box.hasAttribute("data-mic")).toBe(Boolean(container.querySelector(".ac-composer__mic")));
  });
});

describe("a face at rest out of view gives its living body back", () => {
  const face = () => document.createElement("span");

  test("past RELEASE_OFFSCREEN_MS out of view it is told still, and back in view it gets its tier again", async () => {
    jest.useFakeTimers();
    const el = face();
    const seen: string[] = [];
    const j = joinBotBudget(el, 0, (t) => seen.push(t));
    try {
      seeBotFace(el, true);
      await settle();
      expect(seen.at(-1)).toBe("vidro");
      seeBotFace(el, false);
      jest.advanceTimersByTime(RELEASE_OFFSCREEN_MS - 1);
      expect(seen.at(-1)).toBe("vidro");
      jest.advanceTimersByTime(1);
      expect(seen.at(-1)).toBe("parado");
      expect(j.tier).toBe("parado");
      seeBotFace(el, true);
      await settle();
      expect(seen.at(-1)).toBe("vidro");
      expect(j.tier).toBe("vidro");
    } finally {
      j.stop();
    }
  });

  test("a face scrolled past and back before the delay, and a face at work, keep their body", async () => {
    jest.useFakeTimers();
    const resting = face();
    const working = face();
    const restSeen: string[] = [];
    const workSeen: string[] = [];
    const a = joinBotBudget(resting, 0, (t) => restSeen.push(t));
    const b = joinBotBudget(working, 4, (t) => workSeen.push(t));
    try {
      seeBotFace(resting, true);
      seeBotFace(working, true);
      await settle();
      seeBotFace(resting, false);
      seeBotFace(working, false);
      jest.advanceTimersByTime(RELEASE_OFFSCREEN_MS / 2);
      seeBotFace(resting, true);
      await settle();
      jest.advanceTimersByTime(RELEASE_OFFSCREEN_MS * 2);
      expect(restSeen).not.toContain("parado");
      expect(workSeen).not.toContain("parado");
      // At rest again while out of view: it may go then.
      seeBotFace(resting, false);
      b.setPriority(0);
      jest.advanceTimersByTime(RELEASE_OFFSCREEN_MS);
      expect(restSeen.at(-1)).toBe("parado");
      expect(workSeen.at(-1)).toBe("parado");
    } finally {
      a.stop();
      b.stop();
    }
  });
});
