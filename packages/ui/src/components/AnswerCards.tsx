import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { type AnswerCard, type AnswerDirective, type AnswerSource, ratingText, reviewsText } from "../answer/cards";
import { type Box, fitView, MAX_ZOOM, placedPins, TILE } from "../answer/map";
import { Icon } from "../icons/Icon";
import { Dialog, DialogBody } from "./Dialog";

/**
 * Rich answers (docs/adr/doug-0054-rich-answers.md): what an agent found, drawn where its reply's line names it. A
 * place's card (photo, name, rating, address, price), a page's (its picture, title, site), pictures in a row, places
 * on a map. Pictures and map tiles come from the server (`pictureUrl`, `tileUrl`), never straight from the sites.
 */

export interface AnswerWords {
  /** "Aberto agora" / "Fechado agora". */
  openNow: string;
  closedNow: string;
  /** The map's expand button and its dialog's title. */
  expandMap: string;
  mapTitle: string;
  close: string;
  zoomIn: string;
  zoomOut: string;
  /** "Fontes". */
  sources: string;
  /** The tiles' credit, as the tile service asks for it. */
  attribution: string;
}

export interface AnswerViews {
  /** A card's picture through the server; null: none to load. */
  pictureUrl: (card: AnswerCard) => string | null;
  /** A map tile through the server (its light look, dimmed in dark mode); null: no maps (pins on a plain ground). */
  tileUrl: ((z: number, x: number, y: number) => string) | null;
  language: string;
  words: AnswerWords;
}

/** One `::card`, `::map` or `::images` line, with the cards it names (`undefined`: still on its way). */
export function AnswerBlock({
  directive,
  cards,
  views,
}: {
  directive: AnswerDirective;
  cards: Record<string, AnswerCard | undefined>;
  views: AnswerViews;
}) {
  const named = directive.refs.map((id) => ({ id, card: cards[id] }));
  if (directive.kind === "map") {
    const places = named.flatMap(({ card }) => (card && card.lat != null && card.lng != null ? [card] : []));
    if (places.length === 0)
      return named.some((n) => !n.card) ? <div className="ac-answer-map ac-answer-ghost" /> : null;
    return <AnswerMap places={places} views={views} />;
  }
  if (directive.kind === "images") {
    return (
      <div className="ac-answer-images">
        {named.map(({ id, card }) =>
          card ? <AnswerImage key={id} card={card} views={views} /> : <span key={id} className="ac-answer-ghost" />,
        )}
      </div>
    );
  }
  return (
    <div className="ac-answer-cards">
      {named.map(({ id, card }) =>
        card ? <AnswerCardView key={id} card={card} views={views} /> : <AnswerCardGhost key={id} />,
      )}
    </div>
  );
}

/** A picture from the server that steps aside when it has none. */
function Picture({
  card,
  views,
  className,
  onGone,
}: {
  card: AnswerCard;
  views: AnswerViews;
  className: string;
  /** Told when it has no picture after all: what holds it goes too. */
  onGone?: () => void;
}) {
  const src = views.pictureUrl(card);
  const [failed, setFailed] = useState(false);
  const gone = () => {
    setFailed(true);
    onGone?.();
  };
  if (!src || failed) return null;
  return (
    <img
      className={className}
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      onError={gone}
      onLoad={(e) => {
        // A 1×1 tracker or a tiny icon isn't a picture of the place.
        if (e.currentTarget.naturalWidth < 48) gone();
      }}
    />
  );
}

function AnswerCardGhost() {
  return (
    <div className="ac-answer-card" aria-hidden>
      <span className="ac-answer-card__pic ac-answer-ghost" />
      <span className="ac-answer-card__body">
        <span className="ac-answer-ghost ac-answer-ghost--line" />
        <span className="ac-answer-ghost ac-answer-ghost--line ac-answer-ghost--short" />
      </span>
    </div>
  );
}

/** "★ 4,6 (2.830)". */
function Rating({ card, language }: { card: AnswerCard; language: string }) {
  if (card.rating == null) return null;
  return (
    <span className="ac-answer-card__rating">
      <Icon name="star" size={14} />
      <b>{ratingText(card.rating, language)}</b>
      {card.reviews != null && <span className="ac-answer-card__quiet">({reviewsText(card.reviews, language)})</span>}
    </span>
  );
}

