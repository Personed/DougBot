import { type GlassLook, type GlassRim, glassLook } from "@/ui/glass-look";
import type { Scheme } from "@/ui/palette";

/**
 * A conversation bubble in the redesign's glass (docs/adr/doug-0057-redesign-vidro-celular.md, rules 10 and 12), pure so it is
 * unit-tested: mine is neutral glass in dark and pale bronze glass in light, someone else's the neutral glass. The fill
 * is solid (`base`, what the glass reads as over the stage), so a long message's fade (`ClippedMessage`) has one color
 * to fade into; the glass is its rim, a per-side border. No gradient sheen (docs/adr/doug-0070-native-chrome.md), never
 * a blur and never a box shadow: a bubble repeats down the whole conversation.
 */
export interface BubbleGlass {
  base: string;
  look: GlassLook;
  /** The small words inside it (its time, the read marks); null: the theme's muted. */
  stamp: string | null;
}

// Mine is a step lighter on the dark stage, so it stands apart from the page and from someone else's (the owner's
// call); its time a touch lighter with it, keeping 4.5:1 on it.
const OWN_BASE: Record<Scheme, string> = { dark: "#202E17", light: "#E6F5CB" };
const OWN_STAMP: Record<Scheme, string | null> = { dark: "#BCC6B6", light: null };
const THEIRS_BASE: Record<Scheme, string> = { dark: "#1A1D21", light: "#FFFFFF" };

const DARK_THEIRS_RIM = {
  borderTopColor: "rgba(255, 255, 255, 0.14)",
  borderLeftColor: "rgba(255, 255, 255, 0.09)",
  borderRightColor: "rgba(255, 255, 255, 0.05)",
  borderBottomColor: "rgba(255, 255, 255, 0.04)",
};

const DARK_OWN_RIM = {
  borderTopColor: "rgba(248, 205, 124, 0.22)",
  borderLeftColor: "rgba(245, 158, 11, 0.14)",
  borderRightColor: "rgba(245, 158, 11, 0.08)",
  borderBottomColor: "rgba(245, 158, 11, 0.05)",
};

const LIGHT_THEIRS_RIM = {
  borderTopColor: "#FFFFFF",
  borderLeftColor: "rgba(150, 158, 166, 0.22)",
  borderRightColor: "rgba(150, 158, 166, 0.28)",
  borderBottomColor: "rgba(150, 158, 166, 0.36)",
};

const LIGHT_OWN_RIM = {
  borderTopColor: "#FFFFFF",
  borderLeftColor: "rgba(150, 120, 0, 0.18)",
  borderRightColor: "rgba(150, 120, 0, 0.24)",
  borderBottomColor: "rgba(150, 120, 0, 0.3)",
};

export function bubbleGlass(scheme: Scheme, mine: boolean): BubbleGlass {
  if (mine) {
    const baseLook = glassLook(scheme, scheme === "dark" ? "card" : "own");
    return {
      base: OWN_BASE[scheme],
      look: { ...baseLook, rim: scheme === "dark" ? DARK_OWN_RIM : LIGHT_OWN_RIM },
      stamp: OWN_STAMP[scheme],
    };
  }
  const baseLook = glassLook(scheme, "card");
  return {
    base: THEIRS_BASE[scheme],
    look: { ...baseLook, rim: scheme === "dark" ? DARK_THEIRS_RIM : LIGHT_THEIRS_RIM },
    stamp: null,
  };
}

/** Lightweight native card, choice, keycap, and file-chip surfaces with directional per-side borders. */
export interface CalmCardSurface {
  cardBg: string;
  cardRim: GlassRim;
  choiceBg: string;
  choiceBorder: string;
  letterBg: string;
  letterBorder: string;
  chipBg: string;
  chipBorder: string;
}

const CALM_CARD: Record<Scheme, CalmCardSurface> = {
  dark: {
    cardBg: "#16181C",
    cardRim: {
      borderTopColor: "rgba(255, 255, 255, 0.14)",
      borderLeftColor: "rgba(255, 255, 255, 0.09)",
      borderRightColor: "rgba(255, 255, 255, 0.05)",
      borderBottomColor: "rgba(255, 255, 255, 0.04)",
    },
    choiceBg: "rgba(255, 255, 255, 0.055)",
    choiceBorder: "rgba(255, 255, 255, 0.09)",
    letterBg: "#262B33",
    letterBorder: "rgba(255, 255, 255, 0.14)",
    chipBg: "rgba(255, 255, 255, 0.07)",
    chipBorder: "rgba(255, 255, 255, 0.12)",
  },
  light: {
    cardBg: "#FFFFFF",
    cardRim: LIGHT_THEIRS_RIM,
    choiceBg: "rgba(15, 24, 34, 0.035)",
    choiceBorder: "rgba(15, 24, 34, 0.08)",
    letterBg: "#FFFFFF",
    letterBorder: "rgba(15, 24, 34, 0.12)",
    chipBg: "rgba(15, 24, 34, 0.045)",
    chipBorder: "rgba(15, 24, 34, 0.09)",
  },
};

export const calmCardSurface = (scheme: Scheme): CalmCardSurface => CALM_CARD[scheme];
