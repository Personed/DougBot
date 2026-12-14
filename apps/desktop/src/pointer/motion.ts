import { type KeyboardEvent, type MouseEvent, type PointerEvent, useLayoutEffect, useRef } from "react";
import type { ScreenHitRect } from "../host/types";
import { mix, prefersReducedMotion, springKeyframes } from "../notch/spring-motion";
import { inView, type Pin, type Point, placePanel, type Size } from "./selection";

const animations = new WeakMap<HTMLElement, Animation>();
const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
const dimensions = (element: HTMLElement) => ({ width: element.offsetWidth, height: element.offsetHeight });
const translate = (point: Point) => `translate3d(${point.x}px, ${point.y}px, 0)`;

function spring(element: HTMLElement, duration: number, frame: (progress: number) => Keyframe) {
  animations.get(element)?.cancel();
  if (!element.animate || prefersReducedMotion()) return;
  const frames = springKeyframes({ response: 1, dampingFraction: 0.9 }, frame, 24);
  const animation = element.animate(frames, { duration });
  animations.set(element, animation);
  const release = () => {
    if (animations.get(element) === animation) animations.delete(element);
  };
  void animation.finished.then(release, release);
}

export function moveFrame(element: HTMLElement, target: ScreenHitRect, dragging: boolean) {
  const before = dragging ? target : element.getBoundingClientRect();
  const width = Math.max(1, target.width);
  const height = Math.max(1, target.height);
  const scaleX = before.width / width;
  const scaleY = before.height / height;
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
  element.style.transform = translate(target);
  if (dragging) {
    animations.get(element)?.cancel();
    return;
  }
  const stretch = Math.max(scaleX, scaleY, 1 / scaleX, 1 / scaleY);
  const animate = stretch < 3 && Math.hypot(before.x - target.x, before.y - target.y) < 480;
  spring(element, animate ? 175 : 145, (progress) => ({
    transform: animate
      ? `${translate({ x: mix(before.x, target.x, progress), y: mix(before.y, target.y, progress) })} scale(${mix(scaleX, 1, progress)}, ${mix(scaleY, 1, progress)})`
      : `${translate(target)} scale(${mix(0.985, 1, progress)})`,
    opacity: animate ? 1 : progress,
  }));
}

export function dismiss(root: HTMLElement | null, close: () => void) {
  if (!root?.animate || prefersReducedMotion()) return close();
  if (root.inert) return;
  root.inert = true;
  const exit = root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 105, easing: "ease-out", fill: "forwards" });
  root.querySelector(".pt-panel")?.animate([{ scale: "1" }, { scale: "0.985" }], { duration: 105, easing: "ease-out" });
  exit.onfinish = () => {
    if (root.isConnected) close();
  };
}

type Placement = { point: Point; size: Size; above: boolean };
type Drag = { origin: Point; start: Point; pointerId: number };

