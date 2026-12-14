import { type CSSProperties, type RefObject, useEffect, useRef } from "react";
import { cx } from "../cx";
import { idleBlink } from "../motion/doug-face";
import {
  APPROVE,
  approveFrame,
  byeFrame,
  CARRY,
  CHEER,
  carryFrame,
  cheerFrame,
  LOST,
  lookAt,
  lostFrame,
  napFrame,
  nextBlinkIn,
  PEEK_BOX,
  PLUG,
  peekPose,
  plugFrame,
  READY,
  readyFrame,
  SEEK,
  SIDE,
  searchFrame,
  sideFrame,
  themeFrame,
  WALKER,
  walkerFrame,
} from "../motion/doug-scenes";
import { PEEK } from "../motion/doug-walk";
import { createDougHead, DOUG_GROUND_URI, DOUG_NIGHT_URI, el } from "../stage/doug-stage";

/**
 * The Doug's small scenes around the app (docs/adr/doug-0060-animations.md, addendum 2026-11-30), each an SVG built
 * once and painted from `motion/doug-scenes` by one requestAnimationFrame clock: transform, opacity and the eyes'
 * paths only. With prefers-reduced-motion each draws one still frame. Decoration: the words beside them say it all.
 */

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches === true;
let scenes = 0;

/**
 * Paints the frame `ms` after the scene mounted; true when it is over (no more frames), false for the next frame, or a
 * number of ms the frame stays as it is (a waiting Doug between blinks): the clock sleeps that long instead of asking
 * for sixty frames a second that paint the same thing.
 */
type Painter = (ms: number, reduced: boolean) => boolean | number;

/** Below this a sleep is not worth a timer: the next frame is asked for. */
const SLEEP_FROM_MS = 32;

/** What the clock does after a frame said `said`: stop, sleep that long, or ask for the next frame. */
export function sceneNext(said: boolean | number, reduced: boolean): "stop" | "frame" | number {
  if (said === true || reduced) return "stop";
  if (typeof said === "number" && said >= SLEEP_FROM_MS) return said;
  return "frame";
}

const pageHidden = () =>
  typeof document !== "undefined" &&
  (document.hidden === true || document.documentElement?.hasAttribute("data-window-hidden") === true);

const windowHiddenListeners = new Set<() => void>();
let windowHiddenObserver: MutationObserver | null = null;

function subscribeWindowHidden(cb: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver !== "function" || !document.documentElement) {
    return () => {};
  }
  windowHiddenListeners.add(cb);
  if (!windowHiddenObserver) {
    windowHiddenObserver = new MutationObserver(() => {
      for (const listener of windowHiddenListeners) listener();
    });
    windowHiddenObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-window-hidden"],
    });
  }
  return () => {
    windowHiddenListeners.delete(cb);
    if (windowHiddenListeners.size === 0 && windowHiddenObserver) {
      windowHiddenObserver.disconnect();
      windowHiddenObserver = null;
    }
  };
}

/**
 * Builds the scene in the SVG once (`build` returns its painter, and what to undo when it goes), then paints until the
 * painter says it is over, or once with reduced motion. Off screen or in a hidden tab it asks for nothing.
 */
function useScene(
  build: (svg: SVGSVGElement, id: string) => Painter | { paint: Painter; dispose: () => void },
  /** What rebuilds the scene when it changes (a workspace's logo); the scene is built once otherwise. */
  rebuild = "",
) {
  const ref = useRef<SVGSVGElement>(null);
  const builder = useRef(build);
  builder.current = build;
  useEffect(() => {
    void rebuild;
    const svg = ref.current;
    if (!svg) return;
    svg.replaceChildren();
    const built = builder.current(svg, `dsc${++scenes}`);
    const paint = typeof built === "function" ? built : built.paint;
    const reduced = reducedMotion();
    const start = performance.now();
    let asked = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Off screen (scrolled away, a closed panel) no frame is asked for; back in view it goes on from where the time is.
    let seen = true;
    const stop = () => {
      cancelAnimationFrame(asked);
      asked = 0;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const tick = () => {
      asked = 0;
      timer = undefined;
      const next = sceneNext(paint(performance.now() - start, reduced), reduced);
      if (next === "stop" || !seen || pageHidden()) return;
      if (next === "frame") asked = requestAnimationFrame(tick);
      else timer = setTimeout(tick, next);
    };
    // A wake (a decision, back in view) paints now, cutting a sleep short.
    const wake = () => {
      if (asked) return;
      stop();
      tick();
    };
    wakers.set(svg, wake);
    const watch =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            seen = entries.some((e) => e.isIntersecting);
            if (seen) wake();
            else stop();
          })
        : null;
    watch?.observe(svg);
    const onVisibility = () => {
      if (pageHidden()) stop();
      else if (seen) wake();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    const stopHiddenWatch = subscribeWindowHidden(onVisibility);
    tick();
    return () => {
      stop();
      watch?.disconnect();
      stopHiddenWatch();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      wakers.delete(svg);
      if (typeof built !== "function") built.dispose();
      svg.replaceChildren();
    };
  }, [rebuild]);
  return ref;
}

