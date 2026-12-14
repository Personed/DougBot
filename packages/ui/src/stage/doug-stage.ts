/**
 * Draws `doug-walk` frames (docs/adr/doug-0060-animations.md, addendum 2026-11-29) into an SVG, with no framework: the
 * web's `DougStage` and the desktop's cover both mount it. The SVG is the tile's own size with its overflow visible, in
 * tile units, so he walks and jumps outside it; the host only places the tile.
 *
 * The art is the identity's (`doug-face-art.gen.ts`): the logo's green glass ground, his head without eyes in black and
 * in green glass, his eyes drawn over it from `doug-face`. He is drawn twice in one pose: green (only while some of
 * him is outside the tile) and black clipped by the tile on top, so whatever of him is over the green tile is black.
 * Each frame only sets attributes on a few elements: transform and opacity, and the eyes' paths.
 */
import { type DougFaceName, EYES_AT_REST, eyePathD, eyeShape, eyeStroke, SOLTA } from "../motion/doug-face";
import { DOUG_FACE_ART } from "../motion/doug-face-art.gen";
import type { DougPose, WalkFrame } from "../motion/doug-walk";
import { WALK } from "../motion/doug-walk";

const SVG = "http://www.w3.org/2000/svg";
const uri = (svg: string) => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
/** The tile's corner, as a share of its side (the app icon's 28%). */
const CORNER = 0.28;
let stages = 0;

export interface DougStageHandle {
  /** Paints one frame. */
  draw(frame: WalkFrame): void;
  /** Removes what it added. */
  destroy(): void;
}

/** The logo's green glass ground, as an image address (the tile of every scene). */
export const DOUG_GROUND_URI = uri(DOUG_FACE_ART.logoGround);
/**
 * The night's ground (the app icons' `night` stage, `doug-icons.js`): near black with the lime light where his head is,
 * for the theme turning dark.
 */
export const DOUG_NIGHT_URI = uri(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="1024"><stop offset="0" stop-color="#2A2D31"/><stop offset=".45" stop-color="#16171A"/><stop offset="1" stop-color="#08080A"/></linearGradient><radialGradient id="gl" gradientUnits="userSpaceOnUse" cx="655" cy="740" r="560"><stop offset="0" stop-color="#D97706" stop-opacity=".2"/><stop offset=".5" stop-color="#D97706" stop-opacity=".07"/><stop offset="1" stop-color="#D97706" stop-opacity="0"/></radialGradient></defs><rect width="1024" height="1024" fill="url(#g)"/><rect width="1024" height="1024" fill="url(#gl)"/></svg>',
);

/** An SVG element with its attributes, appended to `parent` when given. */
export function el<K extends keyof SVGElementTagNameMap>(
  name: K,
  attrs: Record<string, string | number>,
  parent?: Element,
) {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  parent?.appendChild(node);
  return node;
}

/** His pose as an SVG transform, from his 120 box: the squash about his base, then his turn and size about his middle. */
export function poseTransform(p: DougPose): string {
  const k = p.size / 120;
  const off = p.size * WALK.base;
  const r = (v: number) => Math.round(v * 10000) / 10000;
  return `translate(${r(p.x)} ${r(p.y + off)}) scale(${r(p.squashX)} ${r(p.squashY)}) translate(0 ${r(-off)}) rotate(${r(p.turn)}) scale(${r(k)}) translate(-60 -60)`;
}

/** What his eyes do in a frame. */
export interface DougEyes {
  face: DougFaceName;
  lookX: number;
  lookY: number;
  blink: number;
}

export interface DougHeadHandle {
  g: SVGGElement;
  /** Puts him in `pose` with `eyes`; `opacity` 0 hides him. */
  draw(pose: DougPose, eyes: DougEyes, opacity?: number): void;
}

/**
 * His head in `parent`, in its user units: black with white eyes (the logo's) or green glass with ink eyes (the old
 * logo, outside a tile). The scenes (`DougScenes`) and the stage draw him with it.
 */
