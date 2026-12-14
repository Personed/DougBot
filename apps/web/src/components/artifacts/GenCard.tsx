import { useMediaOverview } from "@talos/client";
import { Button, Icon, Skeleton } from "@talos/ui";
import {
  bayer,
  DOUG_CELLS,
  ditherPass,
  dougPlace,
  GEN_GROUND,
  GEN_SWEEP_LINE,
  GEN_TONES,
  genSceneScale,
  type PixelChar,
  paintWaiting,
  passRows,
  pixelWords,
  REVEAL_FADE_MS,
  REVEAL_PASSES,
  REVEAL_TOTAL_MS,
  revealAt,
  waitProgress,
} from "@talos/ui/gen-reveal";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { ModelMark } from "@/pages/media/ModelMark";
import { useMaybeArtifactViewer } from "./ArtifactViewer";
import "./gen-card.css";

const LazyArtifactCard = lazy(() => import("./ArtifactCard").then((m) => ({ default: m.ArtifactCard })));

/** How it was made, as the file's generation or the running one says it. */
export interface GenFacts {
  model: string;
  quality?: string | null;
  aspect?: string | null;
  seconds?: number | null;
  credits: number;
}

/** One picture or video of the card: while it is made, once it is a file, or failed. */
export interface GenSlide {
  key: string;
  kind: "image" | "video";
  /** `loading`: not read yet, the ground alone (a picture already made never arrives again on a reload). */
  state: "loading" | "waiting" | "done" | "failed";
  /** When it started (ms since the epoch), so the wait goes on from where it was. */
  since: number;
  /** How long one usually takes. */
  expectedMs: number;
  artifactId?: string | null;
  version?: number;
  facts?: GenFacts | null;
}

/** "16:9" as a width over a height; a square when it says nothing we can read. */
export function aspectRatio(aspect: string | null | undefined): number {
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspect ?? "");
  const w = Number(m?.[1]);
  const h = Number(m?.[2]);
  return w > 0 && h > 0 ? w / h : 1;
}

/** Narrower than this, the foot keeps the button's icon alone and drops the quality. */
const NARROW_PX = 340;

/**
 * A generated picture or video in its frame (docs/adr/doug-0011-media-generation.md, addendum 2026-12-08): the picture
 * on the card's dark ground and, under it, the model's mark and name, how it was made, what it cost and "Usar na
 * Mídia". While it is made, the Doug in pixels fills with lime over "GERANDO SUA IMAGEM…" and a thin bar runs on the
 * foot's top edge; when it arrives it comes in four dither passes. Several of one reply are one card with a gallery:
 * arrows on its sides, "1 / 4" and dots, the credits summed. Without facts (an agent's own image tool) it is the frame
 * alone.
 */
export function GenCard({ slides, aspect }: { slides: GenSlide[]; aspect?: string | null }) {
  const { t, i18n } = useTranslation();
  const [index, setIndex] = useState(0);
  const card = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(card);
  const first = slides[0];
  if (!first) return null;
  const at = Math.min(index, slides.length - 1);
  const current = slides[at] ?? first;
  const many = slides.length > 1;
  const ratio = aspectRatio(first.facts?.aspect ?? aspect);
  const go = (i: number) => {
    const el = track.current;
    const next = Math.max(0, Math.min(slides.length - 1, i));
    if (el) el.scrollTo({ left: next * el.clientWidth, behavior: reducedMotion() ? "auto" : "smooth" });
    setIndex(next);
  };
  const onScroll = () => {
    const el = track.current;
    if (el && el.clientWidth > 0) setIndex(Math.round(el.scrollLeft / el.clientWidth));
  };
  const done = slides.filter((s) => s.state === "done" && s.artifactId);
  const set = done.flatMap((s) =>
    s.kind === "image" && s.artifactId ? [{ id: s.artifactId, version: s.version }] : [],
  );
  const waiting = current.state === "waiting";
  return (
    <figure
      ref={card}
      className="gen-card"
      data-state={waiting ? "waiting" : undefined}
      data-narrow={narrow || undefined}
      style={{ "--gen-ratio": ratio } as React.CSSProperties}
    >
      <div className="gen-card__view">
        <div ref={track} className="gen-card__track" onScroll={many ? onScroll : undefined}>
          {slides.map((s, i) => (
            <div
              key={s.key}
              className="gen-card__slide"
              aria-hidden={many && i !== at ? true : undefined}
              inert={many && i !== at ? true : undefined}
            >
              <SlideView slide={s} active={i === at} set={set} />
            </div>
          ))}
        </div>
        {many && (
          <>
            <button
              type="button"
              className="gen-card__arrow gen-card__arrow--prev"
              aria-label={t("mediaGen.prevItem")}
              disabled={at === 0}
              onClick={() => go(at - 1)}
            >
              <Icon name="chevronLeft" size={16} />
            </button>
            <button
              type="button"
              className="gen-card__arrow gen-card__arrow--next"
              aria-label={t("mediaGen.nextItem")}
              disabled={at === slides.length - 1}
              onClick={() => go(at + 1)}
            >
              <Icon name="chevronRight" size={16} />
            </button>
            <span className="gen-card__count" aria-hidden="true">
              {at + 1} / {slides.length}
            </span>
            <span className="gen-card__dots">
              {slides.map((s, i) => (
                <button
                  key={s.key}
                  type="button"
                  aria-label={t("mediaGen.ofMax", { n: i + 1, max: slides.length })}
                  aria-current={i === at || undefined}
                  onClick={() => go(i)}
                />
              ))}
            </span>
          </>
        )}
      </div>
      {current.facts && (
        <Foot
          slides={slides}
          current={current}
          narrow={narrow}
          language={i18n.language}
          progress={waiting ? <Bar since={current.since} expectedMs={current.expectedMs} /> : null}
        />
      )}
      {!current.facts && waiting && (
        <div className="gen-card__edge">
          <Bar since={current.since} expectedMs={current.expectedMs} />
        </div>
      )}
    </figure>
  );
}