/** Each mounted scene's way to paint again after a change (a decision, waking up) without starting its time over. */
const wakers = new WeakMap<SVGSVGElement, () => void>();
const wakeScene = (svg: SVGSVGElement | null) => {
  if (svg) wakers.get(svg)?.();
};

/** A tile (the logo's green glass) at (0, 0) side 1, with its clip for what is inside it. */
function tileIn(parent: Element, defs: Element, id: string) {
  const clip = el("clipPath", { id: `${id}t` }, defs);
  const clipRect = el("rect", { width: 1, height: 1, rx: 0.28 }, clip);
  const g = el("g", {}, parent);
  el(
    "image",
    { href: DOUG_GROUND_URI, width: 1, height: 1, preserveAspectRatio: "none", "clip-path": `url(#${id}t)` },
    g,
  );
  return { g, clipRect, clip: `url(#${id}t)` };
}

const Svg = ({
  innerRef,
  width,
  height,
  className,
  style,
}: {
  innerRef: RefObject<SVGSVGElement | null>;
  width: number;
  height: number;
  className?: string;
  style?: CSSProperties;
}) => (
  <svg
    ref={innerRef}
    className={cx("db-scene", className)}
    width={width}
    height={height}
    aria-hidden="true"
    focusable="false"
    style={style}
  />
);

/**
 * No connection: asleep in his dimmed tile, "z"s rising; when `awake` turns true (the server answered) he wakes
 * surprised, hops and smiles, the tile lit again. Mounted awake he is the logo at rest; `awake` turning false puts him
 * to sleep again (the sidebar's logo while the person is away).
 */
export function DougNap({
  size = 96,
  awake = false,
  className,
}: {
  size?: number;
  awake?: boolean;
  className?: string;
}) {
  const wokeAt = useRef<number | null>(awake ? Number.NEGATIVE_INFINITY : null);
  const clock = useRef(0);
  const ref = useScene((svg, id) => {
    svg.setAttribute("viewBox", "0 0 1 1");
    svg.setAttribute("overflow", "visible");
    const defs = el("defs", {}, svg);
    const blur = el("filter", { id: `${id}g`, x: "-60%", y: "-60%", width: "220%", height: "220%" }, defs);
    el("feGaussianBlur", { stdDeviation: 0.13 }, blur);
    const glow = el("rect", { class: "db-stage__glow", width: 1, height: 1, rx: 0.28, filter: `url(#${id}g)` }, svg);
    const tile = tileIn(svg, defs, id);
    const head = createDougHead(el("g", { "clip-path": tile.clip }, svg), "black");
    const zz = [0, 1, 2].map(() => {
      const t = el("text", { class: "db-scene__z", "text-anchor": "middle" }, svg);
      t.textContent = "z";
      return t;
    });
    return (ms, reduced) => {
      clock.current = ms;
      const f = napFrame(ms, wokeAt.current, reduced);
      tile.g.setAttribute("opacity", String(f.tileOpacity));
      glow.setAttribute("opacity", String(f.glow));
      head.draw(f.doug, f.eyes);
      zz.forEach((z, i) => {
        const p = f.zz[i];
        z.setAttribute("opacity", String(p?.opacity ?? 0));
        if (p) {
          z.setAttribute("x", String(p.x));
          z.setAttribute("y", String(p.y));
          z.setAttribute("font-size", String(p.size));
        }
      });
      return f.still || false;
    };
  });
  useEffect(() => {
    if (awake && wokeAt.current === null) wokeAt.current = clock.current;
    if (!awake) wokeAt.current = null;
    wakeScene(ref.current);
  }, [awake, ref]);
  return <Svg innerRef={ref} width={size} height={size} className={className} />;
}

