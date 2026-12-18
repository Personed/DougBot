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
import { opcoesDoBot } from "../brand/bot-options";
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
const LRU_EVICT_COUNT = 32;
const portraits = new Map<string, Portrait | "failed">();
const waiting = new Map<string, Set<() => void>>();
const queue: { key: string; run: () => "async" | Portrait | null }[] = [];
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

let sharedStage: HTMLDivElement | null = null;
let sharedScratch: HTMLCanvasElement | null = null;
let encodingAsync = false;
let drawEpoch = 0;

function ensureStage(px: number): HTMLDivElement {
  if (!sharedStage?.isConnected) {
    sharedStage = document.createElement("div");
    sharedStage.setAttribute("aria-hidden", "true");
    document.body.append(sharedStage);
  }
  sharedStage.replaceChildren();
  sharedStage.style.cssText = `position:fixed;left:-10000px;top:0;width:${px}px;height:${px}px;pointer-events:none;contain:strict`;
  return sharedStage;
}

function revokePortrait(entry: Portrait | "failed" | undefined): void {
  if (!entry || entry === "failed" || !entry.src.startsWith("blob:")) return;
  try {
    URL.revokeObjectURL(entry.src);
  } catch {
    // Ignore revoke failures in environments without URL.revokeObjectURL.
  }
}

/**
 * Draws one still face with the kit in a reused offscreen box of `px` and keeps its encoded image.
 * Prefers async `toBlob` + object URL so large avatar bursts don't stall the main thread with sync base64 encoding,
 * falling back to `toDataURL` where `toBlob` / `URL.createObjectURL` are unavailable.
 */
function drawPortrait(
  k: Kit,
  key: string,
  bot: TALOSOpcoes,
  o: { estado: EstadoDoKit; px: number; fundo: FundoDoKit; material: MaterialDoKit },
): "async" | Portrait | null {
  if (typeof document === "undefined" || !document.body) return null;
  const host = ensureStage(o.px);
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

    if (!sharedScratch) sharedScratch = document.createElement("canvas");
    const scratchCtx = sharedScratch.getContext?.("2d") as CanvasRenderingContext2D | null;
    if (scratchCtx && typeof sharedScratch.toBlob === "function" && typeof URL.createObjectURL === "function") {
      sharedScratch.width = canvas.width;
      sharedScratch.height = canvas.height;
      scratchCtx.clearRect(0, 0, canvas.width, canvas.height);
      scratchCtx.drawImage(canvas, 0, 0);
      const epoch = drawEpoch;
      encodingAsync = true;
      sharedScratch.toBlob((blob) => {
        encodingAsync = false;
        if (epoch !== drawEpoch) return;
        if (blob) {
          settle(key, { src: URL.createObjectURL(blob), left, top, width, height });
        } else {
          settle(key, "failed");
        }
        if (queue.length > 0 && !frame) frame = requestAnimationFrame(drain);
      }, "image/png");
      return "async";
    }

    return { src: canvas.toDataURL("image/png"), left, top, width, height };
  } finally {
    avatar.destruir();
    host.replaceChildren();
  }
}

function settle(key: string, result: Portrait | "failed"): void {
  if (portraits.size >= MAX_PORTRAITS && !portraits.has(key)) {
    let evicted = 0;
    for (const [oldKey, oldEntry] of portraits) {
      portraits.delete(oldKey);
      revokePortrait(oldEntry);
      evicted += 1;
      if (evicted >= LRU_EVICT_COUNT) break;
    }
  }
  const previous = portraits.get(key);
  if (previous !== result) revokePortrait(previous);
  if (previous !== undefined) portraits.delete(key);
  portraits.set(key, result);
  const told = waiting.get(key);
  waiting.delete(key);
  if (told) for (const fn of told) fn();
}

function drain(): void {
  frame = 0;
  if (encodingAsync) return;
  const start = performance.now();
  while (queue.length > 0 && performance.now() - start < FRAME_BUDGET_MS) {
    const next = queue.shift();
    if (!next || portraits.has(next.key)) continue;
    let made: "async" | Portrait | null = null;
    try {
      made = next.run();
    } catch {
      made = null;
    }
    if (made === "async") break;
    settle(next.key, made ?? "failed");
  }
  if (!encodingAsync && queue.length > 0 && !frame) frame = requestAnimationFrame(drain);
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
  if (have) {
    // Keep recently read entries warm in the LRU map.
    portraits.delete(key);
    portraits.set(key, have);
    return { portrait: have === "failed" ? null : have, stop: () => {} };
  }
  const first = !waiting.has(key);
  const told = waiting.get(key) ?? new Set<() => void>();
  waiting.set(key, told);
  told.add(onReady);
  if (first && typeof requestAnimationFrame !== "undefined") {
    void loadKit().then((k) => {
      if (!waiting.has(key)) return;
      if (!k) {
        settle(key, "failed");
        return;
      }
      queue.push({ key, run: () => drawPortrait(k, key, bot, o) });
      if (!frame && !encodingAsync) frame = requestAnimationFrame(drain);
    });
  }
  return {
    portrait: null,
    stop: () => {
      told.delete(onReady);
      if (told.size === 0) {
        waiting.delete(key);
        for (let i = queue.length - 1; i >= 0; i -= 1) {
          if (queue[i]?.key === key) queue.splice(i, 1);
        }
      }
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
  // Measure before queueing an uncached draw so resized boxes (44px/52px sidebar faces) never double-bake at `guess`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is everything that is drawn
  useLayoutEffect(() => {
    if (portraits.has(key)) return;
    const w = Math.round(box.current?.clientWidth ?? 0);
    if (w > 0 && w !== px) {
      setPx(w);
      return;
    }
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
  drawEpoch += 1;
  encodingAsync = false;
  for (const entry of portraits.values()) revokePortrait(entry);
  portraits.clear();
  waiting.clear();
  queue.length = 0;
  if (frame && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(frame);
  frame = 0;
  sharedStage?.remove();
  sharedStage = null;
  sharedScratch = null;
}

/** Puts a portrait in place as if the kit drew it: for the tests. */
export function seedBotPortrait(key: string, portrait: Portrait): void {
  settle(key, portrait);
}
