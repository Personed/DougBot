import type { BoopAction, BoopFaceConfig } from "@talos/tokens/look";
import type BoopFaceElement from "boopface";
import type { BoopFaceSkin, BoopFaceSkinInfo, BoopFaceSkinSeries } from "boopface";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EstadoDoKit } from "../brand/talos-avatares.js";
import { cx } from "../cx";
import type { AgentAppearance } from "./AgentLook";
import type { AgentState } from "./Avatar";

export type BoopSkinCode = BoopFaceSkin;
export type BoopSkinInfo = BoopFaceSkinInfo;
export type BoopSkinSeries = BoopFaceSkinSeries;

export interface BoopSkinCatalog {
  series: readonly BoopSkinSeries[];
  skins: Readonly<Record<BoopSkinCode, BoopSkinInfo>>;
}

function isHeadlessDom(): boolean {
  if (typeof window === "undefined" || typeof customElements === "undefined") return true;
  // jsdom / happy-dom in unit tests lack full SVG/WebGL/NamedNodeMap iteration APIs needed by boopface-3d-layers.
  if (typeof navigator !== "undefined" && /HappyDOM|jsdom/i.test(navigator.userAgent)) return true;
  if (typeof Element !== "undefined" && typeof Element.prototype.animate !== "function") return true;
  return false;
}

/** Lazy-loads BoopFace's full 268-skin catalog and 22 series metadata for the face editor. */
export async function loadBoopSkinCatalog(): Promise<BoopSkinCatalog | null> {
  if (isHeadlessDom()) return null;
  try {
    const mod = await import("boopface");
    return { series: mod.SKIN_SERIES, skins: mod.SKINS };
  } catch {
    return null;
  }
}

/** Preset TALOS colors mapped to rich hex tones for BoopFace's plain color mode. */
const COLOR_HEX: Record<string, string> = {
  sky: "#2563eb",
  indigo: "#4f46e5",
  violet: "#7c3aed",
  rose: "#e11d48",
  amber: "#d97706",
  green: "#16a34a",
  teal: "#0d9488",
  graphite: "#27272a",
};

let boopReady: Promise<void> | null = null;

function boopFaceIsDefined(): boolean {
  return typeof customElements !== "undefined" && Boolean(customElements.get("boop-face"));
}

/** The faces' live kit waits for the conversation's first paint; until then the caller can show the light still face. */
const BOOP_FACE_FIRST_SCREEN_MS = 450;
const BOOP_FACE_IDLE_TIMEOUT_MS = 600;

type IdleGlobal = {
  requestIdleCallback?: (run: () => void, options: { timeout: number }) => number;
};

function ensureBoopFaceDefined(): Promise<void> | null {
  if (isHeadlessDom()) return null;
  if (customElements.get("boop-face")) return Promise.resolve();
  if (!boopReady) {
    boopReady = new Promise((resolve) => {
      const load = () => {
        void import("boopface").then(() => resolve()).catch(() => resolve());
      };
      setTimeout(() => {
        const idle = globalThis as unknown as IdleGlobal;
        if (typeof idle.requestIdleCallback === "function") {
          idle.requestIdleCallback(load, { timeout: BOOP_FACE_IDLE_TIMEOUT_MS });
        } else {
          load();
        }
      }, BOOP_FACE_FIRST_SCREEN_MS);
    });
  }
  return boopReady;
}

