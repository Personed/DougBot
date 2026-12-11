import { useEffect, useId, useMemo, useRef, useState } from "react";
import { kitSvg, stillFaceSpec } from "../brand/bot-still";
import TALOS, { type TALOSEstado, type TALOSOpcoes } from "../brand/talos-avatar.js";
import { cx } from "../cx";
import { useDocumentFundo } from "../hooks/useDocumentFundo";

/** Each drawing's picture once, kept: faces alike get the same address, so the browser decodes it once. */
const pictures = new Map<string, string>();
const staticPictures = new Map<string, string>();
const faceCallbacks = new WeakMap<Element, (width: number) => void>();
let faceObserver: ResizeObserver | null = null;

function sharedFaceObserver(): ResizeObserver | null {
  if (faceObserver) return faceObserver;
  if (typeof ResizeObserver === "undefined") return null;
  faceObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const cb = faceCallbacks.get(entry.target);
      if (!cb) continue;
      const w = entry.contentBoxSize?.[0]?.inlineSize ?? entry.contentRect.width ?? 0;
      if (w > 0) cb(Math.round(w));
    }
  });
  return faceObserver;
}

function pictureOf(svg: string): string {
  let url = pictures.get(svg);
  if (!url) {
    const withNs = svg.includes("xmlns=") ? svg : svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
    url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withNs)}`;
    if (pictures.size > 400) pictures.clear();
    pictures.set(svg, url);
  }
  return url;
}

/**
 * The face as SVG: the avatar kit's own figure, so a still face and a living one (`BotVivo`) are the same bot
 * (docs/adr/doug-0083-bot-alive.md). `marca` is the product's mark instead: the Doug peeking from his green piece.
 */
function drawing(
  bot: TALOSOpcoes,
  o: { estado: TALOSEstado; px: number; claro: boolean; id: string; marca: boolean },
): string {
  if (!o.marca) return kitSvg(stillFaceSpec(bot), { estado: o.estado, size: o.px, claro: o.claro, id: o.id });
  return (
    TALOS.avatar({ ...bot, estado: o.estado, tamanho: o.px, brilho: false, id: o.id })
      .replace(/ width="\d+(\.\d+)?" height="\d+(\.\d+)?"/, "")
      // Who it is is said by the face around it (`Avatar`'s label), once: the drawing itself is decoration.
      .replace(/ role="img" aria-label="[^"]*"><title>[^<]*<\/title>/, ' aria-hidden="true" focusable="false">')
  );
}

/**
 * A TALOS standing still, drawn by code: SVG in the DOM, never an image. It reads its own size (under 60 px the
 * Doug's head fills his piece). `guess` is the size before the first measure (the class's), so the first paint is
 * already right.
 */
export function BotFace({
  bot,
  estado = "ok",
  guess = 36,
  marca = false,
  className,
}: {
  bot: TALOSOpcoes;
  estado?: TALOSEstado;
  guess?: number;
  /** The product's own mark (the boot's Doug), in the identity's drawing. */
  marca?: boolean;
  className?: string;
}) {
  const claro = useDocumentFundo() === "claro";
  const box = useRef<HTMLSpanElement>(null);
  const [px, setPx] = useState(guess);
  // Read by a single shared observer, which reports after layout and before the frame is painted: reading
  // `clientWidth` or creating per-face ResizeObservers across a busy chat thread wastes layout and observer overhead.
  useEffect(() => {
    const el = box.current;
    const ro = el ? sharedFaceObserver() : null;
    if (!el || !ro) return;
    faceCallbacks.set(el, setPx);
    ro.observe(el);
    return () => {
      faceCallbacks.delete(el);
      ro.unobserve(el);
    };
  }, []);
  // At work its body bobs (doug.css): the drawing itself in the page. Otherwise a picture of it: the browser draws it
  // once and every face alike shares it. From 44 px it stays drawn in the page, crisp while it is scaled.
  const live = estado === "trabalhando" || px >= 44;
  // Ids inside the SVG are per drawing when it is in the page (two bots never share a gradient); a picture keeps its
  // own, so one id makes every picture of the same face one and the same.
  const ownId = `b${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const staticKey = live
    ? null
    : `${bot.bot ?? ""}|${bot.forma ?? ""}|${bot.cor ?? ""}|${bot.olhos ?? ""}|${bot.acessorio ?? ""}|${estado}|${px}|${claro ? 1 : 0}|${marca ? 1 : 0}`;
  const picture = useMemo(() => {
    if (!staticKey) return null;
    const cached = staticPictures.get(staticKey);
    if (cached) return cached;
    const svg = drawing(bot, { estado, px, claro, id: "b", marca });
    const url = pictureOf(svg);
    if (staticPictures.size > 400) staticPictures.clear();
    staticPictures.set(staticKey, url);
    return url;
  }, [staticKey, bot, estado, px, claro, marca]);
  const svg = useMemo(
    () => (live ? drawing(bot, { estado, px, claro, id: ownId, marca }) : ""),
    [live, bot, estado, px, claro, ownId, marca],
  );
  if (picture) {
    return (
      <span ref={box} className={cx("ac-bot", className)} data-estado={estado}>
        <img className="ac-bot__img" src={picture} alt="" draggable={false} decoding="async" />
      </span>
    );
  }
  return (
    <span
      ref={box}
      className={cx("ac-bot", className)}
      data-estado={estado}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: the kit's own drawing: fixed shapes and colors, no word from outside
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
