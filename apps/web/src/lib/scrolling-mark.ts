/*
 * Scrollers whose thumb shows only while they move (lab.css): one listener on the document marks the scroller with
 * `data-scrolling` while it scrolls and a moment after, and the stylesheet hides the thumb without it. An attribute,
 * not a `:hover`, since Chrome repaints a scrollbar when its element's style changes (layout.css's scroll-thumb rule).
 */
const SHOWS_WHILE_SCROLLING = ".dm-side__scroll";
const LINGER_MS = 700;

export function installScrollingMark() {
  const timers = new WeakMap<Element, number>();
  document.addEventListener(
    "scroll",
    (e) => {
      const el = e.target;
      if (!(el instanceof Element) || !el.matches(SHOWS_WHILE_SCROLLING)) return;
      el.setAttribute("data-scrolling", "");
      const before = timers.get(el);
      if (before !== undefined) window.clearTimeout(before);
      timers.set(
        el,
        window.setTimeout(() => el.removeAttribute("data-scrolling"), LINGER_MS),
      );
    },
    { capture: true, passive: true },
  );
}