export function AnswerCardView({ card, views }: { card: AnswerCard; views: AnswerViews }) {
  const sub = card.kind === "place" ? card.address : card.site;
  const facts = card.kind === "place" && (card.rating != null || card.price || card.open != null) && (
    <span className="ac-answer-card__facts">
      <Rating card={card} language={views.language} />
      {card.price && <span className="ac-answer-card__price">{card.price}</span>}
      {card.open != null && (
        <span className="ac-answer-card__quiet">{card.open ? views.words.openNow : views.words.closedNow}</span>
      )}
    </span>
  );
  const title = card.url ? (
    <a className="ac-answer-card__title ac-captop ac-link" href={card.url} target="_blank" rel="noopener noreferrer">
      {card.title}
    </a>
  ) : (
    <span className="ac-answer-card__title ac-captop">{card.title}</span>
  );
  return (
    <div className="ac-answer-card" data-kind={card.kind}>
      <Picture card={card} views={views} className="ac-answer-card__pic" />
      <div className="ac-answer-card__body">
        {title}
        {sub && <span className="ac-answer-card__sub">{sub}</span>}
        {facts}
        {card.kind === "page" && card.text && <span className="ac-answer-card__text">{card.text}</span>}
      </div>
    </div>
  );
}

function AnswerImage({ card, views }: { card: AnswerCard; views: AnswerViews }) {
  // A picture that doesn't load leaves no empty plate in the row.
  const [gone, setGone] = useState(!views.pictureUrl(card));
  if (gone) return null;
  const picture = <Picture card={card} views={views} className="ac-answer-images__pic" onGone={() => setGone(true)} />;
  return card.url ? (
    <a
      className="ac-answer-images__cell"
      href={card.url}
      target="_blank"
      rel="noopener noreferrer"
      title={card.credit ?? card.title}
    >
      {picture}
    </a>
  ) : (
    <span className="ac-answer-images__cell">{picture}</span>
  );
}