export function createDougHead(parent: Element, material: "black" | "green"): DougHeadHandle {
  const g = el("g", {}, parent);
  el(
    "image",
    { href: uri(material === "green" ? DOUG_FACE_ART.headDark : DOUG_FACE_ART.headLight), width: 120, height: 120 },
    g,
  );
  const eyes = el("g", { transform: `translate(${SOLTA.tx} ${SOLTA.ty}) scale(${SOLTA.scale})` }, g);
  const ink = material === "green" ? "#0A0A0A" : "#FFFFFF";
  const paths = [0, 1].map(() => el("path", { stroke: ink, "stroke-linecap": "round", fill: "none" }, eyes));
  let last = "";
  return {
    g,
    draw(pose, e, opacity = 1) {
      g.setAttribute("display", opacity > 0 ? "inline" : "none");
      if (opacity <= 0) return;
      g.setAttribute("transform", poseTransform(pose));
      g.setAttribute("opacity", String(opacity));
      const key = `${e.face} ${e.lookX.toFixed(3)} ${e.lookY.toFixed(3)} ${e.blink.toFixed(3)}`;
      if (key === last) return;
      last = key;
      for (let i = 0; i < 2; i++) {
        const s = eyeStroke(eyeShape(e.face, i), { ...EYES_AT_REST, lookX: e.lookX, lookY: e.lookY, blink: e.blink });
        paths[i]?.setAttribute("d", eyePathD(s));
        paths[i]?.setAttribute("stroke-width", String(s.width));
      }
    },
  };
}

/** Mounts a stage in `svg` (emptied first). */
export function mountDougStage(svg: SVGSVGElement): DougStageHandle {
  const id = `dstg${++stages}`;
  svg.replaceChildren();
  svg.setAttribute("viewBox", "0 0 1 1");
  svg.setAttribute("overflow", "visible");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.classList.add("db-stage");

  const defs = el("defs", {}, svg);
  const clip = el("clipPath", { id: `${id}t` }, defs);
  const clipRect = el("rect", { width: 1, height: 1, rx: CORNER }, clip);
  const glowBlur = el("filter", { id: `${id}g`, x: "-60%", y: "-60%", width: "220%", height: "220%" }, defs);
  el("feGaussianBlur", { stdDeviation: 0.13 }, glowBlur);
  const floorBlur = el("filter", { id: `${id}f`, x: "-60%", y: "-200%", width: "220%", height: "500%" }, defs);
  el("feGaussianBlur", { stdDeviation: 0.045 }, floorBlur);

  const all = el("g", {}, svg);
  const floor = el("ellipse", { class: "db-stage__floor", cy: 1.02, rx: 0.27, ry: 0.045, filter: `url(#${id}f)` }, all);
  const glow = el("rect", { class: "db-stage__glow", width: 1, height: 1, rx: CORNER, filter: `url(#${id}g)` }, all);
  const tile = el("g", {}, all);
  el(
    "image",
    {
      href: DOUG_GROUND_URI,
      width: 1,
      height: 1,
      preserveAspectRatio: "none",
      "clip-path": `url(#${id}t)`,
    },
    tile,
  );

  const green = createDougHead(all, "green");
  const blackClip = el("g", { "clip-path": `url(#${id}t)` }, all);
  const black = createDougHead(blackClip, "black");

  return {
    draw(f) {
      const middle = `translate(${f.landX} ${f.landY}) translate(0.5 0.5) scale(${f.shrink}) translate(0 ${f.lift}) translate(-0.5 -0.5)`;
      all.setAttribute("transform", middle);
      const tileT = `translate(0.5 0.5) scale(${f.tile * f.tileTurn} ${f.tile}) translate(-0.5 -0.5)`;
      tile.setAttribute("transform", tileT);
      tile.setAttribute("opacity", String(f.tileOpacity));
      clipRect.setAttribute("transform", tileT);
      glow.setAttribute("opacity", String(f.glow));
      const d = f.doug;
      const shown = d !== null && f.dougOpacity > 0;
      floor.setAttribute("opacity", String(shown ? 0.45 * f.floor * f.outside * f.dougOpacity : 0));
      if (d) {
        floor.setAttribute("cx", String(d.x));
        floor.setAttribute("rx", String(0.27 * Math.max(0.3, f.floor)));
      }
      if (!d || !shown) {
        green.g.setAttribute("display", "none");
        black.g.setAttribute("display", "none");
        return;
      }
      const eyes = { face: f.face, lookX: f.lookX, lookY: f.lookY, blink: f.blink };
      green.draw(d, eyes, f.outside * f.dougOpacity);
      black.draw(d, eyes, f.dougOpacity);
    },
    destroy() {
      svg.replaceChildren();
    },
  };
}