export function usePanelMotion(pointing: boolean, pins: Pin[]) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const placement = useRef<Placement | null>(null);
  const anchors = useRef<ScreenHitRect[]>([]);
  useLayoutEffect(() => {
    if (pointing || !placement.current) anchors.current = pins.map((pin) => pin.hit.rect);
  }, [pins, pointing]);

  const move = (point: Point) => {
    const node = panel.current;
    const old = placement.current;
    if (!node || !old) return;
    old.point = inView(point, old.size, viewport());
    node.style.transform = translate(old.point);
  };

  const cancelMove = () => {
    const active = drag.current;
    if (!active) return false;
    drag.current = null;
    move(active.origin);
    return true;
  };

  useLayoutEffect(() => {
    const node = panel.current;
    if (pointing || !node) return;
    const layers = new Map<HTMLElement, { top: number; height: number }>();
    const layout = () => {
      const size = dimensions(node);
      const bounds = viewport();
      const old = placement.current;
      const point = old
        ? inView({ x: old.point.x, y: old.point.y + (old.above ? old.size.height - size.height : 0) }, size, bounds)
        : placePanel(anchors.current, size, bounds);
      const target = anchors.current.at(-1);
      const above = old?.above ?? (!!target && point.y + size.height <= target.y);
      node.toggleAttribute("data-above", above);
      node.style.transform = translate(point);
      placement.current = { point, size, above };
      const glass = node.querySelector<HTMLElement>(".pt-glass");
      const heightChanged = old && old.size.height !== size.height && size.height > 0;
      const delta = old ? old.point.y - point.y : 0;
      if (heightChanged && glass) {
        const transform = new DOMMatrixReadOnly(getComputedStyle(glass).transform);
        const ratio = (old.size.height * transform.m22) / size.height;
        spring(glass, 290, (progress) => ({
          transform: `translateY(${mix(delta + transform.m42, 0, progress)}px) scaleY(${mix(ratio, 1, progress)})`,
        }));
      }
      for (const layer of node.querySelectorAll<HTMLElement>("[data-flow]")) {
        const top = layer.offsetTop + (layer.querySelector<HTMLElement>(".pt-dock")?.offsetTop ?? 0);
        const height = layer.offsetHeight;
        const previous = layers.get(layer);
        if (heightChanged) {
          const shift =
            (previous?.top ?? top) - top + delta + new DOMMatrixReadOnly(getComputedStyle(layer).transform).m42;
          const reveal = layer.dataset.flow === "stream" ? Math.max(0, height - (previous?.height ?? 0)) : 0;
          if (shift || reveal)
            spring(layer, 290, (progress) => ({
              transform: `translateY(${mix(shift, 0, progress)}px)`,
              ...(reveal ? { clipPath: `inset(0 0 ${mix(reveal, 0, progress)}px 0)` } : {}),
            }));
        }
        layers.set(layer, { top, height });
      }
      for (const layer of layers.keys()) if (!node.contains(layer)) layers.delete(layer);
      if (!old) {
        node.style.transformOrigin = target
          ? `${Math.max(0, Math.min(size.width, target.x + target.width / 2 - point.x))}px ${above ? "100%" : "0"}`
          : "50% 50%";
        spring(node, 300, (progress) => ({
          opacity: Math.min(1, progress * 1.5),
          scale: String(mix(0.955, 1, progress)),
          translate: `0 ${mix(above ? 8 : -8, 0, progress)}px`,
        }));
      }
    };
    layout();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(layout);
    observer?.observe(node);
    window.addEventListener("resize", layout);
    const abort = () => {
      if (placement.current && drag.current) {
        placement.current.point = drag.current.origin;
        node.style.transform = translate(drag.current.origin);
        drag.current = null;
      }
    };
    window.addEventListener("blur", abort);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", layout);
      window.removeEventListener("blur", abort);
      drag.current = null;
      placement.current = null;
    };
  }, [pointing]);

  const grip = {
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (!placement.current || event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        start: { x: event.clientX, y: event.clientY },
        origin: placement.current.point,
        pointerId: event.pointerId,
      };
    },
    onPointerMove(event: PointerEvent<HTMLButtonElement>) {
      const active = drag.current;
      if (!active || active.pointerId !== event.pointerId) return;
      move({
        x: active.origin.x + event.clientX - active.start.x,
        y: active.origin.y + event.clientY - active.start.y,
      });
    },
    onLostPointerCapture() {
      drag.current = null;
    },
    onPointerCancel: cancelMove,
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      if (!placement.current || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const { point } = placement.current;
      const step = event.shiftKey ? 40 : 8;
      move({
        x: point.x + (event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0),
        y: point.y + (event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0),
      });
    },
    onClick(event: MouseEvent<HTMLButtonElement>) {
      if (event.detail === 1 || !placement.current) return;
      move(placePanel(anchors.current, placement.current.size, viewport()));
    },
  };
  return { panel, grip, cancelMove };
}
