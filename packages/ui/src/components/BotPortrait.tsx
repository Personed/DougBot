/**
 * A bot standing still in its own material (docs/adr/doug-0083-bot-alive.md, addendum 2026-12-09): where a face may
 * not stay alive (the desktop app at rest, a device that draws on its processor, a page past its living faces), the kit
 * draws it once, off the page, and the face shows that picture. Glass and plush stay glass and plush at rest: only the
 * motion stops. Every face alike shares one picture, so a list of fifty agents costs as many drawings as it has
 * different bots, once, and nothing per frame.
 *
 * Until the picture is ready (and where the kit can't draw at all) the face is `BotFace`, the same figure in SVG.
 */
import { useLayoutEffect, useRef, useState } from "react";
import { opcoesDoBot } from "../brand/bot-kit";
import type { TALOSEstado, TALOSOpcoes } from "../brand/talos-avatar.js";
import type { EstadoDoKit, FundoDoKit, MaterialDoKit } from "../brand/talos-avatares.js";
import { cx } from "../cx";
import { useDocumentFundo } from "../hooks/useDocumentFundo";
import { BotFace } from "./BotFace";

/** The kit's picture of one face: its pixels and where the canvas stood in the face's box. */
export interface Portrait {
  src: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

type Kit = typeof import("../brand/talos-avatares.js");

const MAX_PORTRAITS = 300;
const portraits = new Map<string, Portrait | "failed">();
const waiting = new Map<string, Set<() => void>>();
const queue: { key: string; run: () => Portrait | null }[] = [];
let kitLoading: Promise<Kit | null> | null = null;
let frame = 0;
/** At most this long of drawing per frame: a page of new faces fills in over a few frames, never in one long task. */
const FRAME_BUDGET_MS = 8;

function loadKit(): Promise<Kit | null> {
  kitLoading ??= import("../brand/talos-avatares.js").then(
    (m) => m,
    () => null,
  );
  return kitLoading;
}

/** What one portrait is drawn from: who, how it feels, its size, the ground and the screen's density. */
export function portraitKey(
  bot: TALOSOpcoes,
  o: { estado: EstadoDoKit; px: number; fundo: FundoDoKit; material: MaterialDoKit; dpr: number },
): string {
  return JSON.stringify([
    bot.bot,
    bot.forma,
    bot.figura,
    bot.cor,
    bot.olhos,
    bot.acessorio,
    o.material,
    o.estado,
    o.px,
    o.fundo,
    o.dpr,
  ]);
}

/**
 * Draws one still face with the kit in a box of `px` off the page and keeps its pixels. Null when the kit drew
 * nothing (no canvas, a size of 0): the face stays the SVG.
 */
function drawPortrait(
  k: Kit,
  bot: TALOSOpcoes,
  o: { estado: EstadoDoKit; px: number; fundo: FundoDoKit; material: MaterialDoKit },
): Portrait | null {
  if (typeof document === "undefined" || !document.body) return null;
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${o.px}px;height:${o.px}px;pointer-events:none;contain:strict`;
  document.body.append(host);
  const avatar = k.montarAvatar(host, {
    ...opcoesDoBot(bot),
    estado: o.estado,
    material: o.material,
    fundo: o.fundo,
    parado: true,
    seguir: false,
    rotulo: "",
  });
  try {
    const canvas = host.querySelector("canvas");
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const left = Number.parseFloat(canvas.style.left) || 0;
    const top = Number.parseFloat(canvas.style.top) || 0;
    const width = Number.parseFloat(canvas.style.width) || canvas.width;
    const height = Number.parseFloat(canvas.style.height) || canvas.height;
    return { src: canvas.toDataURL("image/png"), left, top, width, height };
  } finally {
    avatar.destruir();
    host.remove();
  }
}

function settle(key: string, result: Portrait | "failed"): void {
  if (portraits.size >= MAX_PORTRAITS) portraits.clear();
  portraits.set(key, result);
  const told = waiting.get(key);
  waiting.delete(key);
  if (told) for (const fn of told) fn();
}

function drain(): void {
  frame = 0;
  const start = performance.now();
  while (queue.length > 0 && performance.now() - start < FRAME_BUDGET_MS) {
    const next = queue.shift();
    if (!next || portraits.has(next.key)) continue;
    let made: Portrait | null = null;
    try {
      made = next.run();
    } catch {
      made = null;
    }
    settle(next.key, made ?? "failed");
  }
  if (queue.length > 0) frame = requestAnimationFrame(drain);
}

/**
 * The portrait for `key` when it is ready, else null; `onReady` hears once it is (or that it failed, still null). The
 * drawing waits for the kit's file and then for a frame, a few faces per frame.
 */
function portraitFor(
  key: string,
  bot: TALOSOpcoes,
  o: { estado: EstadoDoKit; px: number; fundo: FundoDoKit; material: MaterialDoKit },
  onReady: () => void,
): { portrait: Portrait | null; stop: () => void } {
  const have = portraits.get(key);
  if (have) return { portrait: have === "failed" ? null : have, stop: () => {} };
  const first = !waiting.has(key);
  const told = waiting.get(key) ?? new Set<() => void>();
  waiting.set(key, told);
  told.add(onReady);
  if (first && typeof requestAnimationFrame !== "undefined") {
    void loadKit().then((k) => {
      if (!k) {
        settle(key, "failed");
        return;
      }
      queue.push({ key, run: () => drawPortrait(k, bot, o) });
      if (!frame) frame = requestAnimationFrame(drain);
    });
  }
  return {
    portrait: null,
    stop: () => {
      told?.delete(onReady);
    },
  };
}

/** The SVG drawer's states (the kit's `pensando` is its `trabalhando`). */
const svgEstado = (e: EstadoDoKit): TALOSEstado => (e === "pensando" ? "trabalhando" : e);

/**
 * A still bot in its material: the kit's picture of it once drawn, `BotFace` until then. `guess` is the box's size before
 * it is measured (the class's), so the first picture is drawn at the size the face has.
 */
export function BotPortrait({
  bot,
  estado = "ok",
  guess = 36,
  className,
}: {
  bot: TALOSOpcoes;
  estado?: EstadoDoKit;
  guess?: number;
  className?: string;
}) {
  const fundo = useDocumentFundo();
  const box = useRef<HTMLSpanElement>(null);
  const [px, setPx] = useState(guess);
  const [, redraw] = useState(0);
  const material: MaterialDoKit = bot.materialDoKit ?? "vidro";
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const key = portraitKey(bot, { estado, px, fundo, material, dpr });
  const have = portraits.get(key);
  const ready = have && have !== "failed" ? have : null;
  // Read once as it mounts: a face's box is its class's size, and a picture per resize would draw for nothing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured once
  useLayoutEffect(() => {
    const w = Math.round(box.current?.clientWidth ?? 0);
    if (w > 0 && w !== px) setPx(w);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is everything that is drawn
  useLayoutEffect(() => {
    if (portraits.has(key)) return;
    const asked = portraitFor(key, bot, { estado, px, fundo, material }, () => redraw((n) => n + 1));
    return asked.stop;
  }, [key]);
  return (
    <span ref={box} className={cx("ac-bot", "ac-bot--retrato", className)} data-estado={svgEstado(estado)}>
      {ready ? (
        <span className="ac-bot__retrato">
          <img
            src={ready.src}
            alt=""
            draggable={false}
            decoding="async"
            style={{ left: ready.left, top: ready.top, width: ready.width, height: ready.height }}
          />
        </span>
      ) : (
        <BotFace bot={bot} estado={svgEstado(estado)} guess={guess} />
      )}
    </span>
  );
}

/** Forgets every portrait: for the tests. */
export function resetBotPortraits(): void {
  portraits.clear();
  waiting.clear();
  queue.length = 0;
  if (frame && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(frame);
  frame = 0;
}

/** Puts a portrait in place as if the kit drew it: for the tests. */
export function seedBotPortrait(key: string, portrait: Portrait): void {
  portraits.set(key, portrait);
}