/**
 * An empty place: his head over the bottom edge of its box, asleep; a pointer moving on the page wakes him a little
 * and his eyes follow it, until it rests for a few seconds.
 */
export function DougPeek({ alert = false, className }: { alert?: boolean; className?: string }) {
  const alertRef = useRef(alert);
  alertRef.current = alert;
  const ref = useScene((svg, id) => {
    const W = PEEK_BOX;
    svg.setAttribute("viewBox", `0 0 ${W.width} ${W.height}`);
    const defs = el("defs", {}, svg);
    const clip = el("clipPath", { id: `${id}b` }, defs);
    el("rect", { width: W.width, height: W.height }, clip);
    const head = createDougHead(el("g", { "clip-path": `url(#${id}b)` }, svg), "green");
    let rise = 0;
    let lastMove = Number.NEGATIVE_INFINITY;
    let pointer: { x: number; y: number } | null = null;
    let last = 0;
    let cachedBox: DOMRect | null = null;
    const forgetBox = () => {
      cachedBox = null;
    };
    const sizes = typeof ResizeObserver === "function" ? new ResizeObserver(forgetBox) : null;
    sizes?.observe(svg);
    const move = (e: MouseEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
      lastMove = performance.now();
      wakeScene(svg);
    };
    window.addEventListener("pointermove", move, { passive: true });
    // A file dragged over the page moves no pointer: its drag says where it is.
    window.addEventListener("dragover", move, { passive: true });
    window.addEventListener("resize", forgetBox, { passive: true });
    document.addEventListener("scroll", forgetBox, { capture: true, passive: true });
    const paint: Painter = (ms, reduced) => {
      const now = performance.now();
      const awake = alertRef.current || (!reduced && now - lastMove < 4000);
      const dt = Math.min(64, Math.max(0, ms - last));
      last = ms;
      const target = awake ? 1 : 0;
      rise += (target - rise) * (1 - Math.exp(-dt / 140));
      const settled = Math.abs(target - rise) < 0.005;
      if (settled) rise = target;
      const p = peekPose(rise);
      let look = { lookX: 0, lookY: 0 };
      if (awake && pointer) {
        if (!cachedBox) cachedBox = svg.getBoundingClientRect();
        const box = cachedBox;
        const scale = box.width / W.width;
        look = lookAt(pointer.x - (box.left + p.x * scale), pointer.y - (box.top + p.y * scale));
      }
      head.draw(p, { face: alertRef.current ? "surprised" : rise > 0.4 ? "idle" : "sleeping", ...look, blink: 0 });
      if (!settled) return false;
      if (!awake || alertRef.current) return true;
      return Math.max(SLEEP_FROM_MS, 4000 - (now - lastMove));
    };
    return {
      paint,
      dispose: () => {
        sizes?.disconnect();
        window.removeEventListener("pointermove", move);
        window.removeEventListener("dragover", move);
        window.removeEventListener("resize", forgetBox);
        document.removeEventListener("scroll", forgetBox, { capture: true });
      },
    };
  });
  useEffect(() => {
    void alert;
    wakeScene(ref.current);
  }, [alert, ref]);
  return <Svg innerRef={ref} width={PEEK_BOX.width} height={PEEK_BOX.height} className={cx("db-peek", className)} />;
}

/** An agent at work in a conversation: a little Doug walking back and forth. */
export function DougWalker({ className }: { className?: string }) {
  const ref = useScene((svg) => {
    svg.setAttribute("viewBox", `0 0 ${WALKER.width} ${WALKER.height}`);
    svg.setAttribute("overflow", "visible");
    const head = createDougHead(svg, "green");
    return (ms, reduced) => {
      const f = walkerFrame(ms, reduced);
      head.draw(f.doug, f.eyes);
      return false;
    };
  });
  return <Svg innerRef={ref} width={WALKER.width} height={WALKER.height} className={className} />;
}

