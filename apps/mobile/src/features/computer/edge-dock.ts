import { type GlassRim, glassLook } from "@/ui/glass-look";
import type { Scheme } from "@/ui/palette";
import { TOOL_H, TOUCH } from "@/ui/rhythm";

/** Vertical gap above and below the portrait dock: from the screen viewport box, and to what follows it. */
export const DOCK_GAP = 10;

/** Uniform inner padding on all four sides of the portrait dock's glass capsule. */
export const DOCK_CAPSULE_PAD = 6;

/** Compact pill height for the primary action (`DockDone`) and capsule text actions (`DockText`). */
export const DOCK_DONE_HEIGHT = 34;

/** Concentric pill radius with the outer capsule (`DOCK_CAPSULE_HEIGHT / 2 - 1 - DOCK_CAPSULE_PAD = 17`). */
export const DOCK_DONE_RADIUS = DOCK_DONE_HEIGHT / 2;

/** Total capsule height including top/bottom inner padding and the 1 pt rim on both sides. */
export const DOCK_CAPSULE_HEIGHT = DOCK_DONE_HEIGHT + DOCK_CAPSULE_PAD * 2 + 2;

/** Tool icon button box size inside the portrait capsule, matching `IconButton small` (44 pt touch target). */
export const DOCK_ICON_SIZE = TOOL_H;

/** Vertical-only hitSlop so compact 34 pt pills keep a 44 pt finger target without bleeding into adjacent icons. */
export const DOCK_HIT_SLOP = {
  top: (TOUCH - DOCK_DONE_HEIGHT) / 2,
  bottom: (TOUCH - DOCK_DONE_HEIGHT) / 2,
} as const;

export interface DockDoneLook {
  /** Translucent lime tint over live glass (iOS blur / Liquid Glass). */
  tint: string;
  /** Translucent-feeling opaque lime fill where blur is unavailable (Android / reduced transparency). */
  opaque: string;
  rim: GlassRim;
  rimWidth: number;
  ink: string;
}

/**
 * Translucent Vidro Lima glassmorphic treatment for `DockDone` ("Pronto" / "Devolver"), keeping the capsule's glass
 * depth and directional specular bevel instead of a heavy opaque block.
 */
export function dockDoneLook(scheme: Scheme): DockDoneLook {
  const green = glassLook(scheme, "green");
  if (scheme === "dark") {
    return {
      tint: "rgba(217, 119, 6, 0.24)",
      opaque: "rgba(217, 119, 6, 0.22)",
      rim: {
        borderTopColor: "rgba(255, 216, 138, 0.62)",
        borderLeftColor: "rgba(255, 190, 51, 0.36)",
        borderRightColor: "rgba(217, 119, 6, 0.22)",
        borderBottomColor: "rgba(217, 119, 6, 0.18)",
      },
      rimWidth: green.rimWidth,
      ink: "#ffd380",
    };
  }
  return {
    tint: "rgba(217, 119, 6, 0.28)",
    opaque: "rgba(247, 195, 74, 0.42)",
    rim: {
      borderTopColor: "rgba(255, 255, 255, 0.92)",
      borderLeftColor: "rgba(255, 255, 255, 0.72)",
      borderRightColor: "rgba(150, 120, 0, 0.28)",
      borderBottomColor: "rgba(110, 91, 0, 0.34)",
    },
    rimWidth: green.rimWidth,
    ink: green.ink,
  };
}