/** "Fontes" under a reply: the sites it drew on, first letters in a row, the list when opened. */
export function AnswerSources({ sources, words }: { sources: AnswerSource[]; words: Pick<AnswerWords, "sources"> }) {
  const [open, setOpen] = useState(false);
  if (sources.length === 0) return null;
  return (
    <div className="ac-answer-sources">
      <button
        type="button"
        className="ac-answer-sources__toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="ac-answer-sources__marks" aria-hidden>
          {sources.slice(0, 3).map((s) => (
            <span key={s.site} className="ac-answer-sources__mark">
              {s.site.slice(0, 1).toUpperCase()}
            </span>
          ))}
        </span>
        {words.sources}
      </button>
      {open && (
        <ul className="ac-answer-sources__list">
          {sources.map((s) => (
            <li key={s.url}>
              <a className="ac-link" href={s.url} target="_blank" rel="noopener noreferrer">
                {s.title || s.site}
              </a>
              <span className="ac-answer-sources__site">{s.site}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ——— The map ———

function AnswerMap({ places, views }: { places: AnswerCard[]; views: AnswerViews }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <div className="ac-answer-map">
        <MapView places={places} views={views} />
        <button
          type="button"
          className="ac-answer-map__expand"
          aria-label={views.words.expandMap}
          onClick={() => setExpanded(true)}
        >
          <Icon name="expand" size={16} />
        </button>
      </div>
      <Dialog
        open={expanded}
        onOpenChange={setExpanded}
        title={views.words.mapTitle}
        closeLabel={views.words.close}
        width={960}
      >
        <DialogBody>
          <div className="ac-answer-map ac-answer-map--big">
            <MapView places={places} views={views} interactive />
          </div>
        </DialogBody>
      </Dialog>
    </>
  );
}

/**
 * Where the map's own controls sit (`.ac-answer-map__expand`, `__zoom`, `__credit`), with room around them: no pin
 * goes under one.
 */
function mapControls(size: { w: number; h: number }, interactive: boolean, credit: boolean): Box[] {
  const out: Box[] = [];
  if (!interactive) out.push({ l: size.w - 48, r: size.w, t: 0, b: 48 });
  else out.push({ l: size.w - 48, r: size.w, t: size.h - 120, b: size.h });
  if (credit) out.push({ l: 0, r: 120, t: size.h - 22, b: size.h });
  return out;
}

function MapView({
  places,
  views,
  interactive = false,
}: {
  places: AnswerCard[];
  views: AnswerViews;
  interactive?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    // The window too: a page laid out at one width and shown at another refits the map.
    window.addEventListener("resize", read);
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    watch?.observe(el);
    return () => {
      window.removeEventListener("resize", read);
      watch?.disconnect();
    };
  }, []);
  const points = useMemo(() => places.map((p) => ({ card: p, lat: p.lat as number, lng: p.lng as number })), [places]);
  const fit = useMemo(() => (size.w > 0 ? fitView(points, size.w, size.h) : null), [points, size.w, size.h]);
  // Moved by the person (the expanded map): a zoom and a center of their own.
  const [moved, setMoved] = useState<{ zoom: number; cx: number; cy: number } | null>(null);
  const view = moved ?? fit;
  const [chosen, setChosen] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);

  const zoomBy = (step: number) => {
    if (!view) return;
    const zoom = Math.max(2, Math.min(MAX_ZOOM + 1, view.zoom + step));
    const k = 2 ** (zoom - view.zoom);
    setMoved({ zoom, cx: view.cx * k, cy: view.cy * k });
  };
  const onDown = (e: ReactPointerEvent) => {
    if (!interactive || !view) return;
    drag.current = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || !view) return;
    setMoved({ zoom: view.zoom, cx: d.cx - (e.clientX - d.x), cy: d.cy - (e.clientY - d.y) });
  };
  const onUp = () => {
    drag.current = null;
  };

  const tiles: { key: string; src: string; left: number; top: number }[] = [];
  if (view && views.tileUrl && size.w > 0) {
    const left = view.cx - size.w / 2;
    const top = view.cy - size.h / 2;
    const n = 2 ** view.zoom;
    for (let ty = Math.floor(top / TILE); ty * TILE < top + size.h; ty++) {
      if (ty < 0 || ty >= n) continue;
      for (let tx = Math.floor(left / TILE); tx * TILE < left + size.w; tx++) {
        const wrapped = ((tx % n) + n) % n;
        tiles.push({
          key: `${view.zoom}/${tx}/${ty}`,
          src: views.tileUrl(view.zoom, wrapped, ty),
          left: tx * TILE - left,
          top: ty * TILE - top,
        });
      }
    }
  }

  return (
    <div
      ref={box}
      className="ac-answer-map__view"
      data-interactive={interactive || undefined}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      {tiles.map((t) => (
        <img
          key={t.key}
          className="ac-answer-map__tile"
          src={t.src}
          alt=""
          draggable={false}
          style={{ left: t.left, top: t.top }}
        />
      ))}
      {view &&
        placedPins(points, view, size, chosen, mapControls(size, interactive, Boolean(views.tileUrl))).map(
          ({ p, x, y, shape, named }) => {
            const on = chosen === p.card.id;
            return (
              <button
                key={p.card.id}
                type="button"
                className={shape === "dot" ? "ac-answer-map__pin ac-answer-map__pin--dot" : "ac-answer-map__pin"}
                data-on={on || undefined}
                style={{ left: x, top: y }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => setChosen(on ? null : p.card.id)}
                aria-label={p.card.title}
              >
                {shape === "dot" ? (
                  <span className="ac-answer-map__dot" />
                ) : (
                  <span className="ac-answer-map__bubble">
                    {p.card.rating != null ? (
                      <>
                        <Icon name="star" size={14} />
                        {ratingText(p.card.rating, views.language)}
                      </>
                    ) : (
                      <span className="ac-answer-map__dot" />
                    )}
                  </span>
                )}
                {named && <span className="ac-answer-map__name">{p.card.title}</span>}
              </button>
            );
          },
        )}
      {interactive && (
        <span className="ac-answer-map__zoom">
          <button type="button" aria-label={views.words.zoomIn} onClick={() => zoomBy(1)}>
            <Icon name="plus" size={16} />
          </button>
          <button type="button" aria-label={views.words.zoomOut} onClick={() => zoomBy(-1)}>
            <Icon name="dash" size={16} />
          </button>
        </span>
      )}
      {views.tileUrl && <span className="ac-answer-map__credit">{views.words.attribution}</span>}
    </div>
  );
}