/** A page not found: he walks in, looks both ways, a "?", and walks off; again after a pause. */
export function DougLost({ className }: { className?: string }) {
  const ref = useScene((svg, id) => {
    svg.setAttribute("viewBox", `0 0 ${LOST.width} ${LOST.height}`);
    const defs = el("defs", {}, svg);
    const blur = el("filter", { id: `${id}f`, x: "-60%", y: "-200%", width: "220%", height: "500%" }, defs);
    el("feGaussianBlur", { stdDeviation: 4 }, blur);
    const floor = el(
      "ellipse",
      { class: "db-stage__floor", cy: LOST.floor + 3, rx: 24, ry: 4, filter: `url(#${id}f)` },
      svg,
    );
    const head = createDougHead(svg, "green");
    const ask = el("text", { class: "db-scene__ask", "text-anchor": "middle", "font-size": 26 }, svg);
    ask.textContent = "?";
    return (ms, reduced) => {
      const f = lostFrame(ms, reduced);
      floor.setAttribute("opacity", String(f.doug ? 0.4 * f.opacity * f.floor : 0));
      if (f.doug) {
        floor.setAttribute("cx", String(f.doug.x));
        floor.setAttribute("rx", String(24 * Math.max(0.4, f.floor)));
        head.draw(f.doug, f.eyes, f.opacity);
        ask.setAttribute("x", String(f.doug.x + 34));
        ask.setAttribute("y", String(f.doug.y - 30));
      } else head.draw({ x: 0, y: 0, size: 1, turn: 0, squashX: 1, squashY: 1 }, f.eyes, 0);
      ask.setAttribute("opacity", String(f.ask));
      return false;
    };
  });
  return <Svg innerRef={ref} width={LOST.width} height={LOST.height} className={className} />;
}

/**
 * A workspace made: he rises into his tile and smiles, the tile turns into the workspace's own icon (`logo`, else its
 * `initial` on the tile's color), with lime confetti. `onDone` when it has played.
 */
export function DougReady({
  size = 96,
  logo,
  initial,
  onDone,
}: {
  size?: number;
  logo?: string | null;
  initial: string;
  onDone?: () => void;
}) {
  const done = useRef(onDone);
  done.current = onDone;
  const ref = useScene(
    (svg, id) => {
      svg.setAttribute("viewBox", "0 0 1 1");
      svg.setAttribute("overflow", "visible");
      const defs = el("defs", {}, svg);
      const turning = el("g", {}, svg);
      const tile = tileIn(turning, defs, id);
      const head = createDougHead(el("g", { "clip-path": tile.clip }, turning), "black");
      const theirs = el("g", { display: "none" }, turning);
      if (logo)
        el(
          "image",
          { href: logo, width: 1, height: 1, preserveAspectRatio: "xMidYMid slice", "clip-path": tile.clip },
          theirs,
        );
      else {
        el("rect", { class: "db-scene__their-tile", width: 1, height: 1, rx: 0.28 }, theirs);
        const letter = el(
          "text",
          { class: "db-scene__initial", x: 0.5, y: 0.66, "text-anchor": "middle", "font-size": 0.5 },
          theirs,
        );
        letter.textContent = initial;
      }
      const bits = Array.from({ length: 26 }, (_, i) =>
        el(
          "rect",
          {
            class: i % 3 === 0 ? "db-scene__bit db-scene__bit--light" : "db-scene__bit",
            width: 0.06,
            height: 0.03,
            rx: 0.01,
          },
          svg,
        ),
      );
      let told = false;
      return (ms, reduced) => {
        const f = readyFrame(ms, reduced);
        turning.setAttribute("transform", `translate(0.5 0.5) scale(${f.tileTurn} 1) translate(-0.5 -0.5)`);
        tile.g.setAttribute("display", f.theirs ? "none" : "inline");
        theirs.setAttribute("display", f.theirs ? "inline" : "none");
        if (f.doug) head.draw(f.doug, f.eyes);
        else head.draw({ x: 0, y: 0, size: 1, turn: 0, squashX: 1, squashY: 1 }, f.eyes, 0);
        bits.forEach((b, i) => {
          const c = f.confetti[i];
          b.setAttribute("opacity", String(c?.opacity ?? 0));
          if (c) b.setAttribute("transform", `translate(${c.x} ${c.y}) rotate(${c.turn})`);
        });
        const over = reduced || ms >= READY.length;
        if (over && !told) {
          told = true;
          done.current?.();
        }
        return over;
      };
    },
    `${logo ?? ""}|${initial}`,
  );
  return <Svg innerRef={ref} width={size} height={size} />;
}

