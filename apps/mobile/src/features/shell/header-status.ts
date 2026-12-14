import type { ConnectionStatus } from "@talos/client";

/**
 * Pure visibility, formatting, palette, and UI-thread worklet helpers for the reconnect drop-down banner
 * (`HeaderStatusPill`).
 */

export interface HeaderStatusWords {
  reconnecting: string;
}

const WORDS: Record<"pt" | "en", HeaderStatusWords> = {
  pt: { reconnecting: "Reconectando" },
  en: { reconnecting: "Reconnecting" },
};

export const RECONNECT_BANNER_HEIGHT = 36;
export const RECONNECT_BANNER_RADIUS = 18;
export const RECONNECT_BANNER_TOP_GAP = 6;
export const RECONNECT_BANNER_BOTTOM_GAP = 8;
export const RECONNECT_SLIDE_DISTANCE = RECONNECT_BANNER_HEIGHT + RECONNECT_BANNER_TOP_GAP + 8;

export const RECONNECT_ENTER_SPRING = { mass: 1, damping: 22, stiffness: 260 } as const;
export const RECONNECT_EXIT_MS = 220;
export const RECONNECT_SHIMMER_MS = 1850;
export const RECONNECT_DOUG_LOOP_MS = 1400;
export const RECONNECT_DOUG_SIZE = 24;

export const RECONNECT_BANNER_COLORS = {
  dark: {
    bg: "#F59E0B",
    ink: "#050505",
    shimmer: ["rgba(255, 255, 255, 0)", "rgba(255, 255, 255, 0.42)", "rgba(255, 255, 255, 0)"] as const,
  },
  light: {
    bg: "#F59E0B",
    ink: "#050505",
    shimmer: ["rgba(255, 255, 255, 0)", "rgba(255, 255, 255, 0.52)", "rgba(255, 255, 255, 0)"] as const,
  },
} as const;

export interface ReconnectBannerFrame {
  translateY: number;
  opacity: number;
  scale: number;
}

export interface ReconnectDougPose {
  translateY: number;
  rotateDeg: number;
  scaleX: number;
  scaleY: number;
  lookX: number;
  lookY: number;
  blink: number;
}

export interface ReconnectShimmerFrame {
  translateX: number;
  bandWidth: number;
}

export function headerStatusWords(lang: string | undefined): HeaderStatusWords {
  return lang?.toLowerCase().startsWith("pt") ? WORDS.pt : WORDS.en;
}

/** Shows only when reconnecting after an open socket, never on the first cold connect. */
export function shouldShowReconnectPill(status: ConnectionStatus, everOpened: boolean): boolean {
  if (status === "reconnecting") return true;
  return everOpened && status === "connecting";
}

/** Formats non-negative elapsed seconds as `m:ss` (e.g. `0:01`, `1:05`). */
export function formatReconnectElapsed(seconds: number): string {
  const clean = typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const mins = Math.floor(clean / 60);
  const secs = clean % 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

/** GPU slide-down / slide-up reveal frame for the reconnect banner (`progress` 0 hidden -> 1 settled). */
export function reconnectBannerTransform(progress: number): ReconnectBannerFrame {
  "worklet";
  const p = Number.isFinite(progress) ? progress : 0;
  const clampedP = p < -0.05 ? -0.05 : p > 1.12 ? 1.12 : p;
  const op01 = p < 0 ? 0 : p > 1 ? 1 : p;
  const opacity = op01 <= 0.01 ? 0 : op01 >= 0.35 ? 1 : op01 / 0.35;
  const scale = 0.96 + 0.04 * op01;
  const translateY = -RECONNECT_SLIDE_DISTANCE * (1 - clampedP);
  return { translateY, opacity, scale };
}

/** Playful mini-Doug walk/bob/look/blink pose driven on the UI thread across `[0, 1)`. */
export function reconnectDougPose(phase: number, still = false): ReconnectDougPose {
  "worklet";
  if (still || !Number.isFinite(phase)) {
    return { translateY: 0, rotateDeg: 0, scaleX: 1, scaleY: 1, lookX: 0, lookY: 0, blink: 0 };
  }
  const t = ((phase % 1) + 1) % 1;
  const theta = t * 2 * Math.PI;
  const s = Math.sin(theta);
  const hop = Math.abs(s);
  const bt = (t - 0.82) / 0.1;
  const blink = bt > 0 && bt < 1 ? Math.sin(bt * Math.PI) : 0;
  return {
    translateY: -2.6 * hop,
    rotateDeg: 8 * s,
    scaleX: 1.04 - 0.08 * hop,
    scaleY: 0.96 + 0.09 * hop,
    lookX: 0.85 * s,
    lookY: -0.25 * hop,
    blink,
  };
}

/** Travelling horizontal light highlight geometry across a banner of `bannerWidth`. */
export function reconnectShimmerOffset(progress: number, bannerWidth: number): ReconnectShimmerFrame {
  "worklet";
  if (!Number.isFinite(bannerWidth) || bannerWidth <= 0) {
    return { translateX: 0, bandWidth: 0 };
  }
  const p = Number.isFinite(progress) ? (progress < 0 ? 0 : progress > 1 ? 1 : progress) : 0;
  const bandWidth = Math.max(56, Math.min(120, bannerWidth * 0.36));
  const translateX = -bandWidth + p * (bannerWidth + bandWidth * 2);
  return { translateX, bandWidth };
}
