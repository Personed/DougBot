import { useEffect, useState } from "react";

/** Close to the viewport, with room to spare: a long conversation keeps only the frames near what is on screen. */
export function useNearScreen<T extends HTMLElement>() {
  // A callback ref, not a one-time effect: a block's box can appear only after its "open" click.
  const [el, setEl] = useState<T | null>(null);
  const [near, setNear] = useState(typeof IntersectionObserver !== "function");
  useEffect(() => {
    if (!el || typeof IntersectionObserver !== "function") return;
    const seen = new IntersectionObserver(([e]) => setNear(e?.isIntersecting ?? true), { rootMargin: "600px 0px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [el]);
  return { ref: setEl, near };
}
