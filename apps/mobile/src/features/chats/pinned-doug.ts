import type { GlassRim } from "../../ui/glass-look";
import type { Scheme } from "../../ui/palette";

/**
 * Pure sizing, copy, visibility, and translucent Vidro Lima surface helpers for the pinned Doug card at the top of
 * Conversas.
 */

export const PINNED_DOUG_AVATAR = 36;
export const PINNED_DOUG_MIN_HEIGHT = 58;
export const PINNED_DOUG_RADIUS = 19;

export interface PinnedDougWords {
  tag: string;
  quietFallback: string;
  pinnedCue: string;
}

const WORDS: Record<"pt" | "en", PinnedDougWords> = {
  pt: {
    tag: "Braço direito",
    quietFallback: "Pronto para ajudar no seu workspace",
    pinnedCue: "Fixado no topo",
  },
  en: {
    tag: "Right hand",
    quietFallback: "Ready to help in your workspace",
    pinnedCue: "Pinned on top",
  },
};

export function pinnedDougWords(lang: string | undefined): PinnedDougWords {
  return lang?.toLowerCase().startsWith("pt") ? WORDS.pt : WORDS.en;
}

/**
 * Controls when Doug stays pinned as the #1 card above the list:
 * - Always shown in `Todas` (default lab view) and in non-lab view whenever `hasPinnedRow` is true.
 * - In `Não lidas`, shown only when Doug has unread messages.
 * - Hidden inside a specific custom category folder (`hasOpenFolder`), where only that category's chats belong.
 */
export function shouldShowPinnedDoug(input: {
  hasPinnedRow: boolean;
  pinnedUnread: number;
  lab: boolean;
  unreadOnly: boolean;
  hasOpenFolder: boolean;
}): boolean {
  if (!input.hasPinnedRow) return false;
  if (!input.lab) return true;
  if (input.hasOpenFolder) return false;
  if (input.unreadOnly) return input.pinnedUnread > 0;
  return true;
}

export interface PinnedDougSurface {
  tint: string;
  opaque: string;
  rim: GlassRim;
  tagBg: string;
  tagBorder: string;
  badgeBg: string;
  badgeInk: string;
}

const SURFACES: Record<Scheme, PinnedDougSurface> = {
  dark: {
    tint: "rgba(217, 119, 6, 0.11)",
    opaque: "#141615",
    rim: {
      borderTopColor: "rgba(217, 119, 6, 0.28)",
      borderLeftColor: "rgba(217, 119, 6, 0.22)",
      borderRightColor: "rgba(217, 119, 6, 0.16)",
      borderBottomColor: "rgba(217, 119, 6, 0.12)",
    },
    tagBg: "rgba(217, 119, 6, 0.14)",
    tagBorder: "rgba(217, 119, 6, 0.28)",
    badgeBg: "#D97706",
    badgeInk: "#0A0A0A",
  },
  light: {
    tint: "rgba(217, 119, 6, 0.14)",
    opaque: "#FFFFFF",
    rim: {
      borderTopColor: "rgba(180, 83, 9, 0.22)",
      borderLeftColor: "rgba(180, 83, 9, 0.18)",
      borderRightColor: "rgba(180, 83, 9, 0.20)",
      borderBottomColor: "rgba(180, 83, 9, 0.26)",
    },
    tagBg: "rgba(217, 119, 6, 0.16)",
    tagBorder: "rgba(180, 83, 9, 0.22)",
    badgeBg: "#D97706",
    badgeInk: "#050505",
  },
};

export function pinnedDougSurface(scheme: Scheme): PinnedDougSurface {
  return SURFACES[scheme];
}