function Foot({
  slides,
  current,
  narrow,
  language,
  progress,
}: {
  slides: GenSlide[];
  current: GenSlide;
  narrow: boolean;
  language: string;
  progress: React.ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const facts = current.facts;
  // The catalog only for the model's name: never its id ("seedream-5-5").
  const models = useMediaOverview(org.id, Boolean(facts)).data?.models;
  if (!facts) return null;
  const label = models?.find((m) => m.id === facts.model)?.label ?? null;
  const many = slides.length > 1;
  const what =
    current.state === "waiting"
      ? t("mediaGen.making")
      : many
        ? t(current.kind === "video" ? "mediaGen.nVideos" : "mediaGen.nImages", { count: slides.length })
        : t(current.kind === "video" ? "mediaGen.video" : "mediaGen.image");
  const line = [
    what,
    facts.aspect,
    current.kind === "video" && facts.seconds ? t("mediaGen.secondsValue", { count: facts.seconds }) : null,
    narrow ? null : facts.quality,
  ].filter(Boolean);
  // The whole request's price: every picture of the card.
  const credits = slides.reduce((sum, s) => sum + (s.facts?.credits ?? 0), 0);
  const formatted = credits.toLocaleString(language);
  // The number large and the rest of the words small under it, in every language's order.
  const words = t("mediaGen.credits", { count: credits, formatted: "\u0000" }).split("\u0000").join(" ").trim();
  const ready = current.state === "done" && current.artifactId;
  const use = () => {
    if (!ready || !current.artifactId) return;
    void navigate({
      to: "/org/$orgId/media",
      params: { orgId: org.id },
      search: { ref: current.artifactId, refKind: current.kind },
    });
  };
  return (
    <figcaption className="gen-card__foot">
      {progress}
      <span className="gen-card__face" aria-hidden="true">
        <ModelMark id={facts.model} label={label ?? ""} />
      </span>
      <span className="gen-card__lines">
        {label ? <span className="gen-card__model">{label}</span> : !models && <Skeleton shape="line" width={96} />}
        <span className="gen-card__facts">{line.join(" · ")}</span>
      </span>
      <span className="gen-card__cost">
        <strong>{formatted}</strong>
        <span>{words}</span>
      </span>
      {!narrow && <span className="gen-card__sep" aria-hidden="true" />}
      <Button
        size="sm"
        variant="ghost"
        icon="sparkle"
        iconOnly={narrow}
        aria-label={narrow ? t("mediaGen.useInMedia") : undefined}
        title={narrow ? t("mediaGen.useInMedia") : undefined}
        disabled={!ready}
        onClick={use}
      >
        {t("mediaGen.useInMedia")}
      </Button>
    </figcaption>
  );
}

/** One slide: the wait, the arrival, the file, or a quiet line where it failed. */
function SlideView({
  slide,
  active,
  set,
}: {
  slide: GenSlide;
  active: boolean;
  set: { id: string; version?: number }[];
}) {
  const { t } = useTranslation();
  // It was made while on screen: it arrives in passes. One already done is simply there.
  const [arriving, setArriving] = useState(false);
  const was = useRef(slide.state);
  useEffect(() => {
    if (was.current === "waiting" && slide.state === "done") setArriving(true);
    was.current = slide.state;
  }, [slide.state]);
  if (slide.state === "failed")
    return (
      <p className="gen-card__failed" role="status">
        <Icon name="alert" size={16} />
        <span>{t(slide.kind === "video" ? "mediaGen.videoFailed" : "mediaGen.imageFailed")}</span>
      </p>
    );
  if (slide.state === "loading") return null;
  if (slide.state === "waiting" || !slide.artifactId)
    return <Waiting kind={slide.kind} since={slide.since} active={active} />;
  if (slide.kind === "video")
    return (
      <Suspense fallback={null}>
        <LazyArtifactCard artifact={{ id: slide.artifactId, version: slide.version ?? 1 }} />
      </Suspense>
    );
  return (
    <Picture
      id={slide.artifactId}
      version={slide.version ?? 1}
      set={set}
      arriving={arriving}
      onArrived={() => setArriving(false)}
    />
  );
}

/** A picture of the card: a click opens it in the viewer, with the card's other pictures to move through. */
function Picture({
  id,
  version,
  set,
  arriving,
  onArrived,
}: {
  id: string;
  version: number;
  set: { id: string; version?: number }[];
  arriving: boolean;
  onArrived: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const viewer = useMaybeArtifactViewer();
  const src = api.artifacts.pictureUrl(org.id, id, { version, size: "view" });
  return (
    <>
      <button
        type="button"
        className="gen-card__open"
        aria-label={t("artifacts.open", { title: t("mediaGen.image") })}
        onClick={() => viewer?.open(id, version, set.length > 1 ? set : undefined)}
      >
        <img src={src} alt="" draggable={false} />
      </button>
      {arriving && <Arrival src={src} onDone={onArrived} />}
    </>
  );
}

/** Canvas pixels to a screen point, at most two: sharp, never a huge canvas. */
const scale = () => Math.min(window.devicePixelRatio || 1, 2);
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

function fit(canvas: HTMLCanvasElement) {
  const k = scale();
  const w = Math.max(1, Math.round(canvas.clientWidth * k));
  const h = Math.max(1, Math.round(canvas.clientHeight * k));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return { w, h, k };
}

function painter(ctx: CanvasRenderingContext2D) {
  return (tone: keyof typeof GEN_TONES, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = GEN_TONES[tone];
    ctx.fillRect(x, y, w, h);
  };
}

/**
 * The wait, drawn at 30 frames a second while the slide is the one shown, still otherwise and with reduced motion.
 * Words the pixel font can't write (another script) are the kit's own type under the Doug instead.
 */
function Waiting({ kind, since, active }: { kind: "image" | "video"; since: number; active: boolean }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLCanvasElement>(null);
  const label = t(kind === "video" ? "mediaGen.makingVideo" : "mediaGen.makingImage");
  const words = useRef<PixelChar[] | null>(null);
  words.current = pixelWords(label);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = reducedMotion() || !active;
    let frame = 0;
    let last = Number.NEGATIVE_INFINITY;
    const draw = (now: number) => {
      const { w, h, k } = fit(canvas);
      ctx.fillStyle = GEN_GROUND;
      ctx.fillRect(0, 0, w, h);
      // The scene shrinks with a small card; the plain-type words under it follow (`--gen-scene`).
      const scene = genSceneScale(canvas.clientWidth, canvas.clientHeight);
      canvas.parentElement?.style.setProperty("--gen-scene", String(scene));
      // Still: the words in place, the lime halfway.
      const tt = still ? 2 : Math.max(0, (Date.now() - since) / 1000);
      paintWaiting(painter(ctx), { t: tt, width: w, height: h, unit: k * scene, words: words.current });
      last = now;
    };
    const loop = (now: number) => {
      if (now - last >= 1000 / 30) draw(now);
      frame = requestAnimationFrame(loop);
    };
    draw(performance.now());
    if (!still) frame = requestAnimationFrame(loop);
    const resize = new ResizeObserver(() => draw(performance.now()));
    resize.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [since, active]);
  return (
    <div className="gen-card__wait" role="status">
      <canvas ref={ref} />
      {words.current ? (
        <span className="ac-visually-hidden">{label}</span>
      ) : (
        <span className="gen-card__words">{label}</span>
      )}
    </div>
  );
}

/** The arrival over the picture: the passes drawn from the picture itself, then the canvas gives way to it. */
function Arrival({ src, onDone }: { src: string; onDone: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const finish = useRef(onDone);
  finish.current = onDone;
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let frame = 0;
    let stop = false;
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    void img
      .decode()
      .then(() => {
        if (stop) return;
        const { w, h, k } = fit(canvas);
        if (reducedMotion()) return fade(w, h);
        const layers = [...REVEAL_PASSES.map((p) => passCanvas(img, p.cols, p.kind, w, h)), photoCanvas(img, w, h)];
        const start = performance.now();
        const doug = dougPlace(w, h, k);
        const cx = doug.x + (DOUG_CELLS * doug.cell) / 2;
        const cy = doug.y + (DOUG_CELLS * doug.cell) / 2;
        const tick = (now: number) => {
          const f = revealAt(now - start);
          if (f.phase === "done") return finish.current();
          const base = layers[0];
          if (f.phase === "open") {
            ctx.clearRect(0, 0, w, h);
            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, f.open * Math.hypot(w, h) * 0.6, 0, Math.PI * 2);
            ctx.clip();
            if (base) ctx.drawImage(base, 0, 0);
            ctx.restore();
          } else {
            const under = layers[f.from];
            const over = layers[f.from + 1];
            if (under) ctx.drawImage(under, 0, 0);
            const y = Math.round(f.edge * h);
            if (over && y > 0) ctx.drawImage(over, 0, 0, w, y, 0, 0, w, y);
            if (f.line) {
              ctx.fillStyle = GEN_SWEEP_LINE;
              ctx.fillRect(0, y - k, w, 2 * k);
            }
          }
          frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
      })
      .catch(() => finish.current());
    // Reduce Motion: the picture fades in over the wait's ground.
    const fade = (w: number, h: number) => {
      const start = performance.now();
      const tick = (now: number) => {
        const a = Math.min(1, (now - start) / REVEAL_FADE_MS);
        ctx.fillStyle = GEN_GROUND;
        ctx.fillRect(0, 0, w, h);
        ctx.globalAlpha = a;
        ctx.drawImage(img, 0, 0, w, h);
        ctx.globalAlpha = 1;
        if (a >= 1) return finish.current();
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    };
    // Never stuck over the picture: past its time the arrival gives way whatever happened.
    const guard = window.setTimeout(() => finish.current(), REVEAL_TOTAL_MS + 4000);
    return () => {
      stop = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(guard);
    };
  }, [src]);
  return <canvas ref={ref} className="gen-card__arrival" />;
}

/** The picture as the card shows it (`object-fit: contain` on the dark ground), as a layer of the arrival. */
function photoCanvas(img: HTMLImageElement, w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const x = c.getContext("2d");
  if (!x) return c;
  x.fillStyle = GEN_GROUND;
  x.fillRect(0, 0, w, h);
  const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * s;
  const dh = img.naturalHeight * s;
  x.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  return c;
}

/** One pass: the shown picture sampled to `cols` cells, dithered, and drawn back up with its cells square. */
function passCanvas(
  img: HTMLImageElement,
  cols: number,
  kind: (typeof REVEAL_PASSES)[number]["kind"],
  w: number,
  h: number,
) {
  const photo = photoCanvas(img, w, h);
  const rows = passRows(cols, w, h);
  const small = document.createElement("canvas");
  small.width = cols;
  small.height = rows;
  const s = small.getContext("2d");
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const x = c.getContext("2d");
  if (!s || !x) return photo;
  s.drawImage(photo, 0, 0, cols, rows);
  const data = s.getImageData(0, 0, cols, rows);
  s.putImageData(new ImageData(ditherPass(data.data, cols, rows, kind), cols, rows), 0, 0);
  x.imageSmoothingEnabled = false;
  x.drawImage(small, 0, 0, w, h);
  return c;
}

/** The thin bar on the foot's top edge: its filled part, then a dithered head. */
function Bar({ since, expectedMs }: { since: number; expectedMs: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let timer = 0;
    const draw = () => {
      const k = scale();
      const w = Math.max(1, Math.round(canvas.clientWidth * k));
      const h = Math.max(1, Math.round(2 * k));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const end = Math.round(w * waitProgress(Date.now() - since, expectedMs));
      const head = Math.round(24 * k);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = GEN_TONES.words;
      ctx.fillRect(0, 0, Math.max(0, end - head), h);
      for (let x = Math.max(0, end - head); x < end; x++) {
        const a = (end - x) / head;
        for (let y = 0; y < h; y++) if (a > bayer(x, y) * 0.9) ctx.fillRect(x, y, 1, 1);
      }
    };
    draw();
    // Its progress is minutes long: twice a second is smooth enough, and still with reduced motion it only steps.
    timer = window.setInterval(draw, 500);
    return () => window.clearInterval(timer);
  }, [since, expectedMs]);
  return <canvas ref={ref} className="gen-card__bar" />;
}

/** Whether the card is narrow (a phone's column, a tall picture's card): measured, as the button changes with it. */
function useNarrow(ref: React.RefObject<HTMLElement | null>) {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Not laid out yet (width 0): the wide foot, as the card's own CSS width says it will be.
    const read = () => {
      const w = el.getBoundingClientRect().width;
      setNarrow(w > 0 && w < NARROW_PX);
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
  return narrow;
}
