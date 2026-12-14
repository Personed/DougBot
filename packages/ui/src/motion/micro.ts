/**
 * The small motions of the apps (docs/adr/doug-0060-animations.md), as numbers both apps read: what a press does,
 * how a new message comes in, the send arrow, the approve check. Transform and opacity only;
 * each has its reduced-motion form (a fade, or nothing). Pure, worklet-marked.
 */

export const PRESS_RIM = 0.55;

/** A new message: up from this far below, fading in, over this long. Only messages that arrive, never on first load. */
export const MESSAGE_RISE = 10;
export const MESSAGE_IN_MS = 220;

/**
 * Whether a message row comes in with the rise: it arrived after the list first showed (its time is after the
 * list's mount) and the person isn't asking for less motion.
 */
export function messageEnters(createdAt: number, listShownAt: number, reduced: boolean): boolean {
  return !reduced && createdAt > listShownAt;
}

/**
 * A send: the button stays where it is and pops (1 → 1.12 → 1 on a quick spring-like ease, ~220 ms, the arrow in
 * place) with a soft lime glow around it that swells and fades. Reduced motion: the glow's fade alone.
 */
export const SEND_POP = { peak: 1.12, upMs: 80, settleMs: 140, glowInMs: 50, glowMs: 380 } as const;
/** How long the button stays after a send, so its pop is seen before it gives way (the glow's length). */
export const SEND_POP_MS = SEND_POP.glowMs;

export function sendPop(ms: number, reduced: boolean): { scale: number; glow: number; glowScale: number } {
  "worklet";
  const P = SEND_POP;
  let glow = 0;
  if (ms > 0 && ms < P.glowMs)
    glow = ms < P.glowInMs ? ms / P.glowInMs : 1 - ((ms - P.glowInMs) / (P.glowMs - P.glowInMs)) ** 1.6;
  const glowScale = 1 + 0.35 * (ms <= 0 ? 0 : ms >= P.glowMs ? 1 : ms / P.glowMs);
  if (reduced || ms <= 0 || ms >= P.upMs + P.settleMs) return { scale: 1, glow, glowScale: reduced ? 1 : glowScale };
  if (ms < P.upMs) {
    const k = ms / P.upMs;
    return { scale: 1 + (P.peak - 1) * (1 - (1 - k) ** 2), glow, glowScale };
  }
  // Back down with a touch of spring: a small dip under 1 that settles by the end.
  const k = (ms - P.upMs) / P.settleMs;
  const spring = Math.exp(-4.2 * k) * Math.cos(k * Math.PI * 1.25);
  return { scale: 1 + (P.peak - 1) * spring * (1 - k), glow, glowScale };
}

/** The approve check drawing itself: the stroke's share drawn at `ms`, and the light confetti (important ones only). */
export const CHECK_DRAW_MS = 260;
export const CONFETTI_MS = 620;
/** Lime only (the brand): a few small pieces, never a shower. */
export const CONFETTI_COLORS = ["#D97706", "#F59E0B", "#FBBF24"] as const;
export const CONFETTI_PIECES = 10;

export function checkDrawn(ms: number): number {
  "worklet";
  if (ms <= 0) return 0;
  if (ms >= CHECK_DRAW_MS) return 1;
  const k = ms / CHECK_DRAW_MS;
  return 1 - (1 - k) ** 3;
}

/**
 * Piece `i` of the confetti at `ms`: thrown out and up from the check, slowing, falling a little, fading. Deterministic
 * (the same burst every time).
 */
export function confettiPiece(i: number, ms: number): { x: number; y: number; rotate: number; opacity: number } {
  "worklet";
  const k = ms <= 0 ? 0 : ms >= CONFETTI_MS ? 1 : ms / CONFETTI_MS;
  const angle = -Math.PI / 2 + ((i / (CONFETTI_PIECES - 1)) * 2 - 1) * 1.15;
  const speed = 26 + ((i * 37) % 11);
  const out = 1 - (1 - k) ** 2;
  return {
    x: Math.cos(angle) * speed * out,
    y: Math.sin(angle) * speed * out + 18 * k * k,
    rotate: (i % 2 ? 1 : -1) * 220 * k,
    opacity: k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4,
  };
}

/** The success toast's nod: the Doug dips his head once (points) as it comes in. */
export function toastNod(ms: number): number {
  "worklet";
  if (ms <= 0 || ms >= 420) return 0;
  return 3 * Math.sin((ms / 420) * Math.PI * 2) * (1 - ms / 420);
}

/** The skeleton's silver sheen: one sweep across in this long, a pause, again. */
export const SHIMMER_MS = 1300;
export const SHIMMER_PAUSE_MS = 500;

/**
 * An approval that earns the confetti: the sensitive actions (a merge, a deploy, a rollback, a release, publishing,
 * a payment), read from the tool's name. Everything else gets the drawn check alone.
 */
export function importantApproval(tool: string | null | undefined): boolean {
  if (!tool) return false;
  return /merge|deploy|rollback|release|publish|payment|pagamento|transfer|refund/i.test(tool);
}