/** True once the live face's kit is registered: before it, the caller can show the kit's light still face. */
export function useBoopFaceReady(enabled = true): boolean {
  const [ready, setReady] = useState(boopFaceIsDefined);
  useEffect(() => {
    if (!enabled || ready) return;
    const loading = ensureBoopFaceDefined();
    if (!loading) return;
    let cancelled = false;
    const mark = () => {
      if (!cancelled) setReady(true);
    };
    void loading.then(() => {
      if (boopFaceIsDefined()) mark();
      else void customElements.whenDefined("boop-face").then(mark);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, ready]);
  return ready;
}

export function resolveBoopColor(color: AgentAppearance["color"] | undefined, fallback = "#0d9488"): string {
  if (!color) return fallback;
  if (color.startsWith("#")) return color;
  return COLOR_HEX[color] ?? fallback;
}

export interface BoopFaceAvatarProps {
  appearance?: AgentAppearance | null;
  /** Fallback hex color when appearance has no color or skin. */
  fallbackColor?: string;
  /** Live agent state (idle, thinking, writing, waiting, sleeping). */
  state?: AgentState;
  /** Kit state (ok, pensando, trabalhando, pedindo, terminou, dormindo). */
  estado?: EstadoDoKit;
  /** Size in pixels for `<boop-face size="...">`. */
  size?: number;
  /** One-shot or looping action preview (used in the face editor). */
  action?: BoopAction | null;
  /** Increment to replay the same `action` in the editor. */
  actionKey?: number;
  /** Allow interactive pointer/petting/squeeze/antenna-drag (defaults to true for size >= 40). */
  interactive?: boolean;
  className?: string;
}

/**
 * React wrapper around `<boop-face>` (CX-ArtLab/BoopFace) that applies every BoopFace setting,
 * maps TALOS agent runtime states to BoopFace expressions, and degrades safely in SSR / unit tests.
 */
export function BoopFaceAvatar({
  appearance,
  fallbackColor = "#0d9488",
  state = "idle",
  estado,
  size = 36,
  action,
  actionKey = 0,
  interactive,
  className,
}: BoopFaceAvatarProps) {
  const ref = useRef<BoopFaceElement | null>(null);
  const prevPhaseRef = useRef<string>("idle");
  const boop: BoopFaceConfig = appearance?.boop ?? {};
  const canInteract = interactive ?? size >= 40;

  const view = boop.view ?? "3d";
  const skin = boop.skin ?? null;
  const color = resolveBoopColor(appearance?.color, fallbackColor);
  const headShape = boop.headShape ?? "original";
  const petals = boop.petals ?? 5;
  const sides = boop.sides ?? 6;
  const headRoundness = boop.headRoundness;
  const eyeColor = boop.eyeColor ?? null;
  const eyeStyle = boop.eyeStyle ?? "round";
  const voiceLook = boop.voiceLook ?? null;
  const antenna = boop.antenna ?? true;
  const antennaDrag = canInteract ? (boop.antennaDrag ?? true) : false;
  const pointerFollow = canInteract ? (boop.pointerFollow ?? true) : false;
  const idleGaze = boop.idleGaze ?? true;
  const petting = canInteract ? (boop.petting ?? true) : false;
  const pressSqueeze = canInteract ? (boop.pressSqueeze ?? true) : false;
  const motion = boop.motion ?? "auto";
  const autoSleep = boop.autoSleep ?? 0;
  const wakeOn = boop.wakeOn ?? "activity";

  // BoopFace's runtime reads the element's attributes itself. Only pointer following and the shape options no
  // attribute can carry are set imperatively here; calling `setSkin` or `setHeadShape` again would rebuild the same
  // face a second time during the first paint.
  useEffect(() => {
    let cancelled = false;
    const apply = () => {
      if (cancelled) return;
      const el = ref.current;
      if (!el || typeof el.setPointerFollow !== "function") return;
      try {
        el.setPointerFollow(pointerFollow);
        if (headShape === "flower") el.setHeadShape("flower", { petals });
        else if (headShape === "polygon") el.setHeadShape("polygon", { sides });
        else if (headShape === "original" && typeof headRoundness === "number") {
          el.setHeadRoundness(headRoundness);
        }
      } catch {
        // Ignore transient errors while lazy chunks (3d/skins/shapes) load.
      }
    };
    const ready = ensureBoopFaceDefined();
    if (!ready) return;
    ready.then(() => {
      if (typeof customElements !== "undefined" && !customElements.get("boop-face")) {
        customElements.whenDefined("boop-face").then(apply);
      } else {
        apply();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [pointerFollow, headShape, petals, sides, headRoundness]);

  // Map TALOS live agent state to BoopFace expressions (when not overridden by editor preview action).
  useEffect(() => {
    if (action) return;
    const phase =
      estado === "dormindo" || state === "sleeping"
        ? "sleep"
        : estado === "pensando" || state === "thinking"
          ? "thinking"
          : estado === "trabalhando" || state === "writing"
            ? "working"
            : estado === "pedindo" || state === "waiting"
              ? "waiting"
              : estado === "terminou"
                ? "done"
                : "idle";
    if (phase === prevPhaseRef.current) return;
    prevPhaseRef.current = phase;
    const ready = ensureBoopFaceDefined();
    if (!ready) return;
    ready.then(() => {
      const el = ref.current;
      if (!el || typeof el.play !== "function") return;
      try {
        if (phase === "sleep") void el.sleep();
        else if (phase === "thinking") void el.startWaiting({ variant: "spin" });
        else if (phase === "working") void el.startWaiting({ variant: "wave" });
        else if (phase === "waiting") void el.play("wary");
        else if (phase === "done") {
          el.stopWaiting();
          void el.play("success");
        } else {
          el.stopWaiting();
          el.reset();
        }
      } catch {
        // Ignore if element unmounted before async chunk loaded.
      }
    });
  }, [state, estado, action]);

  // Editor action preview: plays any of the 42 BoopFace actions on demand.
  // biome-ignore lint/correctness/useExhaustiveDependencies: actionKey forces replaying the same action
  useEffect(() => {
    if (!action) return;
    const ready = ensureBoopFaceDefined();
    if (!ready) return;
    ready.then(() => {
      const el = ref.current;
      if (!el || typeof el.play !== "function") return;
      try {
        el.stopWaiting();
        if (action === "idle") el.reset();
        else if (action === "sleep") void el.sleep();
        else if (action === "wake") void el.wake();
        else if (action === "listening") void el.startListening();
        else if (action === "speaking") void el.startSpeaking();
        else if (action === "waiting") void el.startWaiting();
        else if (action === "waiting-spin") void el.startWaiting({ variant: "spin" });
        else if (action === "waiting-wrap") void el.startWaiting({ variant: "wrap" });
        else if (action === "waiting-wave") void el.startWaiting({ variant: "wave" });
        else if (action === "waiting-bloom") void el.startWaiting({ variant: "bloom" });
        else if (action === "waiting-cross") void el.startWaiting({ variant: "cross" });
        else void el.play(action);
      } catch {
        // Ignore transient playback errors.
      }
    });
  }, [action, actionKey]);

  // Sync HTML attributes via setAttribute to avoid React 19 custom-element property-assignment issues in DOM/tests.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const setOrRemove = (name: string, value: string | null | undefined) => {
      if (value == null) el.removeAttribute(name);
      else el.setAttribute(name, value);
    };
    setOrRemove("size", String(size));
    setOrRemove("view", view);
    setOrRemove("color", color);
    setOrRemove("eye-style", eyeStyle);
    setOrRemove("motion", motion);
    setOrRemove("auto-sleep", String(autoSleep));
    setOrRemove("wake-on", wakeOn);
    setOrRemove("head-shape", headShape);
    setOrRemove("antenna", antenna ? "true" : "false");
    setOrRemove("antenna-drag", antennaDrag ? "true" : "false");
    setOrRemove("idle-gaze", idleGaze ? "true" : "false");
    setOrRemove("petting", petting ? "true" : "false");
    setOrRemove("press-squeeze", pressSqueeze ? "true" : "false");
    setOrRemove("skin", skin);
    setOrRemove("eye-color", eyeColor);
    setOrRemove("voice-look", voiceLook);
  }, [
    size,
    view,
    color,
    eyeStyle,
    motion,
    autoSleep,
    wakeOn,
    headShape,
    antenna,
    antennaDrag,
    idleGaze,
    petting,
    pressSqueeze,
    skin,
    eyeColor,
    voiceLook,
  ]);

  return (
    <span className={cx("ac-bot", "ac-boop", className)} data-boop-view={view}>
      {/* @ts-expect-error custom web component registered by boopface */}
      <boop-face ref={ref} />
    </span>
  );
}
