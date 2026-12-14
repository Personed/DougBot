/**
 * The avatars' motion off screen (docs/adr/doug-0084-avatar-motion.md): one observer for every moving face on the
 * page, which marks a face out of sight with `data-offscreen`, and the CSS pauses its loops there. No state, no render:
 * the attribute is set on the element itself, so a list of fifty faces costs one `observe` each and nothing per frame.
 */
let observer: IntersectionObserver | null | undefined;

function shared(): IntersectionObserver | null {
  if (observer !== undefined) return observer;
  observer =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver(
          (entries) => {
            for (const e of entries) e.target.toggleAttribute("data-offscreen", !e.isIntersecting);
          },
          // A little past the edges, so a face scrolled in is already moving when it shows.
          { rootMargin: "64px" },
        );
  return observer;
}

/** Forgets the shared observer, so a test can install its own `IntersectionObserver` first. */
export function resetAvatarMotion(): void {
  observer?.disconnect();
  observer = undefined;
}

/** Watches `el` until the returned function is called. */
export function watchAvatarMotion(el: Element): () => void {
  const io = shared();
  if (!io) return () => {};
  io.observe(el);
  return () => {
    io.unobserve(el);
    el.removeAttribute("data-offscreen");
  };
}

/** A face's own place in its breath, from its name: faces side by side never breathe in step. */
export function breathPhase(seed: number): string {
  return `${-(seed % BREATH_S).toFixed(2)}s`;
}

/** One breath, in seconds (`db-respira` in doug.css). */
export const BREATH_S = 6.4;

/**
 * A picture that fades in once it is decoded (`data-loaded`), over what stood before it. One already in the cache is
 * there at once: no fade over a face seen a moment ago.
 */
export function markLoaded(img: HTMLImageElement | null): void {
  if (img?.complete && img.naturalWidth > 0) img.setAttribute("data-loaded", "");
}
