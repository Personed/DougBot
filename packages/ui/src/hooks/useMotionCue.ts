import { type RefObject, useLayoutEffect, useRef } from "react";

type Cue = "feedback" | "panel" | "tab" | "receipt" | "result";

/** Animate changes on a mounted surface. Never remount the content or defer a state change for an animation. */
export function useMotionCue(
  ref: RefObject<Element | null>,
  value: string | number | boolean | null | undefined,
  cue: Cue = "feedback",
) {
  const last = useRef(value);
  useLayoutEffect(() => {
    const previous = last.current;
    last.current = value;
    const node = ref.current;
    if (
      previous === value ||
      previous == null ||
      value == null ||
      !node?.animate ||
      typeof window.matchMedia !== "function"
    )
      return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduced.matches || document.hidden || node.closest("[hidden],[inert]")) return;
    const style = getComputedStyle(node);
    const token = cue === "panel" ? "--dur-panel" : cue === "tab" || cue === "result" ? "--dur-base" : "--dur-fast";
    const time = style.getPropertyValue(token).trim();
    const duration = Number.parseFloat(time) * (time.endsWith("ms") ? 1 : 1000);
    if (!(duration > 0)) return;
    const frames =
      cue === "result"
        ? [{ opacity: 0.7 }, { opacity: 0 }]
        : cue === "feedback"
          ? [
              { opacity: 0.45, transform: "scale(0.94)" },
              { opacity: 1, transform: "none" },
            ]
          : [{ opacity: cue === "tab" ? 0.68 : 0.4 }, { opacity: 1 }];
    const animation = node.animate(frames, { duration, easing: style.getPropertyValue("--out").trim() || "ease-out" });
    const cancel = () => animation.cancel();
    reduced.addEventListener?.("change", cancel);
    const detach = () => reduced.removeEventListener?.("change", cancel);
    animation.onfinish = detach;
    return () => {
      detach();
      cancel();
    };
  }, [ref, value, cue]);
}
