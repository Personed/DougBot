import { Tabs as RTabs } from "radix-ui";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../cx";
import { useStripScroll } from "../hooks/useStripScroll";
import { prefersReducedMotion } from "../sky/engine";

export interface TabItem<V extends string> {
  value: V;
  label: ReactNode;
  /** Shown after the label in tabular numbers. */
  count?: number;
}

interface LensRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Last measured tab geometry per `lensKey`, so route-switching tabs (e.g. ApprovalsTabs) glide from the prior tab. */
const lensPositions = new Map<string, LensRect>();
const LENS_CACHE_MAX = 24;

function rememberLensRect(key: string, rect: LensRect) {
  if (lensPositions.size >= LENS_CACHE_MAX && !lensPositions.has(key)) {
    const oldest = lensPositions.keys().next().value;
    if (oldest !== undefined) lensPositions.delete(oldest);
  }
  lensPositions.set(key, rect);
}

/**
 * Tabs (Radix: arrow keys between tabs, `tablist`/`tab`/`tabpanel`). `segmented`: the tabs look like the
 * Segmented control (a track, the raised pill slides under the chosen tab), e.g. under the agent's card.
 * `lens`: adds a subtle Vidro Lima sliding pill under the active tab (compositor-only transform, zero idle cost).
 */
export function Tabs<V extends string>({
  value,
  onValueChange,
  items,
  label,
  variant = "line",
  lens = false,
  lensKey,
  after,
  bar,
  children,
}: {
  value: V;
  onValueChange: (value: V) => void;
  items: TabItem<V>[];
  label: string;
  variant?: "line" | "segmented";
  /** Renders a sliding Vidro Lima glass lens behind the active tab (`line` variant). */
  lens?: boolean;
  /** Optional stable key so the lens glides smoothly across route-mounted tab bars. */
  lensKey?: string;
  /** At the end of the list, after the tabs: a menu of the tabs that don't fit ("More"). */
  after?: ReactNode;
  /**
   * A class for a box around the list: a strip that sticks takes its ground and hairline there, so the strip's own
   * fade at a scrolled side never turns the ground see-through over what scrolls under it.
   */
  bar?: string;
  children: ReactNode;
}) {
  const seg = variant === "segmented";
  const withLens = Boolean(lens && !seg);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const lensRef = useRef<HTMLSpanElement>(null);
  const prevLensRef = useRef<LensRect | null>(null);
  const glideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useStripScroll(listRef);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const [lensReady, setLensReady] = useState(false);
  const [gliding, setGliding] = useState(false);
  const index = Math.max(
    0,
    items.findIndex((i) => i.value === value),
  );
  // As in Segmented: measured after every render, and again when the chosen tab resizes (a badge arriving).
  useLayoutEffect(() => {
    if (!seg) return;
    const el = refs.current[index];
    if (!el) return;
    const measure = () =>
      setPill((p) =>
        p && p.x === el.offsetLeft && p.w === el.offsetWidth ? p : { x: el.offsetLeft, w: el.offsetWidth },
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  });

  useEffect(
    () => () => {
      if (glideTimerRef.current) clearTimeout(glideTimerRef.current);
    },
    [],
  );

  // Measure the active tab for the sliding Vidro Lima lens; never runs in idle.
  useLayoutEffect(() => {
    if (!withLens) {
      setLensReady(false);
      return;
    }
    const el = refs.current[index];
    const lensEl = lensRef.current;
    if (!el || !lensEl) return;

    const applyRect = (r: LensRect) => {
      lensEl.style.setProperty("--lens-x", `${r.x}px`);
      lensEl.style.setProperty("--lens-y", `${r.y}px`);
      lensEl.style.setProperty("--lens-w", `${r.w}px`);
      lensEl.style.setProperty("--lens-h", `${r.h}px`);
    };

    const sync = () => {
      const next: LensRect = {
        x: el.offsetLeft,
        y: el.offsetTop,
        w: el.offsetWidth,
        h: el.offsetHeight,
      };
      if (next.w <= 0 || next.h <= 0) {
        setLensReady(false);
        return;
      }
      const prev = prevLensRef.current ?? (lensKey ? lensPositions.get(lensKey) : null) ?? null;
      const moved = Boolean(prev && (prev.x !== next.x || prev.y !== next.y || prev.w !== next.w || prev.h !== next.h));
      prevLensRef.current = next;
      if (lensKey) rememberLensRect(lensKey, next);

      if (prev && moved && !prefersReducedMotion()) {
        lensEl.style.transition = "none";
        applyRect(prev);
        void lensEl.offsetWidth;
        lensEl.style.transition = "";
        applyRect(next);
        setGliding(true);
        if (glideTimerRef.current) clearTimeout(glideTimerRef.current);
        glideTimerRef.current = setTimeout(() => {
          glideTimerRef.current = null;
          setGliding(false);
        }, 480);
      } else {
        if (!prev) {
          lensEl.style.transition = "none";
          applyRect(next);
          void lensEl.offsetWidth;
          lensEl.style.transition = "";
        } else {
          applyRect(next);
        }
      }
      setLensReady(true);
    };

    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [withLens, index, lensKey]);

  // A strip too narrow for its tabs scrolls sideways: the chosen tab is brought into it, also when a link chose it.
  // By the strip's own scroll, so the page never moves.
  useLayoutEffect(() => {
    const el = refs.current[index];
    const list = el?.parentElement;
    if (!el || !list) return;
    const tab = el.getBoundingClientRect();
    const strip = list.getBoundingClientRect();
    if (tab.left < strip.left) list.scrollLeft -= strip.left - tab.left;
    else if (itemRightPast(tab, strip)) list.scrollLeft += tab.right - strip.right;
  }, [index]);
  const list = (
    <RTabs.List
      ref={listRef}
      className={seg ? "ac-seg ac-tabs--seg" : cx("ac-tabs", withLens && "ac-tabs--lens", lensReady && "has-lens")}
      aria-label={label}
    >
      {seg && pill && (
        <span
          className="ac-seg__pill"
          aria-hidden="true"
          style={{ "--x": `${pill.x}px`, "--w": `${pill.w}px` } as CSSProperties}
        />
      )}
      {items.map((item, i) => (
        <RTabs.Trigger
          key={item.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          value={item.value}
          className={seg ? "ac-seg__item" : "ac-tab"}
          data-on={(seg && item.value === value) || undefined}
        >
          {item.label}
          {item.count !== undefined && (
            <>
              {" "}
              <span className="ac-tab__count">{item.count}</span>
            </>
          )}
        </RTabs.Trigger>
      ))}
      {after}
      {withLens && (
        <span
          ref={lensRef}
          className="ac-tabs__lens"
          aria-hidden="true"
          data-ready={lensReady ? "true" : undefined}
          data-gliding={gliding ? "true" : undefined}
          onTransitionEnd={(e) => {
            if (e.propertyName === "transform") setGliding(false);
          }}
        />
      )}
    </RTabs.List>
  );
  return (
    <RTabs.Root value={value} onValueChange={(v) => onValueChange(v as V)} style={{ display: "contents" }}>
      {bar ? <div className={bar}>{list}</div> : list}
      {children}
    </RTabs.Root>
  );
}

function itemRightPast(tab: DOMRect, strip: DOMRect) {
  return tab.right > strip.right;
}

/** Its layout is in the stylesheet: an inline `display` would beat the `hidden` Radix puts on an inactive panel. */
export function TabPanel({ value, children }: { value: string; children: ReactNode }) {
  return (
    <RTabs.Content value={value} className="ac-tabpanel">
      {children}
    </RTabs.Content>
  );
}