/** A task done on a board: he rises in the card's corner, smiles and sinks back; `onDone` after. */
export function DougCheer({ onDone, className }: { onDone?: () => void; className?: string }) {
  const done = useRef(onDone);
  done.current = onDone;
  const ref = useScene((svg) => {
    svg.setAttribute("viewBox", `0 0 ${CHEER.width} ${CHEER.height}`);
    const head = createDougHead(svg, "green");
    return (ms, reduced) => {
      const f = cheerFrame(reduced ? CHEER.length : ms);
      head.draw(f.doug, f.eyes);
      if (f.done) done.current?.();
      return f.done;
    };
  });
  return <Svg innerRef={ref} width={CHEER.width} height={CHEER.height} className={className} />;
}

/** Signing out: the opening backwards, a wink, a hop out and a walk off; `onDone` after. */
export function DougBye({ size = 96, onDone }: { size?: number; onDone?: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  const ref = useScene((svg, id) => {
    svg.setAttribute("viewBox", "0 0 1 1");
    svg.setAttribute("overflow", "visible");
    const defs = el("defs", {}, svg);
    const tile = tileIn(svg, defs, id);
    const green = createDougHead(svg, "green");
    const black = createDougHead(el("g", { "clip-path": tile.clip }, svg), "black");
    let told = false;
    return (ms, reduced) => {
      const f = byeFrame(ms, reduced);
      tile.g.setAttribute("opacity", String(f.tileOpacity));
      if (f.doug) {
        green.draw(f.doug, f.eyes, f.outside * f.opacity);
        black.draw(f.doug, f.eyes, f.opacity);
      }
      if (f.done && !told) {
        told = true;
        done.current?.();
      }
      return f.done;
    };
  });
  return <Svg innerRef={ref} width={size} height={size} />;
}

/** A new version: he rises over the card's top edge, surprised, then looks down at its button. */
export function DougSide({ className }: { className?: string }) {
  const ref = useScene((svg, id) => {
    svg.setAttribute("viewBox", `0 0 ${SIDE.width} ${SIDE.height}`);
    const defs = el("defs", {}, svg);
    const clip = el("clipPath", { id: `${id}b` }, defs);
    el("rect", { width: SIDE.width, height: SIDE.height }, clip);
    const head = createDougHead(el("g", { "clip-path": `url(#${id}b)` }, svg), "green");
    return (ms, reduced) => {
      const f = sideFrame(ms, reduced);
      head.draw(f.doug, f.eyes);
      return f.still || false;
    };
  });
  return <Svg innerRef={ref} width={SIDE.width} height={SIDE.height} className={className} />;
}

/**
 * The theme turning: his tile goes from the day's green glass to the night's (or back), his eyes shut at the switch,
 * and he goes from black to the green glass head. `onDone` once it has played.
 */
export function DougTheme({ size = 72, toDark, onDone }: { size?: number; toDark: boolean; onDone?: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  const ref = useScene(
    (svg, id) => {
      svg.setAttribute("viewBox", "0 0 1 1");
      svg.setAttribute("overflow", "visible");
      const defs = el("defs", {}, svg);
      const tile = tileIn(svg, defs, id);
      const night = el(
        "image",
        { href: DOUG_NIGHT_URI, width: 1, height: 1, preserveAspectRatio: "none", "clip-path": tile.clip },
        svg,
      );
      const inside = el("g", { "clip-path": tile.clip }, svg);
      const black = createDougHead(inside, "black");
      const green = createDougHead(inside, "green");
      let told = false;
      return (ms, reduced) => {
        const f = themeFrame(ms, toDark, reduced);
        night.setAttribute("opacity", String(f.night));
        black.draw(PEEK, f.eyes, 1);
        green.draw(PEEK, f.eyes, f.night);
        if (f.done && !told) {
          told = true;
          done.current?.();
        }
        return f.done;
      };
    },
    toDark ? "dark" : "light",
  );
  return <Svg innerRef={ref} width={size} height={size} />;
}

/**
 * An approval: waiting, he peeks over the card's top edge looking at its buttons; `decided` approved, he smiles and
 * hops (lime confetti when `celebrate`: a sensitive action), then sinks back under the edge; refused or gone, he sinks.
 */
export function DougApprove({
  decided,
  celebrate = false,
  className,
}: {
  decided: "waiting" | "approved" | "other";
  celebrate?: boolean;
  className?: string;
}) {
  const decidedAt = useRef<number | null>(null);
  const how = useRef(decided);
  const clock = useRef(0);
  const ref = useScene((svg, id) => {
    svg.setAttribute("viewBox", `0 0 ${APPROVE.width} ${APPROVE.height}`);
    svg.setAttribute("overflow", "visible");
    const defs = el("defs", {}, svg);
    // His box clips him at its bottom (the card's top edge), and nowhere else.
    const clip = el("clipPath", { id: `${id}b` }, defs);
    el("rect", { x: -40, y: -60, width: APPROVE.width + 80, height: APPROVE.height + 60 }, clip);
    const head = createDougHead(el("g", { "clip-path": `url(#${id}b)` }, svg), "green");
    const bits = Array.from({ length: 16 }, (_, i) =>
      el(
        "rect",
        { class: i % 3 === 0 ? "db-scene__bit db-scene__bit--light" : "db-scene__bit", width: 5, height: 2.6, rx: 1 },
        svg,
      ),
    );
    return (ms, reduced) => {
      clock.current = ms;
      const f = approveFrame(ms, decidedAt.current, how.current === "approved", celebrate, reduced);
      head.draw(f.doug, f.eyes);
      bits.forEach((b, i) => {
        const c = f.confetti[i];
        b.setAttribute("opacity", String(c?.opacity ?? 0));
        if (c) b.setAttribute("transform", `translate(${c.x} ${c.y}) rotate(${c.turn})`);
      });
      // Waiting and risen, he only blinks: the clock sleeps until the next blink (12 cards were 12 clocks at 60 fps).
      return f.done || f.still;
    };
  });
  useEffect(() => {
    how.current = decided;
    if (decided !== "waiting" && decidedAt.current === null) {
      decidedAt.current = clock.current;
      // Painted again from where its time is: the decided frames follow the waiting ones.
      wakeScene(ref.current);
    }
  }, [decided, ref]);
  return <Svg innerRef={ref} width={APPROVE.width} height={APPROVE.height} className={className} />;
}

/** An app connected: he pulls a lime cable to the app's tile right of the box; plugged in, his eyes smile. */
export function DougPlug({ className }: { className?: string }) {
  const ref = useScene((svg) => {
    svg.setAttribute("viewBox", `0 0 ${PLUG.width} ${PLUG.height}`);
    svg.setAttribute("overflow", "visible");
    const y = PLUG.height / 2;
    const cable = el(
      "path",
      {
        class: "db-scene__cable",
        d: `M50 ${y + 8} C 82 ${y + 34}, 112 ${y - 26}, ${PLUG.width} ${y}`,
        fill: "none",
        "stroke-width": 3,
        "stroke-linecap": "round",
        pathLength: 1,
        "stroke-dasharray": 1,
      },
      svg,
    );
    const head = createDougHead(svg, "green");
    return (ms, reduced) => {
      const f = plugFrame(ms, reduced);
      cable.setAttribute("stroke-dashoffset", String(1 - f.cable));
      svg.toggleAttribute("data-plugged", f.plugged);
      head.draw(f.doug, f.eyes);
      return reduced || ms > PLUG.happyTo + 200;
    };
  });
  return <Svg innerRef={ref} width={PLUG.width} height={PLUG.height} className={className} />;
}

/**
 * An agent made: he carries its avatar in over his head (its color, its initial) and sets it down in its place, smiles
 * and walks off. `onDone` when it has played.
 */
export function DougCarry({ color, initial, onDone }: { color: string; initial: string; onDone?: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  const ref = useScene((svg, id) => {
    svg.setAttribute("viewBox", `0 0 ${CARRY.width} ${CARRY.height}`);
    svg.setAttribute("overflow", "visible");
    const defs = el("defs", {}, svg);
    const blur = el("filter", { id: `${id}f`, x: "-60%", y: "-200%", width: "220%", height: "500%" }, defs);
    el("feGaussianBlur", { stdDeviation: 4 }, blur);
    const floor = el(
      "ellipse",
      { class: "db-stage__floor", cy: CARRY.floor + 3, rx: 22, ry: 3.5, filter: `url(#${id}f)` },
      svg,
    );
    const avatar = el("g", {}, svg);
    el("circle", { r: 15, fill: color }, avatar);
    const letter = el("text", { class: "db-scene__initial", y: 5.5, "text-anchor": "middle", "font-size": 15 }, avatar);
    letter.textContent = initial;
    const head = createDougHead(svg, "green");
    let told = false;
    return (ms, reduced) => {
      const f = carryFrame(ms, reduced);
      floor.setAttribute("cx", String(f.doug.x));
      floor.setAttribute("opacity", String(0.35 * f.opacity * f.floor));
      head.draw(f.doug, f.eyes, f.opacity);
      avatar.setAttribute("transform", `translate(${f.avatar.x} ${f.avatar.y}) scale(${1 + 0.5 * f.avatar.set})`);
      if (f.done && !told) {
        told = true;
        done.current?.();
      }
      return f.done;
    };
  }, `${color}|${initial}`);
  return <Svg innerRef={ref} width={CARRY.width} height={CARRY.height} />;
}

/** A search with no result: he looks around with a little lime lens, then shrugs. */
export function DougSearch({ className }: { className?: string }) {
  const ref = useScene((svg) => {
    svg.setAttribute("viewBox", `0 0 ${SEEK.width} ${SEEK.height}`);
    svg.setAttribute("overflow", "visible");
    const head = createDougHead(svg, "green");
    const lens = el("g", { class: "db-scene__lens" }, svg);
    el("circle", { r: 9, "stroke-width": 2.4 }, lens);
    const handle = el("path", { d: "M6 6l6 7", "stroke-width": 3, "stroke-linecap": "round" }, lens);
    return (ms, reduced) => {
      const f = searchFrame(ms, reduced);
      head.draw(f.doug, f.eyes);
      lens.setAttribute("transform", `translate(${f.lens.x} ${f.lens.y})`);
      handle.setAttribute("transform", `scale(${f.lens.side} 1)`);
      return reduced ? true : f.still || false;
    };
  });
  return <Svg innerRef={ref} width={SEEK.width} height={SEEK.height} className={className} />;
}

/**
 * The Doug in "Go to…"'s search field, where the magnifier was: his eyes on what is typed (`typing`, how far the words
 * reach across the field, 0–1) and on the chosen row (`choosing`, how far down the list it is, 0–1).
 */
export function DougSeek({
  typing,
  choosing,
  size = 26,
}: {
  typing: number | null;
  choosing: number | null;
  size?: number;
}) {
  const want = useRef({ typing, choosing });
  want.current = { typing, choosing };
  const ref = useScene((svg) => {
    svg.setAttribute("viewBox", "0 0 40 40");
    svg.setAttribute("overflow", "visible");
    const head = createDougHead(svg, "green");
    let lx = 0;
    let ly = 0;
    let last = 0;
    return (ms, reduced) => {
      const { typing: ty, choosing: ch } = want.current;
      const tx = ch !== null ? 0.4 : ty !== null ? Math.min(1, 0.2 + ty) : 0;
      const ty2 = ch !== null ? 0.3 + 0.7 * ch : 0;
      const dt = Math.min(64, Math.max(0, ms - last));
      last = ms;
      const k = reduced ? 1 : 1 - Math.exp(-dt / 90);
      lx += (tx - lx) * k;
      ly += (ty2 - ly) * k;
      const settled = reduced || (Math.abs(tx - lx) < 0.005 && Math.abs(ty2 - ly) < 0.005);
      if (settled) {
        lx = tx;
        ly = ty2;
      }
      head.draw(
        { x: 20, y: 20, size: 40, turn: 0, squashX: 1, squashY: 1 },
        { face: "idle", lookX: lx, lookY: ly, blink: reduced ? 0 : idleBlink(ms, 8) },
      );
      return reduced ? true : settled ? nextBlinkIn(ms, 8) : false;
    };
  });
  // With less motion asked for nothing runs: a change paints his eyes again.
  useEffect(() => {
    void typing;
    void choosing;
    wakeScene(ref.current);
  }, [typing, choosing, ref]);
  return <Svg innerRef={ref} width={size} height={size} className="ac-palette__doug" />;
}
