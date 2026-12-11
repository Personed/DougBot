import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * A column that scrolls on its own fades out at an edge only while there is more to scroll past it (no hard cut): sets
 * `data-fade-top` and `data-fade-bottom` on it from its scroll position, which its CSS turns into a mask (the
 * sidebar's list, a new agent's card). A row that scrolls sideways (`axis: "x"`) gets `data-fade-start` and
 * `data-fade-end` (a new agent's band on a narrow phone). Checked on scroll, when it or its children resize, and when
 * `deps` change (content that loads or swaps without resizing them).
 */
export function useScrollEdges(ref: RefObject<HTMLElement | null>, deps: readonly unknown[], axis: "x" | "y" = "y") {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Written only when it changes: a rewrite of the same value still restyles the list.
    const set = (key: string, on: boolean) => {
      const v = String(on);
      if (el.dataset[key] !== v) el.dataset[key] = v;
    };
    const edges = () => {
      if (axis === "x") {
        set("fadeStart", el.scrollLeft > 1);
        set("fadeEnd", el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
        return;
      }
      set("fadeTop", el.scrollTop > 1);
      set("fadeBottom", el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    };
    // Read once a frame, after the browser lays out anyway: read at once on every change of the list (the sidebar's,
    // with each unread count), it forced a layout of the page each time.
    let frame = 0;
    const later = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          edges();
        });
    };
    later();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    el.addEventListener("scroll", later, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      ro?.disconnect();
      el.removeEventListener("scroll", later);
    };
  }, [ref, axis, ...deps]);
}

const SIDEBAR_PARTS = {
  section: ".sidebar__section",
  head: ".sidebar__section-head",
  body: ".sidebar__section-body",
  label: ".sidebar__label",
};

/** A section kept below the fold with its rows: its name, and the way to it (the cue's press). */
export type BelowFold = { label: string; reveal: () => void };

/**
 * A section's heading never ends the visible part of a scrolling list on its own (a "keep with next", as in print): a
 * heading in sight whose first row isn't at least half in sight moves below the fold with its rows, so the list ends on
 * the rows above it. A new workspace's sidebar is the case it was made for: its last section's heading sat on the
 * bottom edge with all its rows below it, which read as an empty section. The space goes above the column's child that
 * holds the section (a margin, which no resize observer sees, so placing it never loops). Checked when the column or
 * its children resize and when `deps` change, never on scroll: a gap must not open under the person's eyes.
 *
 * Answers the first section whose heading is below the fold (the one it moved, or one further down the list), for a
 * cue at the list's foot ("Time ↓") that goes to it; null while every section's heading is in sight or above it.
 */
export function useKeepWithNext(
  ref: RefObject<HTMLElement | null>,
  deps: readonly unknown[],
  parts = SIDEBAR_PARTS,
): BelowFold | null {
  const [below, setBelow] = useState<BelowFold | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The first section whose heading is still under the fold, as the person scrolls.
    const check = () => {
      const fold = el.getBoundingClientRect().top + el.clientHeight - 4;
      let target: HTMLElement | null = null;
      let label = "";
      for (const b of Array.from(el.children) as HTMLElement[]) {
        const head = b.querySelector<HTMLElement>(parts.head);
        const name = head?.querySelector(parts.label)?.textContent?.trim();
        if (!head || !name || head.getBoundingClientRect().height === 0) continue;
        if (head.getBoundingClientRect().top >= fold) {
          target = b;
          label = name;
          break;
        }
      }
      setBelow((now) => {
        if (!target) return null;
        if (now?.label === label) return now;
        const to = target;
        return { label, reveal: () => to.scrollIntoView({ block: "start", behavior: "smooth" }) };
      });
    };
    const place = () => {
      const blocks = Array.from(el.children) as HTMLElement[];
      for (const b of blocks) if (b.style.marginTop) b.style.removeProperty("margin-top");
      const box = el.getBoundingClientRect();
      const fold = box.top + el.clientHeight;
      for (const b of blocks) {
        const section = b.matches(parts.section) ? b : b.querySelector<HTMLElement>(parts.section);
        const head = section?.querySelector<HTMLElement>(parts.head)?.getBoundingClientRect();
        const row = section?.querySelector<HTMLElement>(parts.body)?.firstElementChild?.getBoundingClientRect();
        if (!head || !row || head.height === 0 || row.height === 0) continue;
        if (head.top > box.top && head.top < fold && row.top + row.height / 2 > fold) {
          b.style.marginTop = `${Math.ceil(fold - head.top)}px`;
          break;
        }
      }
      check();
    };
    // Once a frame, after the browser lays out anyway: placed at once on every change of the sidebar (an unread count,
    // a presence dot) and checked on every scroll event, it forced the page's layout two times each.
    let frame = 0;
    let wants: "place" | "check" | null = null;
    const later = (what: "place" | "check") => {
      if (wants !== "place") wants = what;
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          const run = wants;
          wants = null;
          if (run === "place") place();
          else if (run === "check") check();
        });
    };
    later("place");
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => later("place"));
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    const scrolled = () => later("check");
    el.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      ro?.disconnect();
      el.removeEventListener("scroll", scrolled);
    };
  }, [ref, parts, ...deps]);
  return below;
}
